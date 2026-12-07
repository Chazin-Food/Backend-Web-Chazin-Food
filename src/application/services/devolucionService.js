const { Devolucion, Venta, DetalleVentaProducto, DetalleVentaAdicion, Adicion, Insumo, LoteInsumo, Variante, Product, Cliente, User, sequelize } = require('../../persistence/models');
const TrazabilidadService = require('./trazabilidadService');
const { ensureDevolucionSchema, ensureValidationPendingDevolucionOnce } = require('../../infrastructure/utils/dbUtils');
const { invalidateNamespaces } = require('../../infrastructure/utils/apiCache');
const { computeInsumoStockBreakdown } = require('../../infrastructure/utils/stockFefoUtils');
const { getColombiaDateISO } = require('../../infrastructure/utils/colombiaDateUtils');

let _devolucionSchemaPromise = null;
function ensureDevolucionSchemaReady() {
  if (!_devolucionSchemaPromise) {
    _devolucionSchemaPromise = ensureDevolucionSchema().catch((err) => {
      console.warn('[DevolucionService] Advertencia asegurando columnas:', err?.message);
      _devolucionSchemaPromise = null;
    });
  }
  return _devolucionSchemaPromise;
}
const { Op } = require('sequelize');

const POLICIES = {
  MAX_DIAS: 2,
  MAX_HORAS: 48,
  MOTIVOS: [
    'Comida en mal estado',
    'Pedido incorrecto',
    'Producto faltante o incompleto',
    'Calidad o temperatura inadecuada'
  ],
  RESOLUCIONES: [
    'Cambio de producto',
    'Devolución de dinero',
    'Cambio de producto y devolución de dinero'
  ],
  ESTADOS: ['PENDIENTE', 'APROBADA', 'RECHAZADA', 'COMPLETADA'],
  ESTADOS_REEMBOLSO: ['PENDIENTE', 'REALIZADO', 'NO_VALIDO']
};

function parseJsonSafe(val, fallback = null) {
  if (!val) return fallback;
  if (typeof val === 'object') return val;
  try {
    return JSON.parse(val);
  } catch (_) {
    return fallback || val;
  }
}

function formatCliente(c) {
  if (!c) return null;
  if (!c.usuario && c.correo !== undefined) return c;
  const u = c.usuario;
  const nombre = u ? `${u.nombre || ''} ${u.apellidos || ''}`.trim() : 'Cliente General';
  return {
    idCliente: c.idCliente,
    idUsuario: c.idUsuario,
    nombre: nombre || 'Cliente General',
    documento: u?.numeroDocumento || 'N/A',
    telefono: u?.telefono || 'N/A',
    correo: u?.email || 'N/A',
    email: u?.email || 'N/A',
    direccion: c.direccion || ''
  };
}

function resolveDeliveryReferenceDate(venta, obsVenta = {}) {
  const obs = obsVenta && typeof obsVenta === 'object' ? obsVenta : {};
  const candidates = [
    obs.fechaEntrega,
    obs.tiemposEstados?.entregado?.fecha,
    obs.fechaCambioEstado,
    venta?.fechaVenta
  ];
  for (const raw of candidates) {
    if (!raw) continue;
    const d = new Date(raw);
    if (!isNaN(d.getTime())) return d;
  }
  return null;
}

function calculateSaleEligibility(venta, evalNow = null) {
  if (!venta) {
    return {
      elegible: false,
      razon: 'Venta no encontrada',
      horasRestantes: 0,
      diasTranscurridos: 0,
      fechaEntregaRef: null
    };
  }

  const obsVentaCheck = parseJsonSafe(venta.observaciones, {});
  if (obsVentaCheck && typeof obsVentaCheck === 'object' && obsVentaCheck.esDevolucion) {
    return {
      elegible: false,
      razon: 'Esta orden corresponde a una reposición gratuita por devolución y no admite una nueva devolución.',
      horasRestantes: 0,
      diasTranscurridos: 0,
      cumplePlazo: false,
      esVentaEntregada: true,
      fechaEntregaRef: null
    };
  }

  if (
    obsVentaCheck &&
    typeof obsVentaCheck === 'object' &&
    (
      obsVentaCheck.aceptaPoliticaDevoluciones === false ||
      obsVentaCheck.aceptaPoliticaDevoluciones === 'false' ||
      obsVentaCheck.aceptaPoliticaDevolucion === false ||
      obsVentaCheck.aceptaPoliticaDevolucion === 'false'
    )
  ) {
    return {
      elegible: false,
      razon: 'No aceptaste las políticas de devolución al confirmar este pedido, por lo que no puedes solicitar devoluciones para esta orden.',
      aceptaPoliticaDevoluciones: false,
      horasRestantes: 0,
      diasTranscurridos: 0,
      cumplePlazo: false,
      esVentaEntregada: true,
      fechaEntregaRef: null
    };
  }

  const deliveryRefDate = resolveDeliveryReferenceDate(venta, obsVentaCheck);
  const parsedEval = evalNow ? new Date(evalNow) : null;
  const refNow = parsedEval && !isNaN(parsedEval.getTime()) ? parsedEval : new Date();

  const estadoEntrega = String(venta.estadoEntrega || '').toUpperCase().trim();
  const estadoAprobacion = String(venta.estadoAprobacion || '').toUpperCase().trim();
  if (
    estadoEntrega === 'CANCELADO' ||
    estadoEntrega === 'RECHAZADO' ||
    estadoAprobacion === 'RECHAZADO' ||
    estadoAprobacion === 'PENDIENTE' ||
    obsVentaCheck?.wompiAbandonada === true
  ) {
    return {
      elegible: false,
      razon: estadoAprobacion === 'PENDIENTE' || obsVentaCheck?.wompiAbandonada === true
        ? 'No se pueden solicitar devoluciones sobre pedidos cuyo pago aún no ha sido aprobado.'
        : 'No se pueden solicitar devoluciones sobre pedidos cancelados o rechazados.',
      horasRestantes: 0,
      diasTranscurridos: 0,
      cumplePlazo: false,
      esVentaEntregada: false,
      fechaEntregaRef: null
    };
  }

  const esVentaEntregada =
    estadoEntrega === 'ENTREGADO' ||
    estadoEntrega === 'LISTO' ||
    estadoEntrega === 'DESPACHADO' ||
    estadoEntrega === 'COMPLETADA' ||
    estadoEntrega === 'EN_CAMINO';

  if (!esVentaEntregada) {
    return {
      elegible: false,
      razon: 'Solo puedes solicitar una devolución una vez que el pedido haya sido preparado o entregado.',
      horasRestantes: 0,
      diasTranscurridos: 0,
      cumplePlazo: false,
      esVentaEntregada: false,
      fechaEntregaRef: null
    };
  }

  if (!deliveryRefDate) {
    return {
      elegible: false,
      razon: 'El pedido no tiene una fecha de entrega válida registrada.',
      horasRestantes: 0,
      diasTranscurridos: 0,
      cumplePlazo: false,
      esVentaEntregada,
      fechaEntregaRef: null
    };
  }

  const diffMs = Math.max(0, refNow.getTime() - deliveryRefDate.getTime());
  const diffHours = diffMs / (1000 * 60 * 60);
  const diffDays = diffHours / 24;

  const horasRestantes = Math.max(0, Math.round((POLICIES.MAX_HORAS - diffHours) * 10) / 10);
  const cumplePlazo = diffHours <= POLICIES.MAX_HORAS;

  if (!cumplePlazo) {
    return {
      elegible: false,
      razon: `Ha superado el plazo máximo de ${POLICIES.MAX_DIAS} días (${POLICIES.MAX_HORAS} horas) desde la entrega del pedido.`,
      horasRestantes: 0,
      diasTranscurridos: Math.round(diffDays * 10) / 10,
      cumplePlazo: false,
      esVentaEntregada,
      fechaEntregaRef: deliveryRefDate.toISOString()
    };
  }

  return {
    elegible: true,
    razon: 'Dentro del plazo estipulado desde la entrega (hasta 48 horas / 2 días)',
    horasRestantes,
    diasTranscurridos: Math.round(diffDays * 10) / 10,
    cumplePlazo: true,
    esVentaEntregada,
    fechaEntregaRef: deliveryRefDate.toISOString()
  };
}

function isDineroResolution(tipoResolucion) {
  return String(tipoResolucion || '').toLowerCase().includes('dinero');
}

function isCambioProductoResolution(tipoResolucion) {
  return String(tipoResolucion || '').toLowerCase().includes('cambio');
}

function extractCleanDireccion(rawDir) {
  if (!rawDir) return '';
  if (typeof rawDir === 'object') {
    return rawDir.direccion || rawDir.address || '';
  }
  const str = String(rawDir).trim();
  if (str.startsWith('{')) {
    try {
      const parsed = JSON.parse(str);
      return parsed.direccion || parsed.address || '';
    } catch (_) {
      return '';
    }
  }
  return str;
}

function extractClienteMetaObj(rawDir) {
  if (!rawDir) return {};
  if (typeof rawDir === 'object') return rawDir;
  const str = String(rawDir).trim();
  if (str.startsWith('{')) {
    try {
      return JSON.parse(str) || {};
    } catch (_) {
      return {};
    }
  }
  return {};
}

function extractVentaDeliveryContext(venta) {
  if (!venta) return null;
  const obsObj = parseJsonSafe(venta.observaciones, {});
  const metaObs = obsObj && typeof obsObj === 'object' ? obsObj : {};
  const cli = venta.cliente || {};
  const cliMeta = extractClienteMetaObj(cli.direccion);
  const cliUser = cli.usuario || venta.usuario || {};
  const nombreDerivado = cliUser.nombre
    ? `${cliUser.nombre} ${cliUser.apellidos || ''}`.trim()
    : '';
  const tipoEntrega = metaObs.tipoEntrega
    || (String(venta.tipoVenta || '').toUpperCase() === 'DOMICILIO' ? 'Domicilio' : (metaObs.mesa ? 'En Mesa' : 'Recoger'));
  const direccion = metaObs.direccion
    || extractCleanDireccion(cli.direccion)
    || (tipoEntrega === 'Domicilio' ? 'Dirección registrada del cliente' : 'Recoger en Local');
  const telefono = metaObs.telefono || metaObs.celular || metaObs.clienteTelefono || cliUser.telefono || cliMeta.telefono || '';

  return {
    clienteNombre: metaObs.clienteNombre || nombreDerivado || 'Cliente General',
    direccion,
    telefono,
    tipoEntrega,
    mesa: metaObs.mesa || null,
    empaqueParaLlevar: Boolean(metaObs.empaqueParaLlevar),
    especificaciones: metaObs.especificaciones || metaObs.nota || '',
    tipoVenta: venta.tipoVenta || (tipoEntrega === 'Domicilio' ? 'DOMICILIO' : 'PUNTO_DE_VENTA'),
    origen: venta.origen || metaObs.origen || (tipoEntrega === 'Domicilio' ? 'ONLINE' : 'PUNTO_FISICO'),
    idUsuario: venta.idUsuario || cli.idUsuario || null,
    idCliente: venta.idCliente || null
  };
}

function validateAndNormalizeDatosReembolso(rawDatos, resolucionNorm, currentUser = null) {
  const requiereReembolso = isDineroResolution(resolucionNorm);
  if (!requiereReembolso) return null;

  const parsed = parseJsonSafe(rawDatos, null);
  const datos = parsed && typeof parsed === 'object' ? parsed : {};
  const banco = String(datos.banco || '').trim();
  const bancoFinal = banco.toLowerCase() === 'otro' && datos.bancoOtro
    ? String(datos.bancoOtro).trim()
    : banco;
  const esEfectivoPos = /efectivo|caja/i.test(bancoFinal);
  const { userHasPrivilege } = require('../../infrastructure/middlewares/authMiddleware');
  const esStaff = Boolean(
    currentUser && (
      userHasPrivilege(currentUser, 'Devoluciones', 'Crear') ||
      userHasPrivilege(currentUser, 'Devoluciones', 'Editar')
    )
  );

  if (!bancoFinal) {
    throw new Error('Debes indicar la entidad o medio para el reembolso (ej. Bancolombia, Nequi o Daviplata).');
  }
  if (esEfectivoPos && !esStaff) {
    throw new Error('Para solicitudes web de reembolso debes ingresar una cuenta bancaria o billetera digital (Bancolombia, Nequi, Daviplata, etc.).');
  }

  const esBilletera = /nequi|daviplata/i.test(bancoFinal);
  const esReversionPasarela = /wompi|tarjeta|reversi/i.test(bancoFinal);
  const tipoCuentaRaw = String(datos.tipoCuenta || '').trim();
  const tipoCuenta = esEfectivoPos
    ? 'Caja / POS'
    : (esReversionPasarela
      ? 'Reversión al medio original'
      : (esBilletera ? 'Billetera Digital / Celular' : (tipoCuentaRaw || 'Ahorros')));

  const numeroCuentaClean = String(datos.numeroCuenta || '').replace(/[\s-]+/g, '').trim();
  if (!esEfectivoPos && !esReversionPasarela) {
    if (!numeroCuentaClean) {
      throw new Error('Debes ingresar el número de cuenta bancaria o número de celular para realizar el reembolso.');
    }
    if (esBilletera && !/^3\d{9}$/.test(numeroCuentaClean)) {
      throw new Error(`Para ${bancoFinal}, el número de celular debe tener 10 dígitos e iniciar en 3 (ej. 3001234567).`);
    }
    if (!esBilletera && !/^\d{6,20}$/.test(numeroCuentaClean)) {
      throw new Error('El número de cuenta bancaria debe contener solo dígitos (entre 6 y 20 caracteres).');
    }
  }

  const titularNombre = String(datos.titularNombre || '').trim();
  if (titularNombre.length < 3) {
    throw new Error('Debes ingresar el nombre completo del titular de la cuenta para el reembolso.');
  }

  const titularTipoDocumento = String(datos.titularTipoDocumento || 'CC').trim().toUpperCase();
  const titularDocumento = String(datos.titularDocumento || '').replace(/[\s.]+/g, '').trim();
  if (titularDocumento.length < 5) {
    throw new Error('Debes ingresar el número de documento del titular de la cuenta.');
  }

  return {
    banco: bancoFinal,
    tipoCuenta,
    numeroCuenta: esEfectivoPos
      ? 'Efectivo en Caja'
      : (esReversionPasarela ? (numeroCuentaClean || 'Reversión a medio original') : numeroCuentaClean),
    titularNombre,
    titularTipoDocumento,
    titularDocumento,
    observacionesCuenta: String(datos.observacionesCuenta || '').trim()
  };
}

function buildAlreadyReturnedQtyMap(devolucionesPrevias = []) {
  const byDetalle = new Map();
  const byVariante = new Map();
  let hasUnitemizedFullReturn = false;
  const activas = (Array.isArray(devolucionesPrevias) ? devolucionesPrevias : []).filter((d) => {
    const st = String(d?.estado || '').toUpperCase().trim();
    return st === 'PENDIENTE' || st === 'APROBADA' || st === 'COMPLETADA';
  });

  for (const dev of activas) {
    const items = parseJsonSafe(dev.productosDevueltos, []);
    if (!Array.isArray(items) || items.length === 0) {
      hasUnitemizedFullReturn = true;
      continue;
    }
    for (const it of items) {
      const cant = Math.max(0, Math.floor(Number(it?.cantidad || 0)));
      if (cant <= 0) continue;
      if (it.idDetalleVenta) {
        const k = Number(it.idDetalleVenta);
        byDetalle.set(k, (byDetalle.get(k) || 0) + cant);
      } else if (it.idVariante !== undefined && it.idVariante !== null) {
        const k = Number(it.idVariante);
        byVariante.set(k, (byVariante.get(k) || 0) + cant);
      }
    }
  }

  return { activas, byDetalle, byVariante, hasUnitemizedFullReturn };
}

function computeDetalleAdicionesSummary(det, obsMatch = null) {
  const cantOrig = Math.max(1, Number(det?.cantidad || 1));
  const rawDbAdiciones = Array.isArray(det?.adiciones) ? det.adiciones : [];
  if (rawDbAdiciones.length > 0) {
    const list = rawDbAdiciones.map((a) => {
      const cant = Math.max(1, Number(a.cantidad || 1));
      const precio = Math.max(0, Number(a.precio ?? a.adicion?.precioAdicion ?? 0));
      const sub = Math.max(0, Number(a.subtotal || (precio * cant)));
      return {
        idAdicion: a.idAdicion || a.adicion?.idAdicion || a.adicion?.idInsumo || null,
        nombre: a.adicion?.nombre || a.nombre || 'Adición',
        cantidad: cant,
        precio,
        subtotal: sub
      };
    });
    const totalLinea = list.reduce((s, a) => s + a.subtotal, 0);
    return {
      list,
      totalLinea,
      unitarioPorPlato: totalLinea / cantOrig
    };
  }

  const rawObsAdiciones = Array.isArray(obsMatch?.adiciones) ? obsMatch.adiciones : [];
  if (rawObsAdiciones.length > 0) {
    const list = rawObsAdiciones.map((a) => {
      const cant = Math.max(1, Number(a.cantidad || 1));
      const precio = Math.max(0, Number(a.precio ?? a.precioAdicion ?? 0));
      const sub = Math.max(0, Number(a.subtotal || (precio * cant)));
      return {
        idAdicion: a.idAdicion || a.idInsumo || a.id || null,
        nombre: a.nombre || 'Adición',
        cantidad: cant,
        precio,
        subtotal: sub
      };
    });
    // obsMatch.adiciones suele estar por plato o total; si subtotal ya existe, respetarlo con cautela
    const totalPerUnit = list.reduce((s, a) => s + (a.precio * a.cantidad), 0);
    return {
      list,
      totalLinea: totalPerUnit * cantOrig,
      unitarioPorPlato: totalPerUnit
    };
  }

  return { list: [], totalLinea: 0, unitarioPorPlato: 0 };
}

async function validateAndBuildProductosReemplazo(rawReemplazos) {
  const parsed = typeof rawReemplazos === 'string'
    ? parseJsonSafe(rawReemplazos, [])
    : (Array.isArray(rawReemplazos) ? rawReemplazos : []);
  if (!Array.isArray(parsed) || parsed.length === 0) return [];

  const todayCol = getColombiaDateISO();
  const normalized = [];

  for (const rawItem of parsed) {
    const cant = Math.floor(Number(rawItem?.cantidad || 0));
    if (!Number.isFinite(cant) || cant <= 0) {
      throw new Error(`La cantidad del producto de reemplazo "${rawItem?.nombre || ''}" debe ser mayor a 0.`);
    }

    let variante = null;
    let producto = null;

    if (rawItem.idVariante) {
      variante = await Variante.findByPk(rawItem.idVariante, {
        include: [{ model: Product, as: 'producto' }]
      });
      producto = variante?.producto || null;
    }
    if (!producto && rawItem.idProducto) {
      producto = await Product.findByPk(rawItem.idProducto, {
        include: [{ model: Variante, as: 'variantes' }]
      });
      if (producto && !variante) {
        const activeVars = (producto.variantes || []).filter((v) => Number(v.estado ?? 1) !== 0);
        variante = activeVars[0] || (producto.variantes || [])[0] || null;
      }
    }

    if (!producto || Number(producto.eliminado || 0) === 1 || Number(producto.estado ?? 1) === 0) {
      throw new Error(`El producto de reemplazo "${rawItem?.nombre || rawItem?.idProducto || ''}" no está disponible o fue inactivado.`);
    }
    if (variante && Number(variante.estado ?? 1) === 0) {
      throw new Error(`La variante "${variante.nombre}" del producto de reemplazo no está disponible.`);
    }

    const precioBaseUnitario = Math.max(0, Number(variante?.precio ?? producto.precio ?? 0));
    const rawAdiciones = Array.isArray(rawItem.adiciones) ? rawItem.adiciones : [];
    const adicionesValidadas = [];
    let adicionesUnitario = 0;

    for (const rawAd of rawAdiciones) {
      const idAd = Number(rawAd?.idAdicion || rawAd?.idInsumo || rawAd?.id || 0);
      const cantAd = Math.floor(Number(rawAd?.cantidad || 1));
      if (!idAd || cantAd <= 0) continue;

      const insumoAd = await Insumo.findByPk(idAd);
      if (!insumoAd || Number(insumoAd.eliminado || 0) === 1 || Number(insumoAd.estado ?? 1) === 0 || Number(insumoAd.esAdicion || 0) !== 1) {
        throw new Error(`La adición "${rawAd?.nombre || `#${idAd}`}" no está disponible para el producto de reemplazo.`);
      }

      if (LoteInsumo && typeof LoteInsumo.findAll === 'function') {
        const lotesAd = await LoteInsumo.findAll({ where: { idInsumo: idAd } }).catch(() => []);
        const bdAd = computeInsumoStockBreakdown(insumoAd, lotesAd, todayCol);
        if (bdAd.isInactive || (bdAd.controlarStock && bdAd.stockVigente <= 0)) {
          throw new Error(`La adición "${insumoAd.nombre}" se encuentra agotada o con lotes vencidos y no puede agregarse al reemplazo.`);
        }
      }

      const precioAd = Math.max(0, Number(insumoAd.precioAdicion || 0));
      adicionesUnitario += precioAd * cantAd;
      adicionesValidadas.push({
        idAdicion: idAd,
        idInsumo: idAd,
        nombre: insumoAd.nombre,
        cantidad: cantAd,
        precio: precioAd
      });
    }

    const ingredientesRemovidos = Array.isArray(rawItem.ingredientesRemovidos)
      ? rawItem.ingredientesRemovidos.map((x) => String(x || '').trim()).filter(Boolean)
      : [];
    const observaciones = String(rawItem.observaciones || rawItem.notas || '').trim() || null;
    const varianteNombre = variante?.nombre && variante.nombre !== 'Normal' && variante.nombre !== 'Estándar'
      ? variante.nombre
      : null;
    const nombreDisplay = varianteNombre ? `${producto.nombre} (${varianteNombre})` : producto.nombre;
    const precioUnitario = Math.round((precioBaseUnitario + adicionesUnitario) * 100) / 100;
    const subtotal = Math.round(precioUnitario * cant * 100) / 100;

    normalized.push({
      idProducto: producto.idProducto,
      idVariante: variante?.idVariante || null,
      nombre: nombreDisplay,
      productoNombre: producto.nombre,
      varianteNombre,
      cantidad: cant,
      precioBaseUnitario,
      precioAdicionesUnitario: Math.round(adicionesUnitario * 100) / 100,
      precioUnitario,
      subtotal,
      adiciones: adicionesValidadas,
      ingredientesRemovidos,
      observaciones,
      imagen: variante?.imagen || producto.imagen || null
    });
  }

  return normalized;
}

function computeAjusteValor(valorProductosDevueltos, productosReemplazo = []) {
  const devVal = Math.max(0, Math.round(Number(valorProductosDevueltos || 0)));
  const reempVal = Math.max(
    0,
    Math.round(
      (Array.isArray(productosReemplazo) ? productosReemplazo : []).reduce(
        (sum, r) => sum + Math.max(0, Number(r?.subtotal || 0)),
        0
      )
    )
  );
  const diff = reempVal - devVal;
  return {
    valorProductosDevueltos: devVal,
    valorProductosReemplazo: reempVal,
    diferenciaValor: diff,
    tipoAjuste: diff < 0 ? 'SALDO_A_FAVOR_CLIENTE' : diff > 0 ? 'EXCEDENTE_CLIENTE' : 'SIN_DIFERENCIA',
    montoReembolsoPorDiferencia: diff < 0 ? Math.abs(diff) : 0,
    montoExcedenteCliente: diff > 0 ? diff : 0
  };
}

function formatDevolucionRow(rawRow) {
  const plain = typeof rawRow.get === 'function' ? rawRow.get({ plain: true }) : { ...rawRow };
  plain.entregaOriginal = extractVentaDeliveryContext(plain.venta);
  if (plain.cliente) {
    plain.cliente = formatCliente(plain.cliente);
  }
  if (plain.venta && plain.venta.cliente) {
    plain.venta.cliente = formatCliente(plain.venta.cliente);
  }
  plain.productosDevueltos = parseJsonSafe(plain.productosDevueltos, []);
  plain.productosReemplazo = parseJsonSafe(plain.productosReemplazo, []);
  plain.ajusteValor = parseJsonSafe(plain.ajusteValor, null);
  plain.datosReembolso = parseJsonSafe(plain.datosReembolso, null);
  plain.estadoReembolso = plain.estadoReembolso || (isDineroResolution(plain.tipoResolucion) ? 'PENDIENTE' : null);
  plain.referenciaReembolso = plain.referenciaReembolso || null;
  plain.idVentaReemplazo = plain.idVentaReemplazo || null;
  plain.codigoVentaReemplazo = plain.codigoVentaReemplazo
    || (plain.idVentaReemplazo ? `VEN-${String(plain.idVentaReemplazo).padStart(4, '0')}` : null);
  plain.codigoDevolucion = `DEV-${String(plain.idDevolucion || plain.id || 0).padStart(4, '0')}`;
  plain.codigoVenta = plain.venta ? `VEN-${String(plain.venta.idVenta || plain.venta.id || 0).padStart(4, '0')}` : `VEN-${plain.idVenta || ''}`;
  // Evaluar plazo contra la fecha de radicación de la devolución para no invalidar solicitudes históricas ya enviadas
  plain.politicaInfo = calculateSaleEligibility(plain.venta, plain.fecha || null);
  return plain;
}

class DevolucionService {
  static getPolicies() {
    return POLICIES;
  }

  static async getAll(filters = {}) {
    await ensureDevolucionSchemaReady();
    await ensureValidationPendingDevolucionOnce();
    const where = {};
    if (filters.estado && filters.estado !== 'TODOS') {
      where.estado = filters.estado;
    }
    if (filters.motivo && filters.motivo !== 'TODOS') {
      where.motivo = filters.motivo;
    }
    if (filters.tipoResolucion && filters.tipoResolucion !== 'TODOS') {
      where.tipoResolucion = filters.tipoResolucion;
    }
    if (filters.idCliente) {
      where.idCliente = filters.idCliente;
    }
    if (filters.idVenta) {
      where.idVenta = filters.idVenta;
    }

    const devoluciones = await Devolucion.findAll({
      where,
      include: [
        {
          model: Venta,
          as: 'venta',
          include: [
            {
              model: Cliente,
              as: 'cliente',
              include: [{ model: User, as: 'usuario', attributes: ['idUsuario', 'nombre', 'apellidos', 'email', 'telefono', 'numeroDocumento'], required: false }]
            },
            { model: User, as: 'usuario', attributes: ['idUsuario', 'nombre', 'apellidos'] },
            {
              model: DetalleVentaProducto,
              as: 'detalles',
              include: [
                {
                  model: Variante,
                  as: 'variante',
                  include: [{ model: Product, as: 'producto', attributes: ['idProducto', 'nombre', 'precio', 'imagen'] }]
                }
              ]
            }
          ]
        },
        {
          model: Cliente,
          as: 'cliente',
          include: [{ model: User, as: 'usuario', attributes: ['idUsuario', 'nombre', 'apellidos', 'email', 'telefono', 'numeroDocumento'], required: false }]
        },
        {
          model: User,
          as: 'usuarioResolucion',
          attributes: ['idUsuario', 'nombre', 'apellidos', 'email']
        }
      ],
      order: [['idDevolucion', 'DESC']]
    });

    return (devoluciones || []).map(d => {
      try {
        return formatDevolucionRow(d);
      } catch (err) {
        console.warn('Error formateando fila de devolución:', err);
        return typeof d.get === 'function' ? d.get({ plain: true }) : d;
      }
    });
  }

  static async getById(id) {
    await ensureDevolucionSchemaReady();
    const d = await Devolucion.findByPk(id, {
      include: [
        {
          model: Venta,
          as: 'venta',
          include: [
            {
              model: Cliente,
              as: 'cliente',
              include: [{ model: User, as: 'usuario', attributes: ['idUsuario', 'nombre', 'apellidos', 'email', 'telefono', 'numeroDocumento'], required: false }]
            },
            { model: User, as: 'usuario', attributes: ['idUsuario', 'nombre', 'apellidos'] },
            {
              model: DetalleVentaProducto,
              as: 'detalles',
              include: [
                {
                  model: Variante,
                  as: 'variante',
                  include: [{ model: Product, as: 'producto', attributes: ['idProducto', 'nombre', 'precio', 'imagen'] }]
                }
              ]
            }
          ]
        },
        {
          model: Cliente,
          as: 'cliente',
          include: [{ model: User, as: 'usuario', attributes: ['idUsuario', 'nombre', 'apellidos', 'email', 'telefono', 'numeroDocumento'], required: false }]
        },
        {
          model: User,
          as: 'usuarioResolucion',
          attributes: ['idUsuario', 'nombre', 'apellidos', 'email']
        }
      ]
    });

    if (!d) return null;

    return formatDevolucionRow(d);
  }

  static async getByCliente(idCliente, idUsuario = null) {
    let resolvedClienteId = idCliente;
    if (!resolvedClienteId && idUsuario) {
      const cliente = await Cliente.findOne({ where: { idUsuario } });
      if (cliente) {
        resolvedClienteId = cliente.idCliente;
      }
    }

    if (!resolvedClienteId) {
      return [];
    }

    return this.getAll({ idCliente: resolvedClienteId });
  }

  static async getStats() {
    await ensureDevolucionSchemaReady();
    await ensureValidationPendingDevolucionOnce();
    const devoluciones = await Devolucion.findAll({
      attributes: ['estado', 'valorDevuelto', 'tipoResolucion', 'estadoReembolso']
    });

    let total = devoluciones.length;
    let pendientes = 0;
    let aprobadas = 0;
    let completadas = 0;
    let rechazadas = 0;
    let totalValorDevuelto = 0;

    for (const d of devoluciones) {
      const est = String(d.estado || '').toUpperCase().trim();
      const estReemb = String(d.estadoReembolso || '').toUpperCase().trim();
      const isMoney = isDineroResolution(d.tipoResolucion);
      const countRefund = isMoney && estReemb !== 'NO_VALIDO';
      if (est === 'PENDIENTE') pendientes++;
      else if (est === 'APROBADA') {
        aprobadas++;
        if (countRefund) totalValorDevuelto += Math.max(0, Number(d.valorDevuelto || 0));
      } else if (est === 'COMPLETADA') {
        completadas++;
        if (countRefund) totalValorDevuelto += Math.max(0, Number(d.valorDevuelto || 0));
      } else if (est === 'RECHAZADA') {
        rechazadas++;
      }
    }

    return {
      total,
      pendientes,
      aprobadas,
      completadas,
      rechazadas,
      totalValorDevuelto: Math.round(totalValorDevuelto * 100) / 100
    };
  }

  static async checkVentaElegibilidad(idVenta, currentUser = null) {
    await ensureDevolucionSchemaReady();
    const venta = await Venta.findByPk(idVenta, {
      include: [
        {
          model: Cliente,
          as: 'cliente',
          include: [{ model: User, as: 'usuario', attributes: ['idUsuario', 'nombre', 'apellidos', 'email', 'telefono', 'numeroDocumento'], required: false }]
        },
        {
          model: DetalleVentaProducto,
          as: 'detalles',
          include: [
            {
              model: Variante,
              as: 'variante',
              include: [{ model: Product, as: 'producto', attributes: ['idProducto', 'nombre', 'precio', 'imagen'] }]
            },
            {
              model: DetalleVentaAdicion,
              as: 'adiciones',
              include: [{ model: Adicion, as: 'adicion' }],
              required: false
            }
          ]
        },
        {
          model: Devolucion,
          as: 'devoluciones',
          attributes: ['idDevolucion', 'estado', 'motivo', 'tipoResolucion', 'fecha', 'valorDevuelto', 'productosDevueltos', 'productosReemplazo', 'codigoVentaReemplazo']
        }
      ]
    });

    if (!venta) {
      return {
        existe: false,
        elegible: false,
        mensaje: 'La venta especificada no existe.'
      };
    }

    // Seguridad (AUD-010): verificar que el solicitante sea el dueño de la venta o staff autorizado en Devoluciones
    if (currentUser) {
      const { userHasPrivilege } = require('../../infrastructure/middlewares/authMiddleware');
      const canViewAll = userHasPrivilege(currentUser, ['Devoluciones'], 'Ver');
      if (!canViewAll) {
        const reqUid = Number(currentUser.idUsuario || currentUser.id || 0);
        const ownCliente = reqUid ? await Cliente.findOne({ where: { idUsuario: reqUid } }) : null;
        const belongsByCliente = ownCliente && Number(venta.idCliente) === Number(ownCliente.idCliente);
        const belongsByUser = reqUid && Number(venta.idUsuario) === reqUid;
        if (!belongsByCliente && !belongsByUser) {
          const err = new Error('No tienes permiso para consultar la elegibilidad de esta venta.');
          err.statusCode = 403;
          throw err;
        }
      }
    }

    const eligibilityBase = calculateSaleEligibility(venta);
    const plainVenta = venta.get({ plain: true });
    const devolucionesPrevias = Array.isArray(plainVenta.devoluciones) ? plainVenta.devoluciones : [];
    const { activas: devsActivas, byDetalle, byVariante, hasUnitemizedFullReturn } = buildAlreadyReturnedQtyMap(devolucionesPrevias);
    const devActiva = devsActivas[0] || null;
    const obsVenta = parseJsonSafe(plainVenta.observaciones, {});
    const obsProductos = Array.isArray(obsVenta?.productos) ? obsVenta.productos : [];
    const rawDetalles = Array.isArray(plainVenta.detalles) ? plainVenta.detalles : [];

    // Calcular base bruta incluyendo adiciones para prorrateo exacto de descuentos
    let grossDetallesConAdiciones = 0;
    const detallesEnriquecidos = rawDetalles.map((det) => {
      const rawProdName = det.variante?.producto?.nombre || '';
      const rawVarName = det.variante?.nombre || '';
      const isSystemZero = Number(det.idVariante) === 0 || rawProdName.startsWith('__SISTEMA') || rawVarName.startsWith('__SISTEMA');
      const fallbackObs = det.observaciones && !String(det.observaciones).startsWith('{') ? det.observaciones : 'Producto eliminado';
      const nombre = !isSystemZero && rawProdName ? rawProdName : fallbackObs;
      const nombreVariante = !isSystemZero ? rawVarName : '';
      const nombreCompleto = nombreVariante && nombreVariante !== 'Normal' && nombreVariante !== 'Estándar'
        ? `${nombre} (${nombreVariante})`
        : nombre;

      const obsMatch = obsProductos.find(
        (op) =>
          (det.idVariante && Number(op.idVariante) === Number(det.idVariante)) ||
          String(op.nombre || '').trim().toLowerCase() === String(nombre || '').trim().toLowerCase()
      );
      const adSummary = computeDetalleAdicionesSummary(det, obsMatch);
      const cantOrig = Math.max(0, Number(det.cantidad || 0));
      const precioUnit = Math.max(0, Number(det.precioUnitario || 0));
      const subBase = Number(det.subtotal || 0) > 0 ? Number(det.subtotal) : (precioUnit * cantOrig);
      const subConAdiciones = subBase + adSummary.totalLinea;
      grossDetallesConAdiciones += subConAdiciones;

      return { det, isSystemZero, nombreCompleto, obsMatch, adSummary, cantOrig, precioUnit, subBase, subConAdiciones };
    });

    const maxVentaTotal = Math.max(0, Number(venta.total || 0));
    const grossBase = Math.max(grossDetallesConAdiciones, Number(venta.subtotal || 0));
    const discountRatio = (grossBase > 0 && maxVentaTotal < grossBase) ? (maxVentaTotal / grossBase) : 1;

    // Extraer lista de productos con saldo devolvible individual por línea
    const productos = detallesEnriquecidos.map(({ det, isSystemZero, nombreCompleto, obsMatch, adSummary, cantOrig, precioUnit, subConAdiciones }) => {
      const detObsStr = det.observaciones && !String(det.observaciones).startsWith('{') ? String(det.observaciones).trim() : '';
      const yaDevDet = byDetalle.get(Number(det.idDetalleVenta)) || 0;
      const yaDevVar = yaDevDet === 0 && det.idVariante ? (byVariante.get(Number(det.idVariante)) || 0) : 0;
      const cantidadYaDevuelta = hasUnitemizedFullReturn ? cantOrig : Math.min(cantOrig, yaDevDet + yaDevVar);
      const cantidadDisponibleDevolver = Math.max(0, cantOrig - cantidadYaDevuelta);
      const precioUnitConAdiciones = Math.round((precioUnit + adSummary.unitarioPorPlato) * 100) / 100;
      const montoExactoPagadoUnidad = Math.round((precioUnitConAdiciones * discountRatio) * 100) / 100;

      return {
        idDetalleVenta: det.idDetalleVenta,
        idVariante: det.idVariante,
        idProducto: isSystemZero ? null : det.variante?.producto?.idProducto,
        nombre: nombreCompleto,
        cantidadOriginal: cantOrig,
        cantidadYaDevuelta,
        cantidadDisponibleDevolver,
        precioUnitario: precioUnit,
        precioAdicionesUnitario: Math.round(adSummary.unitarioPorPlato * 100) / 100,
        precioUnitarioConAdiciones: precioUnitConAdiciones,
        montoExactoPagadoUnidad,
        subtotal: Math.round(subConAdiciones * 100) / 100,
        imagen: det.variante?.producto?.imagen || null,
        especificaciones: obsMatch?.observaciones || detObsStr || obsVenta?.especificaciones || null,
        ingredientesRemovidos: Array.isArray(obsMatch?.ingredientesRemovidos) ? obsMatch.ingredientesRemovidos : null,
        adiciones: adSummary.list.length > 0 ? adSummary.list : null
      };
    });

    const tieneUnidadesDisponibles = productos.some((p) => p.cantidadDisponibleDevolver > 0);
    const bloqueadaPorDevolucionPrevia = Boolean(devActiva) && (
      productos.length === 0 || hasUnitemizedFullReturn || !tieneUnidadesDisponibles
    );

    const eligibility = bloqueadaPorDevolucionPrevia
      ? {
          ...eligibilityBase,
          elegible: false,
          tieneDevolucionActiva: true,
          razon: `Esta venta ya cuenta con una devolución registrada (DEV-${String(devActiva.idDevolucion || 0).padStart(4, '0')} · ${devActiva.estado}) que cubre todos sus productos.`
        }
      : {
          ...eligibilityBase,
          tieneDevolucionActiva: false,
          tieneDevolucionesPrevias: devsActivas.length > 0
        };

    return {
      existe: true,
      idVenta: venta.idVenta,
      codigoVenta: `VEN-${String(venta.idVenta).padStart(4, '0')}`,
      fechaVenta: venta.fechaVenta,
      subtotalVenta: Number(venta.subtotal || venta.total || 0),
      descuentoAplicado: Number(venta.descuentoAplicado || 0),
      totalVenta: Number(venta.total || 0),
      especificacionesPedido: obsVenta?.especificaciones || obsVenta?.nota || '',
      cliente: formatCliente(plainVenta.cliente),
      elegible: eligibility.elegible,
      tieneDevolucionActiva: bloqueadaPorDevolucionPrevia,
      tieneDevolucionesPrevias: devsActivas.length > 0,
      politicaInfo: eligibility,
      productos,
      devolucionesPrevias
    };
  }

  static async create(data, currentUser = null) {
    await ensureDevolucionSchemaReady();
    const {
      idVenta,
      idCliente,
      motivo,
      tipoResolucion,
      descripcion,
      evidencia,
      productosDevueltos,
      productosReemplazo,
      referenciaReembolso
    } = data;

    if (!idVenta) {
      throw new Error('Debe especificar la venta asociada a la devolución.');
    }

    const venta = await Venta.findByPk(idVenta, {
      include: [
        { model: Cliente, as: 'cliente' },
        {
          model: DetalleVentaProducto,
          as: 'detalles',
          include: [
            {
              model: Variante,
              as: 'variante',
              include: [{ model: Product, as: 'producto' }]
            },
            {
              model: DetalleVentaAdicion,
              as: 'adiciones',
              include: [{ model: Adicion, as: 'adicion' }],
              required: false
            }
          ]
        },
        {
          model: Devolucion,
          as: 'devoluciones',
          attributes: ['idDevolucion', 'estado', 'productosDevueltos', 'valorDevuelto'],
          required: false
        }
      ]
    });

    if (!venta) {
      throw new Error(`La venta #${idVenta} no existe.`);
    }

    // Seguridad (AUD-010): verificar que el solicitante sea el dueño de la venta o staff autorizado en Devoluciones
    const { userHasPrivilege } = require('../../infrastructure/middlewares/authMiddleware');
    const isStaffDev = userHasPrivilege(currentUser, ['Devoluciones'], 'Crear') ||
      userHasPrivilege(currentUser, ['Devoluciones'], 'Editar');

    if (!isStaffDev) {
      const reqUid = Number(currentUser?.idUsuario || currentUser?.id || 0);
      const ownCliente = reqUid ? await Cliente.findOne({ where: { idUsuario: reqUid } }) : null;
      const belongsByCliente = ownCliente && Number(venta.idCliente) === Number(ownCliente.idCliente);
      const belongsByUser = reqUid && Number(venta.idUsuario) === reqUid;
      if (!belongsByCliente && !belongsByUser) {
        const err = new Error('No tienes permiso para solicitar una devolución sobre un pedido que no te pertenece.');
        err.statusCode = 403;
        throw err;
      }
    }

    // Validación de la política de plazo (máximo 2 días) y estado entregado
    const eligibility = calculateSaleEligibility(venta);
    if (!eligibility.elegible) {
      throw new Error(`No es posible registrar la devolución: ${eligibility.razon}`);
    }

    // Controlar devoluciones previas por producto individual (permite devolver ítems restantes, bloquea duplicados)
    let devolucionesPreviasList = Array.isArray(venta.devoluciones) ? venta.devoluciones : null;
    if (devolucionesPreviasList === null) {
      const devExistente = await Devolucion.findOne({
        where: {
          idVenta,
          estado: { [Op.in]: ['PENDIENTE', 'APROBADA', 'COMPLETADA'] }
        }
      });
      devolucionesPreviasList = devExistente ? [devExistente] : [];
    }
    const { activas: devsActivasPrevias, byDetalle: prevByDetalle, byVariante: prevByVariante, hasUnitemizedFullReturn } =
      buildAlreadyReturnedQtyMap(devolucionesPreviasList);
    if (hasUnitemizedFullReturn && devsActivasPrevias.length > 0) {
      throw new Error(`Ya existe una devolución registrada (${devsActivasPrevias[0].estado}) que cubre esta venta.`);
    }

    // Validación de motivos según política de la empresa
    const motivoNorm = String(motivo || '').trim();
    const esMotivoValido = POLICIES.MOTIVOS.some(
      m => m.toLowerCase() === motivoNorm.toLowerCase()
    );
    if (!esMotivoValido) {
      throw new Error(`El motivo "${motivo}" no está permitido por la política. Motivos válidos: ${POLICIES.MOTIVOS.join(', ')}.`);
    }

    // Validación de tipo de resolución según política
    const resolucionNorm = String(tipoResolucion || POLICIES.RESOLUCIONES[0]).trim();
    const esResolucionValida = POLICIES.RESOLUCIONES.some(
      r => r.toLowerCase() === resolucionNorm.toLowerCase()
    );
    if (!esResolucionValida) {
      throw new Error(`Tipo de resolución inválido. Opciones válidas: ${POLICIES.RESOLUCIONES.join(', ')}.`);
    }

    // Resolver cliente (un cliente nunca puede suplantar otro idCliente)
    let finalClienteId = isStaffDev ? (idCliente || venta.idCliente) : venta.idCliente;
    if (!finalClienteId && currentUser?.idUsuario) {
      const clienteEncontrado = await Cliente.findOne({ where: { idUsuario: currentUser.idUsuario } });
      if (clienteEncontrado) finalClienteId = clienteEncontrado.idCliente;
    }

    // Validar y estructurar productos devueltos
    let productosParsed = [];
    if (typeof productosDevueltos === 'string') {
      productosParsed = parseJsonSafe(productosDevueltos, []);
    } else if (Array.isArray(productosDevueltos)) {
      productosParsed = productosDevueltos;
    }

    if (!Array.isArray(productosParsed) || productosParsed.length === 0) {
      throw new Error('Debe especificar al menos un producto y su cantidad a devolver.');
    }

    // Seguridad (AUD-010): validar cada ítem estrictamente contra DetalleVentaProducto + DetalleVentaAdicion y calcular el monto SOLO desde BD
    const obsVenta = parseJsonSafe(venta.observaciones, {});
    const obsProductos = Array.isArray(obsVenta?.productos) ? obsVenta.productos : [];
    let montoCalculado = 0;
    const detallesVenta = venta.detalles || [];
    const qtyAcumuladaPorDetalle = new Map();
    const adicionesSummaryByDet = new Map();

    for (const d of detallesVenta) {
      const obsMatch = obsProductos.find(
        (op) => (d.idVariante && Number(op.idVariante) === Number(d.idVariante))
      );
      adicionesSummaryByDet.set(Number(d.idDetalleVenta || d.idVariante || 0), computeDetalleAdicionesSummary(d, obsMatch));
    }

    for (const item of productosParsed) {
      const cant = Math.floor(Number(item.cantidad || 0));
      if (!Number.isFinite(cant) || cant <= 0) {
        throw new Error(`La cantidad a devolver para ${item.nombre || 'el producto'} debe ser un entero mayor a 0.`);
      }

      let detVenta = null;
      if (item.idDetalleVenta) {
        detVenta = detallesVenta.find(d => Number(d.idDetalleVenta) === Number(item.idDetalleVenta)) || null;
      }
      if (!detVenta && item.idVariante !== undefined && item.idVariante !== null) {
        detVenta = detallesVenta.find(d => Number(d.idVariante) === Number(item.idVariante)) || null;
      }
      if (!detVenta) {
        throw new Error(`El producto "${item.nombre || item.idVariante || ''}" no corresponde a los ítems registrados en la venta.`);
      }

      const detKey = Number(detVenta.idDetalleVenta || detVenta.idVariante || 0);
      const yaDevPrev = (prevByDetalle.get(Number(detVenta.idDetalleVenta)) || 0)
        || (detVenta.idVariante ? (prevByVariante.get(Number(detVenta.idVariante)) || 0) : 0);
      const disponibleLinea = Math.max(0, Number(detVenta.cantidad) - yaDevPrev);
      const nuevaCantAcumulada = (qtyAcumuladaPorDetalle.get(detKey) || 0) + cant;
      if (nuevaCantAcumulada > disponibleLinea) {
        if (yaDevPrev > 0) {
          throw new Error(`Solo quedan ${disponibleLinea} unidad(es) disponibles para devolver de este producto (${yaDevPrev} ya fueron solicitadas en otra devolución).`);
        }
        throw new Error(`La cantidad total a devolver (${nuevaCantAcumulada}) excede la cantidad comprada (${detVenta.cantidad}) para el producto.`);
      }
      qtyAcumuladaPorDetalle.set(detKey, nuevaCantAcumulada);

      const adSummary = adicionesSummaryByDet.get(detKey) || { list: [], unitarioPorPlato: 0 };
      const precioUnit = Math.max(0, Number(detVenta.precioUnitario || 0));
      const precioUnitConAdiciones = Math.round((precioUnit + adSummary.unitarioPorPlato) * 100) / 100;
      item.cantidad = cant;
      item.idVariante = detVenta.idVariante;
      item.idDetalleVenta = detVenta.idDetalleVenta;
      item.precioUnitario = precioUnit;
      item.precioAdicionesUnitario = Math.round(adSummary.unitarioPorPlato * 100) / 100;
      item.adiciones = adSummary.list.length > 0 ? adSummary.list : (Array.isArray(item.adiciones) ? item.adiciones : null);
      item.subtotal = Number((cant * precioUnitConAdiciones).toFixed(2));
      if (!isCambioProductoResolution(resolucionNorm)) {
        // En solo reembolso de dinero, nunca guardar campos de reposición
        item.productoEntregado = null;
        item.especificacionesReemplazo = null;
      } else {
        if (item.productoEntregado !== undefined) {
          item.productoEntregado = String(item.productoEntregado || '').trim() || null;
        }
        if (item.especificacionesReemplazo !== undefined) {
          item.especificacionesReemplazo = String(item.especificacionesReemplazo || '').trim() || null;
        }
      }
      if (item.productoPedido === undefined) {
        item.productoPedido = item.nombre || null;
      }
      montoCalculado += item.subtotal;
    }

    const maxVentaTotal = Math.max(0, Number(venta.total || 0));
    const grossDetallesTotal = detallesVenta.reduce((sum, d) => {
      const detKey = Number(d.idDetalleVenta || d.idVariante || 0);
      const adSum = adicionesSummaryByDet.get(detKey) || { totalLinea: 0 };
      const sub = Number(d.subtotal || 0);
      const base = sub > 0 ? sub : Math.max(0, Number(d.precioUnitario || 0)) * Math.max(0, Number(d.cantidad || 0));
      return sum + base + adSum.totalLinea;
    }, 0);
    const grossBase = Math.max(grossDetallesTotal, Number(venta.subtotal || 0));
    // Si la venta tuvo descuento (ej. fidelidad VIP o evento), prorratear proporcionalmente
    // para reembolsar exactamente lo que el cliente pagó por esos productos (nunca más que lo cobrado).
    const montoEfectivoPagado = (grossBase > 0 && maxVentaTotal < grossBase)
      ? Math.round((montoCalculado * (maxVentaTotal / grossBase)) * 100) / 100
      : Math.round(montoCalculado * 100) / 100;

    // Validar productos de reemplazo estructurados (solo cuando hay cambio de producto)
    const esCambioRes = isCambioProductoResolution(resolucionNorm);
    const esDineroRes = isDineroResolution(resolucionNorm);
    const reemplazosNormalizados = esCambioRes
      ? await validateAndBuildProductosReemplazo(productosReemplazo)
      : [];
    const ajusteValorObj = esCambioRes && reemplazosNormalizados.length > 0
      ? computeAjusteValor(montoEfectivoPagado, reemplazosNormalizados)
      : null;

    let finalValorDevuelto = 0;
    if (esDineroRes) {
      if (esCambioRes && reemplazosNormalizados.length > 0) {
        // En "Cambio de producto y devolución de dinero" con reemplazos elegidos:
        // se reembolsa exactamente la diferencia a favor del cliente (lo devuelto menos lo elegido a cambio).
        const diffRefund = Math.max(0, Math.round(montoEfectivoPagado - ajusteValorObj.valorProductosReemplazo));
        if (diffRefund <= 0) {
          const err = new Error(
            `El valor de los productos de reemplazo ($${ajusteValorObj.valorProductosReemplazo.toLocaleString('es-CO')}) iguala o supera el valor pagado de los productos devueltos ($${Math.round(montoEfectivoPagado).toLocaleString('es-CO')}). Selecciona "Cambio de producto" si no corresponde reembolso de dinero.`
          );
          err.statusCode = 400;
          throw err;
        }
        finalValorDevuelto = Math.min(maxVentaTotal, diffRefund);
      } else {
        finalValorDevuelto = Math.min(maxVentaTotal, Math.max(0, Math.round(montoEfectivoPagado)));
      }
    }

    const datosReembolsoObj = validateAndNormalizeDatosReembolso(data.datosReembolso, resolucionNorm, currentUser);
    const estadoReembolsoInicial = esDineroRes ? 'PENDIENTE' : null;
    const refInicial = esDineroRes && isStaffDev && referenciaReembolso
      ? String(referenciaReembolso).trim() || null
      : null;

    const nuevaDevolucion = await Devolucion.create({
      idVenta,
      idCliente: finalClienteId,
      motivo: motivoNorm,
      tipoResolucion: resolucionNorm,
      productosDevueltos: JSON.stringify(productosParsed),
      productosReemplazo: reemplazosNormalizados.length > 0 ? JSON.stringify(reemplazosNormalizados) : null,
      valorDevuelto: finalValorDevuelto,
      ajusteValor: ajusteValorObj ? JSON.stringify(ajusteValorObj) : null,
      datosReembolso: datosReembolsoObj ? JSON.stringify(datosReembolsoObj) : null,
      estadoReembolso: estadoReembolsoInicial,
      referenciaReembolso: refInicial,
      descripcion: descripcion || null,
      evidencia: evidencia || null,
      fecha: new Date(),
      estado: 'PENDIENTE'
    });

    // Registrar en trazabilidad
    try {
      await TrazabilidadService.create({
        tipo: 'Solicitud Devolución',
        entidadNombre: `Devolución DEV-${String(nuevaDevolucion.idDevolucion).padStart(4, '0')}`,
        detalle: `Solicitud de devolución registrada para Venta VEN-${String(idVenta).padStart(4, '0')} (${motivoNorm} - ${resolucionNorm})`,
        motivo: motivoNorm,
        usuarioId: currentUser?.idUsuario || null
      });
    } catch (err) {
      console.warn('Advertencia al registrar trazabilidad de devolución:', err.message);
    }

    invalidateNamespaces(['devoluciones', 'ventas', 'dashboard']);
    return this.getById(nuevaDevolucion.idDevolucion);
  }

  static async _crearOrdenReemplazoParaDevolucion(devolucion, currentUser = null, overrideOpts = {}) {
    const VentaService = require('./ventaService');
    const { DetalleVentaAdicion, Adicion } = require('../../persistence/models');

    const ventaOriginal = await Venta.findByPk(devolucion.idVenta, {
      include: [
        {
          model: Cliente,
          as: 'cliente',
          include: [
            {
              model: User,
              as: 'usuario',
              attributes: ['idUsuario', 'nombre', 'apellidos', 'email', 'telefono', 'numeroDocumento'],
              required: false
            }
          ]
        },
        {
          model: User,
          as: 'usuario',
          attributes: ['idUsuario', 'nombre', 'apellidos', 'email', 'telefono'],
          required: false
        },
        {
          model: DetalleVentaProducto,
          as: 'detalles',
          include: [
            {
              model: Variante,
              as: 'variante',
              include: [{ model: Product, as: 'producto', attributes: ['idProducto', 'nombre', 'precio'] }]
            },
            {
              model: DetalleVentaAdicion,
              as: 'adiciones',
              include: [{ model: Adicion, as: 'adicion' }],
              required: false
            }
          ]
        }
      ]
    });

    if (!ventaOriginal) {
      throw new Error(`No se encontró la venta original #${devolucion.idVenta} para generar la reposición.`);
    }

    const plainVenta = ventaOriginal.get({ plain: true });
    const deliveryCtx = extractVentaDeliveryContext(plainVenta);
    const origObs = parseJsonSafe(plainVenta.observaciones, {});
    const obsProductos = Array.isArray(origObs?.productos) ? origObs.productos : [];
    const devProductos = parseJsonSafe(devolucion.productosDevueltos, []);
    const customReemplazos = parseJsonSafe(devolucion.productosReemplazo, []);
    const ajusteValor = parseJsonSafe(devolucion.ajusteValor, null);

    const codigoDev = `DEV-${String(devolucion.idDevolucion).padStart(4, '0')}`;
    const codigoVen = origObs?.codigoPedido || origObs?.numeroVenta || `VEN-${String(ventaOriginal.idVenta).padStart(4, '0')}`;

    const sourceItems = Array.isArray(devProductos) && devProductos.length > 0
      ? devProductos
      : (plainVenta.detalles || []).map(d => ({
          idDetalleVenta: d.idDetalleVenta,
          idVariante: d.idVariante,
          idProducto: d.variante?.idProducto || d.variante?.producto?.idProducto,
          nombre: d.variante?.producto?.nombre || 'Producto',
          cantidad: Number(d.cantidad) || 1
        }));

    const hasCustomReemplazos = Array.isArray(customReemplazos) && customReemplazos.length > 0;
    const detallesReemplazo = hasCustomReemplazos
      ? customReemplazos.map((rep) => {
          const adicionesRep = Array.isArray(rep.adiciones)
            ? rep.adiciones.map((a) => ({
                idAdicion: a.idAdicion || a.idInsumo || a.id,
                nombre: a.nombre || 'Adición',
                precio: 0,
                cantidad: Math.max(1, Number(a.cantidad) || 1)
              }))
            : [];
          const notasRep = [];
          if (rep.observaciones) notasRep.push(`Esp.: ${rep.observaciones}`);
          if (Array.isArray(rep.ingredientesRemovidos) && rep.ingredientesRemovidos.length > 0) {
            notasRep.push(`Sin: ${rep.ingredientesRemovidos.join(', ')}`);
          }
          return {
            idVariante: rep.idVariante || null,
            idProducto: rep.idProducto || null,
            nombre: rep.nombre || rep.productoNombre || 'Producto de reemplazo',
            cantidad: Math.max(1, Number(rep.cantidad) || 1),
            precioUnitario: 0,
            subtotal: 0,
            observacion: `Reposición por devolución ${codigoDev} (Orig. ${codigoVen})${notasRep.length > 0 ? ` · ${notasRep.join(' · ')}` : ''}`,
            ingredientesRemovidos: Array.isArray(rep.ingredientesRemovidos) ? rep.ingredientesRemovidos : [],
            adiciones: adicionesRep
          };
        })
      : sourceItems.map((item) => {
          const detOrig = (item.idDetalleVenta
            ? (plainVenta.detalles || []).find((d) => Number(d.idDetalleVenta) === Number(item.idDetalleVenta))
            : null)
            || (item.idVariante
              ? (plainVenta.detalles || []).find((d) => Number(d.idVariante) === Number(item.idVariante))
              : null)
            || (item.idProducto
              ? (plainVenta.detalles || []).find((d) => Number(d.variante?.idProducto) === Number(item.idProducto))
              : null);
          const obsMatch = obsProductos.find(
            (p) =>
              (item.idVariante && Number(p.idVariante) === Number(item.idVariante)) ||
              String(p.nombre || '').trim().toLowerCase() === String(item.nombre || '').trim().toLowerCase()
          );

          let adiciones = [];
          if (Array.isArray(obsMatch?.adiciones) && obsMatch.adiciones.length > 0) {
            adiciones = obsMatch.adiciones;
          } else if (Array.isArray(detOrig?.adiciones) && detOrig.adiciones.length > 0) {
            adiciones = detOrig.adiciones.map((a) => ({
              idAdicion: a.idAdicion || a.adicion?.idAdicion,
              nombre: a.adicion?.nombre || a.nombre || 'Adición',
              precio: 0,
              cantidad: Number(a.cantidad) || 1
            }));
          }

          const obsNotas = [];
          if (item.productoEntregado) {
            obsNotas.push(`Entregado por error: ${item.productoEntregado}`);
          }
          if (item.especificacionesReemplazo) {
            obsNotas.push(`Esp. reposición: ${item.especificacionesReemplazo}`);
          } else if (item.especificaciones) {
            obsNotas.push(`Esp. pedido: ${item.especificaciones}`);
          } else if (obsMatch?.observaciones) {
            obsNotas.push(obsMatch.observaciones);
          }

          return {
            idVariante: item.idVariante || detOrig?.idVariante || obsMatch?.idVariante || null,
            idProducto: item.idProducto || detOrig?.variante?.idProducto || detOrig?.variante?.producto?.idProducto || obsMatch?.idProducto || null,
            nombre: item.productoPedido || item.nombre || detOrig?.variante?.producto?.nombre || obsMatch?.nombre || 'Producto',
            cantidad: Math.max(1, Number(item.cantidad) || 1),
            precioUnitario: 0,
            subtotal: 0,
            observacion: `Reposición por devolución ${codigoDev}${obsNotas.length > 0 ? ` (${obsNotas.join(' · ')})` : ''}`,
            ingredientesRemovidos: Array.isArray(item.ingredientesRemovidos)
              ? item.ingredientesRemovidos
              : (Array.isArray(obsMatch?.ingredientesRemovidos) ? obsMatch.ingredientesRemovidos : []),
            personalizaciones: (obsMatch?.personalizaciones && typeof obsMatch.personalizaciones === 'object') ? obsMatch.personalizaciones : undefined,
            adiciones
          };
        });

    const devueltosResumenList = sourceItems.map((it) => ({
      idDetalleVenta: it.idDetalleVenta || null,
      nombre: it.productoPedido || it.nombre || 'Producto',
      cantidad: Math.max(1, Number(it.cantidad) || 1),
      subtotal: Number(it.subtotal || 0)
    }));
    const reemplazoResumenList = hasCustomReemplazos
      ? customReemplazos.map((r) => ({
          idProducto: r.idProducto || null,
          idVariante: r.idVariante || null,
          nombre: r.nombre,
          cantidad: r.cantidad,
          adiciones: r.adiciones || [],
          ingredientesRemovidos: r.ingredientesRemovidos || [],
          observaciones: r.observaciones || null,
          subtotal: Number(r.subtotal || 0)
        }))
      : detallesReemplazo.map((d) => ({
          idProducto: d.idProducto || null,
          idVariante: d.idVariante || null,
          nombre: d.nombre,
          cantidad: d.cantidad,
          adiciones: d.adiciones || [],
          ingredientesRemovidos: d.ingredientesRemovidos || [],
          observaciones: d.observacion || null,
          subtotal: 0
        }));

    const resumenCambioItems = sourceItems
      .filter((it) => it.productoEntregado || it.especificacionesReemplazo)
      .map((it) => {
        const pedidoNom = it.productoPedido || it.nombre || 'Producto';
        const parts = [`Pidió: ${pedidoNom}`];
        if (it.productoEntregado) parts.push(`Recibió: ${it.productoEntregado}`);
        if (it.especificacionesReemplazo) parts.push(`Obs.: ${it.especificacionesReemplazo}`);
        return parts.join(' / ');
      })
      .join(' | ');

    const specParts = [
      `DEVOLUCIÓN ${codigoDev} (Pedido original ${codigoVen})`,
      `Cambio de alimento: ${devolucion.motivo}`
    ];
    specParts.push(`Devuelto: ${devueltosResumenList.map((d) => `${d.cantidad}x ${d.nombre}`).join(', ')}`);
    if (hasCustomReemplazos) {
      specParts.push(`Reemplazo elegido: ${reemplazoResumenList.map((r) => `${r.cantidad}x ${r.nombre}`).join(', ')}`);
    }
    if (ajusteValor && ajusteValor.tipoAjuste !== 'SIN_DIFERENCIA') {
      if (ajusteValor.tipoAjuste === 'SALDO_A_FAVOR_CLIENTE') {
        specParts.push(`Ajuste: Saldo a favor cliente $${Number(ajusteValor.montoReembolsoPorDiferencia || 0).toLocaleString('es-CO')}`);
      } else if (ajusteValor.tipoAjuste === 'EXCEDENTE_CLIENTE') {
        specParts.push(`Ajuste: Excedente cliente $${Number(ajusteValor.montoExcedenteCliente || 0).toLocaleString('es-CO')}`);
      }
    }
    if (resumenCambioItems) {
      specParts.push(resumenCambioItems);
    }
    if (devolucion.descripcion) {
      specParts.push(`Detalle cliente: ${String(devolucion.descripcion).trim()}`);
    }
    if (deliveryCtx.especificaciones) {
      specParts.push(`Obs. originales: ${deliveryCtx.especificaciones}`);
    }
    if (overrideOpts?.especificacionesReposicion) {
      specParts.push(`Nota reposición: ${String(overrideOpts.especificacionesReposicion).trim()}`);
    }

    const ordenReemplazo = await VentaService.create({
      idUsuario: deliveryCtx.idUsuario || currentUser?.idUsuario,
      idCliente: devolucion.idCliente || deliveryCtx.idCliente || null,
      aprobadoPorUsuarioId: currentUser?.idUsuario || null,
      _trustedDevolucion: true,
      esDevolucion: true,
      idDevolucionAsociada: devolucion.idDevolucion,
      codigoDevolucionAsociada: codigoDev,
      idVentaOriginal: ventaOriginal.idVenta,
      codigoVentaOriginal: codigoVen,
      productosDevueltosResumen: devueltosResumenList,
      productosReemplazoResumen: reemplazoResumenList,
      ajusteValorDevolucion: ajusteValor || null,
      tipoVenta: deliveryCtx.tipoVenta,
      origen: deliveryCtx.origen,
      tipoEntrega: deliveryCtx.tipoEntrega,
      mesa: deliveryCtx.mesa,
      empaqueParaLlevar: deliveryCtx.empaqueParaLlevar,
      direccion: deliveryCtx.direccion,
      telefono: deliveryCtx.telefono,
      clienteNombre: deliveryCtx.clienteNombre,
      metodoPago: 'Devolución / Reposición',
      estadoPago: 'Reposición sin costo',
      estadoEntrega: 'PENDIENTE',
      estadoAprobacion: 'APROBADO',
      subtotal: 0,
      descuentoAplicado: 0,
      total: 0,
      especificaciones: specParts.join(' · '),
      detalles: detallesReemplazo
    });

    return { ordenReemplazo, deliveryCtx, codigoDev, codigoVen };
  }

  static async updateEstado(idDevolucion, updateData, currentUser = null) {
    await ensureDevolucionSchemaReady();
    const devolucion = await Devolucion.findByPk(idDevolucion, {
      include: [{ model: Venta, as: 'venta' }]
    });

    if (!devolucion) {
      throw new Error(`Devolución #${idDevolucion} no encontrada.`);
    }

    const {
      estado,
      motivoRechazo,
      accionRealizada,
      valorDevuelto,
      tipoResolucion,
      estadoReembolso,
      referenciaReembolso,
      especificacionesReposicion
    } = updateData;

    const currentEstado = String(devolucion.estado || 'PENDIENTE').toUpperCase().trim();
    const currentEstadoReembolso = String(devolucion.estadoReembolso || '').toUpperCase().trim();

    if (currentEstado === 'COMPLETADA') {
      throw new Error('Esta devolución ya fue completada y cerrada; no admite nuevas modificaciones.');
    }
    if (currentEstado === 'RECHAZADA') {
      throw new Error('Esta devolución ya fue rechazada; para corregir datos o volver a solicitar debe crearse una nueva solicitud.');
    }

    let estadoReembolsoNorm = undefined;
    if (estadoReembolso !== undefined && estadoReembolso !== null && String(estadoReembolso).trim() !== '') {
      estadoReembolsoNorm = String(estadoReembolso).toUpperCase().trim();
      if (!POLICIES.ESTADOS_REEMBOLSO.includes(estadoReembolsoNorm)) {
        throw new Error(`Estado de reembolso inválido. Valores permitidos: ${POLICIES.ESTADOS_REEMBOLSO.join(', ')}.`);
      }
      if (estadoReembolsoNorm === 'NO_VALIDO' && !String(motivoRechazo || '').trim() && !String(referenciaReembolso || '').trim()) {
        throw new Error('Debe indicar el motivo por el cual el reembolso o los datos bancarios no son válidos.');
      }
    }

    let resolucionFinal = devolucion.tipoResolucion;
    if (tipoResolucion !== undefined && tipoResolucion !== null && String(tipoResolucion).trim() !== '') {
      const candidateRes = String(tipoResolucion).trim();
      const esResValida = POLICIES.RESOLUCIONES.some((r) => r.toLowerCase() === candidateRes.toLowerCase());
      if (!esResValida) {
        throw new Error(`Tipo de resolución inválido. Opciones válidas: ${POLICIES.RESOLUCIONES.join(', ')}.`);
      }
      resolucionFinal = candidateRes;
    }

    // Permitir actualizaciones enfocadas al estado del reembolso sin enviar explícitamente `estado`:
    // Si una devolución SOLO de dinero en PENDIENTE recibe estadoReembolso = NO_VALIDO, pasa a RECHAZADA
    // para que el cliente pueda corregir sus datos bancarios y enviar una nueva solicitud sin bloqueo.
    let estadoNorm = String(estado || '').toUpperCase().trim();
    if (!estadoNorm) {
      if (
        estadoReembolsoNorm === 'NO_VALIDO' &&
        currentEstado === 'PENDIENTE' &&
        isDineroResolution(resolucionFinal) &&
        !isCambioProductoResolution(resolucionFinal)
      ) {
        estadoNorm = 'RECHAZADA';
      } else {
        estadoNorm = currentEstado;
      }
    }

    if (!POLICIES.ESTADOS.includes(estadoNorm)) {
      throw new Error(`Estado inválido. Valores permitidos: ${POLICIES.ESTADOS.join(', ')}.`);
    }

    // Reglas estrictas de máquina de estados
    if (currentEstado === 'PENDIENTE' && estadoNorm === 'COMPLETADA') {
      throw new Error('Debe aprobar la devolución antes de marcarla como completada.');
    }
    if (currentEstado === 'APROBADA' && estadoNorm === 'PENDIENTE') {
      throw new Error('No es posible regresar una devolución aprobada a estado PENDIENTE.');
    }
    if (currentEstado === 'APROBADA' && estadoNorm === 'RECHAZADA') {
      if (devolucion.idVentaReemplazo) {
        throw new Error(`No es posible rechazar esta devolución porque ya se generó la orden de reposición ${devolucion.codigoVentaReemplazo || `#${devolucion.idVentaReemplazo}`}.`);
      }
      if (currentEstadoReembolso === 'REALIZADO') {
        throw new Error('No es posible rechazar una devolución cuyo reembolso ya fue confirmado como REALIZADO.');
      }
    }

    if (estadoNorm === 'RECHAZADA' && !String(motivoRechazo || '').trim()) {
      throw new Error('Debe especificar el motivo del rechazo de la devolución.');
    }

    const nextEstadoReembolso = estadoReembolsoNorm
      || (isDineroResolution(resolucionFinal) ? (currentEstadoReembolso || 'PENDIENTE') : null);

    if (estadoNorm === 'COMPLETADA' && isDineroResolution(resolucionFinal)) {
      if (nextEstadoReembolso === 'NO_VALIDO' && !isCambioProductoResolution(resolucionFinal)) {
        throw new Error('No puedes completar una devolución de dinero cuyo reembolso fue marcado como NO_VALIDO; recházala o confirma primero un reembolso válido.');
      }
      if (nextEstadoReembolso === 'PENDIENTE') {
        throw new Error('Antes de marcar como COMPLETADA una devolución con reembolso de dinero, debes confirmar que el reembolso fue REALIZADO.');
      }
    }

    if (valorDevuelto !== undefined && valorDevuelto !== null && valorDevuelto !== '') {
      const parsedVal = Number(valorDevuelto);
      if (!Number.isFinite(parsedVal) || parsedVal < 0) {
        throw new Error('El valor devuelto debe ser un monto numérico mayor o igual a 0.');
      }
      if (!isDineroResolution(resolucionFinal) && parsedVal > 0) {
        throw new Error('Una devolución de solo cambio de producto no puede tener valor monetario devuelto mayor a $0.');
      }
      const maxVenta = devolucion.venta ? Math.max(0, Number(devolucion.venta.total || 0)) : null;
      if (maxVenta !== null && parsedVal > maxVenta) {
        throw new Error(`El valor devuelto ($${parsedVal.toLocaleString('es-CO')}) no puede superar el total pagado de la venta ($${maxVenta.toLocaleString('es-CO')}).`);
      }
      devolucion.valorDevuelto = Math.round(parsedVal * 100) / 100;
    }

    devolucion.estado = estadoNorm;
    devolucion.tipoResolucion = resolucionFinal;
    devolucion.fechaResolucion = new Date();
    devolucion.usuarioResolucionId = currentUser?.idUsuario || null;

    if (!isDineroResolution(resolucionFinal)) {
      devolucion.valorDevuelto = 0;
      devolucion.estadoReembolso = null;
    }

    if (motivoRechazo !== undefined) devolucion.motivoRechazo = String(motivoRechazo || '').trim() || null;
    if (accionRealizada !== undefined) devolucion.accionRealizada = String(accionRealizada || '').trim() || null;
    if (estadoReembolsoNorm !== undefined && isDineroResolution(resolucionFinal)) {
      devolucion.estadoReembolso = estadoReembolsoNorm;
    }
    if (referenciaReembolso !== undefined) devolucion.referenciaReembolso = String(referenciaReembolso || '').trim() || null;

    if (estadoNorm === 'RECHAZADA' && isDineroResolution(resolucionFinal) && devolucion.estadoReembolso !== 'REALIZADO' && !estadoReembolsoNorm) {
      devolucion.estadoReembolso = 'NO_VALIDO';
    }

    if ((estadoNorm === 'APROBADA' || estadoNorm === 'COMPLETADA') && isCambioProductoResolution(resolucionFinal) && !devolucion.idVentaReemplazo) {
      const { ordenReemplazo, deliveryCtx, codigoDev } = await this._crearOrdenReemplazoParaDevolucion(
        devolucion,
        currentUser,
        { especificacionesReposicion }
      );
      const codReemplazo = ordenReemplazo?.numeroVenta || (ordenReemplazo?.idVenta ? `VEN-${String(ordenReemplazo.idVenta).padStart(4, '0')}` : null);
      devolucion.idVentaReemplazo = ordenReemplazo?.idVenta || ordenReemplazo?.id || null;
      devolucion.codigoVentaReemplazo = codReemplazo;

      const resumenReposicion = `Orden de reposición generada (${codReemplazo || 'DEVOLUCIÓN'}) para ${deliveryCtx.clienteNombre} · ${deliveryCtx.tipoEntrega}${deliveryCtx.direccion ? ` (${deliveryCtx.direccion})` : ''}`;
      if (!devolucion.accionRealizada) {
        devolucion.accionRealizada = resumenReposicion;
      } else if (!String(devolucion.accionRealizada).includes(codReemplazo || codigoDev)) {
        devolucion.accionRealizada = `${devolucion.accionRealizada} | ${resumenReposicion}`;
      }
    }

    if (estadoReembolsoNorm === 'REALIZADO' && !devolucion.accionRealizada) {
      const refText = devolucion.referenciaReembolso ? ` (Ref: ${devolucion.referenciaReembolso})` : '';
      devolucion.accionRealizada = `Reembolso confirmado y ejecutado${refText}`;
    } else if (estadoReembolsoNorm === 'NO_VALIDO' && !devolucion.accionRealizada) {
      devolucion.accionRealizada = `Reembolso marcado como no válido: ${devolucion.motivoRechazo || devolucion.referenciaReembolso || 'Datos inválidos'}`;
    }

    await devolucion.save();
    invalidateNamespaces(['devoluciones', 'ventas', 'dashboard', 'produccion', 'insumos', 'productos']);

    // Registrar en trazabilidad
    try {
      const codigoDev = `DEV-${String(idDevolucion).padStart(4, '0')}`;
      const codigoVen = `VEN-${String(devolucion.idVenta).padStart(4, '0')}`;
      let detTraz = `Devolución ${codigoDev} actualizada a estado: ${estadoNorm}`;
      if (estadoNorm === 'RECHAZADA') {
        detTraz += `. Motivo: ${motivoRechazo}`;
      } else if (estadoNorm === 'COMPLETADA' && accionRealizada) {
        detTraz += `. Acción: ${accionRealizada}`;
      }

      await TrazabilidadService.create({
        tipo: `Devolución ${estadoNorm}`,
        entidadNombre: `Devolución ${codigoDev}`,
        detalle: `${detTraz} (Venta ${codigoVen})`,
        motivo: estadoNorm === 'RECHAZADA' ? motivoRechazo : devolucion.motivo,
        usuarioId: currentUser?.idUsuario || null
      });
    } catch (err) {
      console.warn('Advertencia al registrar trazabilidad de actualización de devolución:', err.message);
    }

    return this.getById(idDevolucion);
  }
}

DevolucionService.validateAndNormalizeDatosReembolso = validateAndNormalizeDatosReembolso;
DevolucionService.extractVentaDeliveryContext = extractVentaDeliveryContext;
DevolucionService.calculateSaleEligibility = calculateSaleEligibility;
DevolucionService.computeAjusteValor = computeAjusteValor;

module.exports = DevolucionService;
