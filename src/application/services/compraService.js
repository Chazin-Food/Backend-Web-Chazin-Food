const { Op } = require('sequelize');
const { Compra, DetalleCompraInsumo, Proveedor, Insumo, LoteInsumo, User, sequelize } = require('../../persistence/models');
const TrazabilidadService = require('./trazabilidadService');
const { parsePaginationParams, buildPaginatedResponse } = require('../../infrastructure/utils/paginationUtils');
const { getColombiaDateISO, extractDateOnlyISO } = require('../../infrastructure/utils/colombiaDateUtils');
const { ensureInsumoVentaProductoSchemaOnce } = require('../../infrastructure/utils/dbUtils');
const { isInsumoNoStockControl } = require('../../infrastructure/utils/stockFefoUtils');
const { normalizeUnit, resolveInventoryItemType } = require('../../infrastructure/utils/unitUtils');
const { invalidateNamespaces } = require('../../infrastructure/utils/apiCache');

function hasStockControlEnabled(insumoObj) {
  if (!insumoObj) return true;
  if (isInsumoNoStockControl(insumoObj)) return false;
  if (String(insumoObj.descripcion || '').includes('[NO_STOCK_CONTROL]')) return false;
  return true;
}

function resolveCompraTipoSummary(detalles = []) {
  let totalInsumosCocina = 0;
  let totalProductosReventa = 0;
  for (const d of (detalles || [])) {
    const tipo = resolveInventoryItemType(d?.insumo || d);
    if (tipo === 'PRODUCTO_REVENTA') totalProductosReventa++;
    else totalInsumosCocina++;
  }
  let tipoCompra = 'INSUMOS';
  if (totalProductosReventa > 0 && totalInsumosCocina > 0) {
    tipoCompra = 'MIXTA';
  } else if (totalProductosReventa > 0) {
    tipoCompra = 'REVENTA';
  }
  return { tipoCompra, totalInsumosCocina, totalProductosReventa };
}

const ESTADO_RECIBIDA = 'RECIBIDA';
const ESTADO_PENDIENTE = 'PENDIENTE';
const ESTADO_CANCELADA = 'CANCELADA';
const ESTADO_DEVUELTA_PARCIAL = 'DEVUELTA_PARCIAL';
const ESTADO_EN_ESPERA = 'EN_ESPERA';

function normalizarEstado(estado) {
  const e = String(estado || '').trim().toUpperCase();
  if (e === ESTADO_RECIBIDA) return ESTADO_RECIBIDA;
  if (e === ESTADO_PENDIENTE) return ESTADO_PENDIENTE;
  if (e === ESTADO_EN_ESPERA || e === 'EN_PROCESO') return ESTADO_EN_ESPERA;
  if (e === ESTADO_CANCELADA) return ESTADO_CANCELADA;
  if (e === ESTADO_DEVUELTA_PARCIAL || e === 'PARCIAL' || e === 'DEVUELTA') return ESTADO_DEVUELTA_PARCIAL;
  if (e === 'COMPLETADA') return ESTADO_RECIBIDA;
  if (e === 'ANULADA') return ESTADO_CANCELADA;
  if (e === 'PENDIENTE' || e === 'PENDIENTES' || e === 'PEND') return ESTADO_PENDIENTE;
  if (e === 'RECIBIDA' || e === 'RECIBIDO' || e === 'REC') return ESTADO_RECIBIDA;
  if (e === 'CANCELADA' || e === 'CANCELADO' || e === 'ANULADA' || e === 'ANULADO') return ESTADO_CANCELADA;
  return ESTADO_PENDIENTE;
}

function esEstadoRecibida(estado) {
  return normalizarEstado(estado) === ESTADO_RECIBIDA;
}

function esEstadoPendiente(estado) {
  return normalizarEstado(estado) === ESTADO_PENDIENTE;
}

function esEstadoCancelada(estado) {
  return normalizarEstado(estado) === ESTADO_CANCELADA;
}

function formatCompraInsumo(insumoObj) {
  if (!insumoObj) return null;
  const raw = insumoObj.get ? insumoObj.get({ plain: true }) : insumoObj;
  const controlarStock = hasStockControlEnabled(raw);
  const stockActual = parseFloat(raw.stock || 0);
  const stockMinimo = parseFloat(raw.stockMinimo || 0);
  const stockMaximo = raw.stockMaximo !== undefined && raw.stockMaximo !== null ? parseFloat(raw.stockMaximo) : 0;
  const puedeComprar = controlarStock && stockMaximo > 0
    ? Math.max(0, Number((stockMaximo - stockActual).toFixed(2)))
    : null;
  const tipoItem = resolveInventoryItemType(raw);
  return {
    idInsumo: raw.idInsumo,
    nombre: raw.nombre,
    unidadMedida: normalizeUnit(raw.unidadMedida, 'und'),
    precioUnitario: parseFloat(raw.precioUnitario || 0),
    precioVenta: parseFloat(raw.precioVenta || 0),
    esProducto: tipoItem === 'PRODUCTO_REVENTA' ? 1 : 0,
    tipoItem,
    controlarStock,
    stock: stockActual,
    stockMinimo,
    stockMaximo,
    puedeComprar
  };
}

function parseDetallesCancelacionObj(raw) {
  if (!raw) return null;
  let parsed = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
    try {
      parsed = JSON.parse(trimmed);
    } catch (_) {
      return null;
    }
  }
  return parsed && !Array.isArray(parsed) && typeof parsed === 'object' ? parsed : null;
}

function normalizeEstadoDinero(rawEstado) {
  const est = String(rawEstado || 'REEMBOLSADO').trim().toUpperCase();
  if (est === 'PENDIENTE' || est === 'EN_PROCESO') return 'EN_PROCESO';
  if (est === 'ENTREGA_INMEDIATA' || est === 'REEMBOLSADO') return 'REEMBOLSADO';
  if (est === 'SALDO_A_FAVOR') return 'SALDO_A_FAVOR';
  if (est === 'NO_APLICA') return 'NO_APLICA';
  return 'REEMBOLSADO';
}

function roundQty(val) {
  return Math.round((Number(val) || 0) * 100) / 100;
}

function isInsumoActivoRecord(insumo) {
  if (!insumo || Number(insumo.eliminado || 0) === 1) return false;
  const est = insumo.estado;
  if (est === undefined || est === null) return true;
  return est === 1 || est === '1' || est === true || String(est).trim().toLowerCase() === 'activo';
}

/**
 * Calcula la inversión neta real de una compra considerando anulaciones, cambios de producto y reembolsos:
 * - Cambio de producto / merma sin devolución de dinero (estadoDinero = NO_APLICA): la inversión se mantiene.
 * - Reembolso o saldo a favor: descuenta el monto reembolsado del total de compra.
 * - Cancelación simple legacy (sin detallesCancelacion estructurado): inversión neta = 0.
 */
function calcularInversionNetaCompra(estado, total, detallesCancelacion) {
  const e = String(estado || '').trim().toUpperCase();
  const totalCompra = Math.max(0, parseFloat(total) || 0);
  const dcObj = parseDetallesCancelacionObj(detallesCancelacion);
  const estDinero = String(dcObj?.estadoDinero || '').trim().toUpperCase();
  const montoReemb = Math.max(0, parseFloat(dcObj?.montoReembolsado || 0) || 0);

  if (e === 'CANCELADA' || e === 'ANULADA') {
    if (!dcObj) return 0;
    if (estDinero === 'NO_APLICA') return totalCompra;
    if (montoReemb > 0) return Math.max(0, roundQty(totalCompra - montoReemb));
    return 0;
  }

  if (e === 'DEVUELTA_PARCIAL' || e === 'EN_ESPERA') {
    if (dcObj && estDinero !== 'NO_APLICA' && montoReemb > 0) {
      return Math.max(0, roundQty(totalCompra - montoReemb));
    }
    return totalCompra;
  }

  return totalCompra;
}

class CompraService {
  static async getAll(filterObj = {}) {
    await ensureInsumoVentaProductoSchemaOnce();
    const { isPaginated, page, limit, offset } = parsePaginationParams(filterObj, { defaultLimit: 5, maxLimit: 100 });
    const where = {};
    const andClauses = [];

    if (filterObj.estado && filterObj.estado !== 'Todos') {
      const eNorm = normalizarEstado(filterObj.estado);
      andClauses.push({ estado: eNorm });
    }

    if (filterObj.search && String(filterObj.search).trim()) {
      const q = String(filterObj.search).trim();
      const digits = q.replace(/\D/g, '');
      const searchOr = [
        { numeroFactura: { [Op.like]: `%${q}%` } },
        { '$proveedor.nombre$': { [Op.like]: `%${q}%` } }
      ];
      if (digits && /^\d+$/.test(digits)) {
        searchOr.push({ idCompra: Number(digits) });
      }
      andClauses.push({ [Op.or]: searchOr });
    }

    if (andClauses.length > 0) {
      where[Op.and] = andClauses;
    }

    const queryOptions = {
      where,
      include: [
        { model: Proveedor, as: 'proveedor', attributes: ['idProveedor', 'nombre', 'nombreContacto', 'telefono', 'correo'] },
        { model: User, as: 'usuarioCancelacion', attributes: ['idUsuario', 'nombre', 'apellidos'], required: false },
        {
          model: DetalleCompraInsumo,
          as: 'detalles',
          separate: true,
          include: [{ model: Insumo, as: 'insumo', attributes: ['idInsumo', 'nombre', 'unidadMedida', 'precioUnitario', 'precioVenta', 'esProducto', 'stock', 'stockMinimo', 'stockMaximo', 'descripcion'] }]
        },
        { model: LoteInsumo, as: 'lotes', separate: true, required: false }
      ],
      order: [['idCompra', 'DESC']],
      subQuery: false
    };

    const rawTipoCompraFilter = String(filterObj.tipoCompra || '').toUpperCase().trim();
    const hasTipoCompraFilter = ['INSUMOS', 'REVENTA', 'MIXTA'].includes(rawTipoCompraFilter);

    let compras;
    let totalCount = null;
    let summary = null;
    if (isPaginated && !hasTipoCompraFilter) {
      const [paged, allStatusRows] = await Promise.all([
        Compra.findAndCountAll({
          ...queryOptions,
          limit,
          offset,
          distinct: true
        }),
        Compra.findAll({
          attributes: ['estado', 'total', 'detallesCancelacion'],
          raw: true
        }).catch(() => [])
      ]);
      compras = paged.rows;
      totalCount = paged.count;
      let completadas = 0;
      let anuladas = 0;
      let enEspera = 0;
      let montoTotal = 0;
      let montoReembolsado = 0;
      let montoReembolsoPendiente = 0;
      for (const r of allStatusRows) {
        const e = String(r.estado || '').toUpperCase();
        const dcObj = parseDetallesCancelacionObj(r.detallesCancelacion);
        const estDinero = String(dcObj?.estadoDinero || '').toUpperCase();
        const montoReemb = Math.max(0, parseFloat(dcObj?.montoReembolsado || 0) || 0);

        if (e === 'COMPLETADA' || e === 'RECIBIDA') {
          completadas++;
        }
        if (e === 'EN_ESPERA') {
          enEspera++;
        }
        if (e === 'ANULADA' || e === 'CANCELADA') {
          anuladas++;
        }

        montoTotal += calcularInversionNetaCompra(e, r.total, dcObj);

        if (e === 'ANULADA' || e === 'CANCELADA' || e === 'DEVUELTA_PARCIAL' || e === 'EN_ESPERA') {
          if (estDinero === 'REEMBOLSADO' || estDinero === 'ENTREGA_INMEDIATA' || (!estDinero && montoReemb > 0)) {
            montoReembolsado += montoReemb;
          } else if (estDinero === 'EN_PROCESO' || estDinero === 'PENDIENTE') {
            montoReembolsoPendiente += montoReemb;
          }
        }
      }
      summary = {
        total: allStatusRows.length,
        completadas,
        anuladas,
        enEspera,
        montoTotal: Math.round(montoTotal * 100) / 100,
        montoReembolsado: Math.round(montoReembolsado * 100) / 100,
        montoReembolsoPendiente: Math.round(montoReembolsoPendiente * 100) / 100
      };
    } else {
      compras = await Compra.findAll(queryOptions);
    }

    const formatted = compras.map(c => {
      let detCanc = null;
      if (c.detallesCancelacion) {
        try {
          detCanc = typeof c.detallesCancelacion === 'string' && (c.detallesCancelacion.startsWith('[') || c.detallesCancelacion.startsWith('{'))
            ? JSON.parse(c.detallesCancelacion)
            : c.detallesCancelacion;
        } catch (_) {
          detCanc = c.detallesCancelacion;
        }
      }

      const formattedDetalles = (c.detalles || []).map(d => {
        let lotesParsed = [];
        if (d.lotes) {
          try {
            lotesParsed = typeof d.lotes === 'string' && (d.lotes.startsWith('[') || d.lotes.startsWith('{'))
              ? JSON.parse(d.lotes)
              : d.lotes;
          } catch (_) { }
        }
        const insumoFmt = formatCompraInsumo(d.insumo);
        return {
          idDetalleCompra: d.idDetalleCompra,
          idInsumo: d.idInsumo,
          cantidad: d.cantidad,
          precioUnitario: d.precioUnitario,
          subtotal: d.subtotal,
          iva: parseFloat(d.iva || 0),
          porcentajeIva: parseFloat(d.porcentajeIva || 0),
          incluyeIva: d.incluyeIva ? 1 : 0,
          numeroLote: d.numeroLote || null,
          fechaVencimiento: d.fechaVencimiento || null,
          lotes: Array.isArray(lotesParsed) ? lotesParsed : [],
          tipoItem: insumoFmt?.tipoItem || 'INSUMO_COCINA',
          insumo: insumoFmt
        };
      });
      const tipoSummary = resolveCompraTipoSummary(formattedDetalles);

      return {
        id: c.idCompra,
        idCompra: c.idCompra,
        idProveedor: c.idProveedor,
        numeroFactura: c.numeroFactura || `COMP-${String(c.idCompra).padStart(4, '0')}`,
        fechaFactura: c.fechaFactura || null,
        incluyeIva: c.incluyeIva ? 1 : 0,
        subtotal: parseFloat(c.subtotal || c.total || 0),
        iva: parseFloat(c.iva || 0),
        proveedorNombre: c.proveedor ? c.proveedor.nombre : 'Sin proveedor',
        fechaCompra: c.fechaCompra,
        total: c.total,
        estado: c.estado,
        tipoCompra: tipoSummary.tipoCompra,
        resumenTipos: {
          totalInsumosCocina: tipoSummary.totalInsumosCocina,
          totalProductosReventa: tipoSummary.totalProductosReventa
        },
        motivoCancelacion: c.motivoCancelacion || null,
        detallesCancelacion: detCanc,
        fechaCancelacion: c.fechaCancelacion || null,
        usuarioCancelacionId: c.usuarioCancelacionId || null,
        usuarioCancelacionNombre: c.usuarioCancelacion
          ? [c.usuarioCancelacion.nombre, c.usuarioCancelacion.apellidos].filter(Boolean).join(' ')
          : null,
        proveedor: c.proveedor || null,
        lotes: (c.lotes || []).map(l => ({
          idLote: l.idLote,
          idInsumo: l.idInsumo,
          numeroLote: l.numeroLote,
          cantidad: l.cantidad,
          cantidadDisponible: l.cantidadDisponible,
          fechaVencimiento: l.fechaVencimiento,
          estado: l.estado
        })),
        detalles: formattedDetalles
      };
    });

    const filteredFormatted = hasTipoCompraFilter
      ? formatted.filter((c) => c.tipoCompra === rawTipoCompraFilter)
      : formatted;

    if (isPaginated) {
      if (hasTipoCompraFilter) {
        const sliced = filteredFormatted.slice(offset, offset + limit);
        const resp = buildPaginatedResponse(sliced, filteredFormatted.length, page, limit);
        return resp;
      }
      const resp = buildPaginatedResponse(filteredFormatted, totalCount ?? filteredFormatted.length, page, limit);
      if (summary) resp.summary = summary;
      return resp;
    }
    return filteredFormatted;
  }

  static async getById(id) {
    await ensureInsumoVentaProductoSchemaOnce();
    const c = await Compra.findByPk(id, {
      include: [
        { model: Proveedor, as: 'proveedor', attributes: ['idProveedor', 'nombre', 'nombreContacto', 'telefono', 'correo'] },
        { model: User, as: 'usuarioCancelacion', attributes: ['idUsuario', 'nombre', 'apellidos'], required: false },
        {
          model: DetalleCompraInsumo, as: 'detalles',
          include: [{ model: Insumo, as: 'insumo', attributes: ['idInsumo', 'nombre', 'unidadMedida', 'precioUnitario', 'precioVenta', 'esProducto', 'stock', 'stockMinimo', 'stockMaximo', 'descripcion'] }]
        },
        { model: LoteInsumo, as: 'lotes', required: false }
      ]
    });
    if (!c) {
      const error = new Error('Compra no encontrada');
      error.statusCode = 404;
      throw error;
    }

    let detCanc = null;
    if (c.detallesCancelacion) {
      try {
        detCanc = typeof c.detallesCancelacion === 'string' && (c.detallesCancelacion.startsWith('[') || c.detallesCancelacion.startsWith('{'))
          ? JSON.parse(c.detallesCancelacion)
          : c.detallesCancelacion;
      } catch (_) {
        detCanc = c.detallesCancelacion;
      }
    }

    const formattedDetalles = (c.detalles || []).map(d => {
      let lotesParsed = [];
      if (d.lotes) {
        try {
          lotesParsed = typeof d.lotes === 'string' && (d.lotes.startsWith('[') || d.lotes.startsWith('{'))
            ? JSON.parse(d.lotes)
            : d.lotes;
        } catch (_) { }
      }
      const insumoFmt = formatCompraInsumo(d.insumo);
      return {
        idDetalleCompra: d.idDetalleCompra,
        idInsumo: d.idInsumo,
        cantidad: d.cantidad,
        precioUnitario: d.precioUnitario,
        subtotal: d.subtotal,
        iva: parseFloat(d.iva || 0),
        porcentajeIva: parseFloat(d.porcentajeIva || 0),
        incluyeIva: d.incluyeIva ? 1 : 0,
        numeroLote: d.numeroLote || null,
        fechaVencimiento: d.fechaVencimiento || null,
        lotes: Array.isArray(lotesParsed) ? lotesParsed : [],
        tipoItem: insumoFmt?.tipoItem || 'INSUMO_COCINA',
        insumo: insumoFmt
      };
    });
    const tipoSummary = resolveCompraTipoSummary(formattedDetalles);

    return {
      id: c.idCompra,
      idCompra: c.idCompra,
      idProveedor: c.idProveedor,
      numeroFactura: c.numeroFactura || `COMP-${String(c.idCompra).padStart(4, '0')}`,
      fechaFactura: c.fechaFactura || null,
      incluyeIva: c.incluyeIva ? 1 : 0,
      subtotal: parseFloat(c.subtotal || c.total || 0),
      iva: parseFloat(c.iva || 0),
      proveedorNombre: c.proveedor ? c.proveedor.nombre : 'Sin proveedor',
      fechaCompra: c.fechaCompra,
      total: c.total,
      estado: c.estado,
      tipoCompra: tipoSummary.tipoCompra,
      resumenTipos: {
        totalInsumosCocina: tipoSummary.totalInsumosCocina,
        totalProductosReventa: tipoSummary.totalProductosReventa
      },
      motivoCancelacion: c.motivoCancelacion || null,
      detallesCancelacion: detCanc,
      fechaCancelacion: c.fechaCancelacion || null,
      usuarioCancelacionId: c.usuarioCancelacionId || null,
      usuarioCancelacionNombre: c.usuarioCancelacion
        ? [c.usuarioCancelacion.nombre, c.usuarioCancelacion.apellidos].filter(Boolean).join(' ')
        : null,
      proveedor: c.proveedor || null,
      lotes: (c.lotes || []).map(l => ({
        idLote: l.idLote,
        idInsumo: l.idInsumo,
        numeroLote: l.numeroLote,
        cantidad: l.cantidad,
        cantidadDisponible: l.cantidadDisponible,
        fechaVencimiento: l.fechaVencimiento,
        estado: l.estado
      })),
      detalles: formattedDetalles
    };
  }

  static async create(data) {
    const estadoEntrada = data.estado !== undefined && data.estado !== null ? data.estado : 'RECIBIDA';

    // Si viene explícito PENDIENTE, se respeta PENDIENTE; si viene RECIBIDA o default, se crea en RECIBIDA
    // para reabastecer de inmediato el inventario tal como pide el usuario.
    const estadoNormalizado = (String(estadoEntrada).toUpperCase() === ESTADO_PENDIENTE)
      ? ESTADO_PENDIENTE
      : ESTADO_RECIBIDA;

    console.log(`==========================================================================`);
    console.log(`[COMPRA CREATE] NUEVA COMPRA solicitada`);
    console.log(`[COMPRA CREATE]   - estadoNormalizado: ${estadoNormalizado}`);
    console.log(`[COMPRA CREATE]   - Cantidad de detalles: ${(data.detalles || []).length}`);
    console.log(`[COMPRA CREATE]   - Usuario ID responsable: ${data.usuarioId || 'No especificado'}`);
    console.log(`==========================================================================`);

    const idProv = data.idProveedor ? parseInt(data.idProveedor) : null;
    if (!idProv) {
      const error = new Error('El proveedor es obligatorio para registrar la compra');
      error.statusCode = 400;
      throw error;
    }

    const proveedorRecord = await Proveedor.findByPk(idProv);
    if (!proveedorRecord || Number(proveedorRecord.eliminado || 0) === 1) {
      const error = new Error('El proveedor seleccionado no existe o fue eliminado.');
      error.statusCode = 400;
      throw error;
    }
    const provEstado = proveedorRecord.estado;
    const provActivo =
      provEstado === 1 ||
      provEstado === '1' ||
      provEstado === true ||
      String(provEstado || '').trim().toLowerCase() === 'activo';
    if (!provActivo) {
      const error = new Error(
        `El proveedor "${proveedorRecord.nombre}" está inactivo y no puede asociarse a nuevas compras. Actívalo primero o selecciona otro proveedor.`
      );
      error.statusCode = 400;
      throw error;
    }

    const numFactura = data.numeroFactura ? String(data.numeroFactura).trim() : '';
    if (!numFactura) {
      const error = new Error('El número de factura es obligatorio');
      error.statusCode = 400;
      throw error;
    }

    // Ítem #75: Validar que el número de factura no esté duplicado para el mismo proveedor
    const facturaExistente = await Compra.findOne({
      where: {
        idProveedor: idProv,
        numeroFactura: numFactura
      }
    });
    if (facturaExistente) {
      const error = new Error(`El número de factura "${numFactura}" ya se encuentra registrado para este proveedor.`);
      error.statusCode = 400;
      throw error;
    }

    // Ítem #76: Fecha de factura obligatoria y estrictamente igual a la fecha actual de Colombia (ni un día antes ni un día después)
    if (!data.fechaFactura) {
      const error = new Error('La fecha de la factura es obligatoria');
      error.statusCode = 400;
      throw error;
    }
    const fechaFacturaISO = extractDateOnlyISO(data.fechaFactura);
    if (!fechaFacturaISO || !/^\d{4}-\d{2}-\d{2}$/.test(fechaFacturaISO)) {
      const error = new Error('La fecha de la factura no es válida');
      error.statusCode = 400;
      throw error;
    }
    const hoyColombia = getColombiaDateISO();
    if (fechaFacturaISO < hoyColombia) {
      const error = new Error(`La fecha de la factura no puede ser anterior a hoy (${hoyColombia}).`);
      error.statusCode = 400;
      throw error;
    }
    if (fechaFacturaISO > hoyColombia) {
      const error = new Error(`La fecha de la factura no puede ser posterior a hoy (${hoyColombia}).`);
      error.statusCode = 400;
      throw error;
    }

    // Validar detalles mínimos
    if (!data.detalles || !Array.isArray(data.detalles) || data.detalles.length === 0) {
      const error = new Error('La compra debe incluir al menos un insumo');
      error.statusCode = 400;
      throw error;
    }

    // Validar fechas de vencimiento de lotes (no pueden estar vencidos al registrar la compra)
    for (const det of data.detalles) {
      if (Array.isArray(det.lotes)) {
        for (const lote of det.lotes) {
          if (lote && lote.fechaVencimiento) {
            const vencISO = extractDateOnlyISO(lote.fechaVencimiento);
            if (!vencISO || !/^\d{4}-\d{2}-\d{2}$/.test(vencISO)) {
              const error = new Error('La fecha de vencimiento del lote no es válida.');
              error.statusCode = 400;
              throw error;
            }
            if (vencISO < hoyColombia) {
              const error = new Error(`La fecha de vencimiento del lote no puede ser anterior a hoy (${hoyColombia}).`);
              error.statusCode = 400;
              throw error;
            }
          }
        }
      }
    }

    // Calcular subtotales e IVAs individuales por insumo adquirido
    let subtotalGeneralCalculado = 0;
    let totalIvaCalculado = 0;

    const detallesProcesados = data.detalles.map((d) => {
      const cant = parseFloat(d.cantidad) || 0;
      const pUnit = parseFloat(d.precioUnitario) || 0;
      const sub = d.subtotal !== undefined ? parseFloat(d.subtotal) : (cant * pUnit);
      subtotalGeneralCalculado += sub;

      const itemIncluyeIva = d.incluyeIva !== undefined
        ? (d.incluyeIva ? 1 : 0)
        : (d.iva && parseFloat(d.iva) > 0 ? 1 : 0);
      const itemPctIva = itemIncluyeIva
        ? (d.porcentajeIva !== undefined && d.porcentajeIva !== null && d.porcentajeIva !== '' ? parseFloat(d.porcentajeIva) : 19.00)
        : 0.00;
      const itemIva = d.iva !== undefined
        ? parseFloat(d.iva)
        : (itemIncluyeIva ? Math.round(sub * (itemPctIva / 100)) : 0);
      totalIvaCalculado += itemIva;

      return {
        ...d,
        cant,
        pUnit,
        sub,
        itemIncluyeIva,
        itemPctIva,
        itemIva
      };
    });

    const finalSubtotal = subtotalGeneralCalculado > 0 ? subtotalGeneralCalculado : (parseFloat(data.subtotal) || 0);
    const finalIva = totalIvaCalculado > 0 ? totalIvaCalculado : (parseFloat(data.iva) || 0);
    const finalTotal = (finalSubtotal + finalIva) > 0 ? (finalSubtotal + finalIva) : (parseFloat(data.total) || 0);

    // Validar que los insumos existan, estén activos (no inactivos ni eliminados) y no excedan el Stock Máximo
    const cantidadesPorInsumo = new Map();
    for (const d of detallesProcesados) {
      const idIns = parseInt(d.idInsumo, 10);
      if (!idIns) continue;
      cantidadesPorInsumo.set(idIns, (cantidadesPorInsumo.get(idIns) || 0) + (parseFloat(d.cant) || 0));
    }

    for (const [idIns, cantCompra] of cantidadesPorInsumo.entries()) {
      const insumo = await Insumo.findByPk(idIns);
      if (!insumo) continue;
      if (Number(insumo.eliminado || 0) === 1) {
        const error = new Error(`El insumo "${insumo.nombre}" fue eliminado y no puede asociarse a nuevas compras.`);
        error.statusCode = 400;
        throw error;
      }
      const insEstado = insumo.estado;
      const insActivo =
        insEstado === undefined ||
        insEstado === null ||
        insEstado === 1 ||
        insEstado === '1' ||
        insEstado === true ||
        String(insEstado).trim().toLowerCase() === 'activo';
      if (!insActivo) {
        const error = new Error(
          `El insumo "${insumo.nombre}" está inactivo y no puede asociarse a nuevas compras. Actívalo primero en Gestión de Insumos.`
        );
        error.statusCode = 400;
        throw error;
      }
      if (esEstadoRecibida(estadoNormalizado)) {
        const controlarStock = hasStockControlEnabled(insumo);
        const stockActual = parseFloat(insumo.stock) || 0;
        const stockMax = controlarStock && insumo.stockMaximo !== undefined && insumo.stockMaximo !== null
          ? parseFloat(insumo.stockMaximo)
          : 0;
        if (controlarStock && stockMax > 0 && stockActual + cantCompra > stockMax) {
          const disponible = Math.max(0, Math.round((stockMax - stockActual) * 100) / 100);
          const error = new Error(
            `La compra de "${insumo.nombre}" excede su stock máximo (${stockMax} ${normalizeUnit(insumo.unidadMedida, 'und')}). Stock actual: ${stockActual}, espacio disponible: ${disponible}. Descarta stock o lotes antes de comprar más.`
          );
          error.statusCode = 400;
          throw error;
        }
      }
    }

    const compra = await Compra.create({
      idProveedor: idProv,
      numeroFactura: numFactura,
      fechaFactura: fechaFacturaISO,
      fechaCompra: hoyColombia,
      subtotal: finalSubtotal,
      iva: finalIva,
      total: finalTotal,
      incluyeIva: finalIva > 0 ? 1 : 0,
      estado: estadoNormalizado
    });

    if (detallesProcesados.length > 0) {
      const detallesParaGuardar = detallesProcesados.map((d, index) => {
        let lotesArr = Array.isArray(d.lotes) && d.lotes.length > 0
          ? d.lotes
          : (d.numeroLote ? [{ numeroLote: d.numeroLote, fechaVencimiento: d.fechaVencimiento, cantidad: d.cant }] : []);

        // Ítem #79: Generar número de lote automáticamente de forma sugerida si viene vacío
        if (lotesArr.length === 0) {
          const autoLote = `LOT-${compra.idCompra}-${d.idInsumo}-${Date.now().toString().slice(-4)}`;
          lotesArr = [{
            numeroLote: autoLote,
            fechaVencimiento: d.fechaVencimiento || null,
            cantidad: d.cant
          }];
        }

        const primerLote = lotesArr[0];
        const numLote = (d.numeroLote && String(d.numeroLote).trim())
          || (primerLote && primerLote.numeroLote && String(primerLote.numeroLote).trim())
          || `LOT-${compra.idCompra}-${d.idInsumo}`;
        const rawVenc = (d.fechaVencimiento && String(d.fechaVencimiento).trim())
          || (primerLote && primerLote.fechaVencimiento && String(primerLote.fechaVencimiento).trim())
          || null;
        const fVenc = (rawVenc && rawVenc !== '') ? rawVenc : null;

        return {
          idCompra: compra.idCompra,
          idInsumo: parseInt(d.idInsumo),
          cantidad: d.cant,
          precioUnitario: d.pUnit,
          subtotal: d.sub,
          iva: d.itemIva,
          porcentajeIva: d.itemPctIva,
          incluyeIva: d.itemIncluyeIva,
          lotes: JSON.stringify(lotesArr),
          numeroLote: numLote,
          fechaVencimiento: fVenc
        };
      });

      await DetalleCompraInsumo.bulkCreate(detallesParaGuardar);

      // Crear registros en LoteInsumo usando detallesParaGuardar (incluye lotes autogenerados)
      const lotesToCreate = [];
      for (const d of detallesParaGuardar) {
        let lotesArr = [];
        try {
          lotesArr = typeof d.lotes === 'string' ? JSON.parse(d.lotes) : (Array.isArray(d.lotes) ? d.lotes : []);
        } catch (_) {
          lotesArr = [];
        }
        if (lotesArr.length === 0 && d.numeroLote) {
          lotesArr = [{ numeroLote: d.numeroLote, fechaVencimiento: d.fechaVencimiento, cantidad: d.cantidad }];
        }

        for (const l of lotesArr) {
          if (l && l.numeroLote && String(l.numeroLote).trim()) {
            const cantLot = parseFloat(l.cantidad || d.cantidad) || 0;
            const lVenc = (l.fechaVencimiento && String(l.fechaVencimiento).trim()) || null;
            lotesToCreate.push({
              idInsumo: parseInt(d.idInsumo),
              idCompra: compra.idCompra,
              numeroLote: String(l.numeroLote).trim(),
              cantidad: cantLot,
              cantidadDisponible: cantLot,
              fechaVencimiento: (lVenc && lVenc !== '') ? lVenc : null,
              estado: 'ACTIVO'
            });
          }
        }
      }

      if (lotesToCreate.length > 0) {
        try {
          await LoteInsumo.bulkCreate(lotesToCreate);
          console.log(`[COMPRA CREATE] #${compra.idCompra}: ${lotesToCreate.length} registro(s) de lote guardados.`);
        } catch (loteErr) {
          console.warn('[COMPRA CREATE] Advertencia al guardar lotes:', loteErr.message);
        }
      }
    }

    // Reabastecimiento de stock si la compra está confirmada como RECIBIDA
    if (esEstadoRecibida(estadoNormalizado)) {
      console.log(`[COMPRA CREATE] #${compra.idCompra}: Reabasteciendo stock inmediatamente (insumos / reventa).`);
      await this._ajustarStockPorCompra(compra, +1, { usuarioId: data.usuarioId });
    }

    invalidateNamespaces(['compras', 'insumos', 'productos', 'dashboard', 'adiciones', 'insumos-preparados']);
    return this.getById(compra.idCompra);
  }

  /**
   * Ajusta el stock de los insumos asociados a una compra.
   * signo = +1 para sumar (compra recibida), -1 para restar (reversa/anulación).
   *
   * CORRECCIÓN: Lee el stock actual desde la BD y calcula el nuevo valor antes de guardarlo.
   * Esto evita el bug de duplicación que ocurría con sequelize.literal(CAST...) cuando
   * el valor era NULL o cuando había problemas de tipo en la BD.
   */
  static async _ajustarStockPorCompra(compra, signo, opts = {}) {
    if (!compra || !compra.idCompra) return;

    const estadoNormalizado = normalizarEstado(compra.estado);
    if (signo > 0 && !esEstadoRecibida(estadoNormalizado)) {
      console.warn(`[COMPRA STOCK] BLOQUEADO ajuste +(sumar) para compra #${compra.idCompra}: estado=${estadoNormalizado} se requiere RECIBIDA.`);
      return;
    }

    const idCompra = Number(compra.idCompra);
    const compraCompleta = await Compra.findByPk(idCompra, {
      include: [
        { model: Proveedor, as: 'proveedor', attributes: ['idProveedor', 'nombre'] },
        { model: DetalleCompraInsumo, as: 'detalles' }
      ]
    });
    if (!compraCompleta) return;

    const detalles = compraCompleta.detalles || [];
    if (!detalles.length) return;

    const proveedor = compraCompleta.proveedor;
    const proveedorNombre = proveedor ? proveedor.nombre : (compraCompleta.idProveedor ? `Proveedor #${compraCompleta.idProveedor}` : 'Sin proveedor');
    const numeroFactura = `COMP-${String(idCompra).padStart(4, '0')}`;

    // Agrupar cantidades por insumo para manejar correctamente detalles duplicados
    const mapaAgrupado = new Map();
    for (const d of detalles) {
      const idIns = Number(d.idInsumo);
      if (!mapaAgrupado.has(idIns)) {
        mapaAgrupado.set(idIns, {
          idInsumo: idIns,
          cantidadTotal: 0,
          precioUnitario: parseFloat(d.precioUnitario) || 0,
          subtotalTotal: 0
        });
      }
      const e = mapaAgrupado.get(idIns);
      const cantNum = parseFloat(d.cantidad) || 0;
      e.cantidadTotal += cantNum;
      e.precioUnitario = parseFloat(d.precioUnitario) || e.precioUnitario;
      e.subtotalTotal += parseFloat(d.subtotal || (cantNum * e.precioUnitario)) || 0;
    }

    const operacion = signo > 0 ? "SUMAR" : "RESTAR";
    const tipoMovimiento = signo > 0 ? 'Entrada' : 'Salida';
    const motivoAjuste = opts.motivo || (signo > 0
      ? `Compra ${numeroFactura} marcada como Recibida — Proveedor: ${proveedorNombre}`
      : `Reversa por anulación/cambio de estado de compra ${numeroFactura} — Proveedor: ${proveedorNombre}`);

    for (const [idIns, entry] of mapaAgrupado.entries()) {
      try {
        const cantidadAjuste = entry.cantidadTotal; // siempre positivo

        const insumo = await Insumo.findByPk(idIns);
        if (!insumo) {
          console.warn(`[COMPRA STOCK] Insumo #${idIns} no encontrado, saltando...`);
          continue;
        }

        const stockActual = parseFloat(insumo.stock) || 0;
        const nuevoStock = signo > 0
          ? stockActual + cantidadAjuste
          : Math.max(0, stockActual - cantidadAjuste);

        console.log(`[COMPRA STOCK] ${operacion} insumo #${idIns} compra #${idCompra}: stock=${stockActual} ${signo > 0 ? "+" : "-"}${cantidadAjuste} = ${nuevoStock}`);

        await Insumo.update(
          {
            stock: nuevoStock,
            ...(signo > 0 && nuevoStock > 0 ? { estado: 1 } : {}),
            ...(signo > 0 && entry.precioUnitario > 0 ? { precioUnitario: entry.precioUnitario } : {})
          },
          { where: { idInsumo: idIns } }
        );

        try {
          await TrazabilidadService.create({
            tipo: signo > 0 ? 'compra' : 'Cancelación de Compra',
            entidadNombre: insumo.nombre,
            detalle: `${signo > 0 ? "Reabastecimiento" : "Reversa"} por compra ${numeroFactura} — Proveedor: ${proveedorNombre} | Precio unitario: $${parseFloat(entry.precioUnitario).toLocaleString('es-CO')} | Subtotal: $${parseFloat(entry.subtotalTotal).toLocaleString('es-CO')} | Estado: ${estadoNormalizado}${opts.motivo ? ` | Motivo: ${opts.motivo}` : ''}`,
            idInsumo: idIns,
            tipoMovimiento: tipoMovimiento,
            cantidad: cantidadAjuste,
            motivo: motivoAjuste,
            usuarioId: opts.usuarioId || null,
            skipStockUpdate: true
          });
        } catch (tzErr) {
          console.warn(`[COMPRA STOCK] Error registrando trazabilidad para insumo #${idIns}:`, tzErr.message);
        }
      } catch (err) {
        console.warn(`Advertencia al ajustar stock insumo #${idIns}:`, err.message);
      }
    }
  }

  static async updateEstado(id, estado, opts = {}) {
    const t = await sequelize.transaction();
    let estadoAnterior;
    let estadoNuevo;
    try {
      const c = await Compra.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
      if (!c) {
        await t.rollback();
        const error = new Error('Compra no encontrada');
        error.statusCode = 404;
        throw error;
      }

      estadoAnterior = normalizarEstado(c.estado);
      estadoNuevo = normalizarEstado(estado);
      console.log(`[COMPRA UPDATE_ESTADO] #${id}: ${estadoAnterior} → ${estadoNuevo}`);

      if (estadoAnterior === estadoNuevo) {
        console.log(`[COMPRA UPDATE_ESTADO] #${id}: estado no cambió (${estadoNuevo}) - sin acción`);
        await t.commit();
        return this.getById(id);
      }

      c.estado = estadoNuevo;
      await c.save({ transaction: t });
      await t.commit();
    } catch (err) {
      try { if (!t.finished) await t.rollback(); } catch (_) { }
      console.error(`[COMPRA UPDATE_ESTADO] #${id}: ERROR en transacción:`, err.message);
      throw err;
    }

    // Ajustar stock FUERA de la transacción (ya cerrada con commit)
    try {
      if (esEstadoRecibida(estadoAnterior) && esEstadoCancelada(estadoNuevo)) {
        console.log(`[COMPRA UPDATE_ESTADO] #${id}: transición RECIBIDA→CANCELADA (resta stock)`);
        await this._ajustarStockPorCompra({ idCompra: id, estado: estadoAnterior }, -1, opts);
      } else if (esEstadoPendiente(estadoAnterior) && esEstadoRecibida(estadoNuevo)) {
        console.log(`[COMPRA UPDATE_ESTADO] #${id}: transición PENDIENTE→RECIBIDA (suma stock)`);
        await this._ajustarStockPorCompra({ idCompra: id, estado: estadoNuevo }, +1, opts);
      } else if (esEstadoCancelada(estadoAnterior) && esEstadoRecibida(estadoNuevo)) {
        console.log(`[COMPRA UPDATE_ESTADO] #${id}: transición CANCELADA→RECIBIDA (suma stock)`);
        await this._ajustarStockPorCompra({ idCompra: id, estado: estadoNuevo }, +1, opts);
      } else if (esEstadoRecibida(estadoAnterior) && esEstadoPendiente(estadoNuevo)) {
        console.log(`[COMPRA UPDATE_ESTADO] #${id}: transición RECIBIDA→PENDIENTE (resta stock)`);
        await this._ajustarStockPorCompra({ idCompra: id, estado: estadoAnterior }, -1, opts);
      } else {
        console.log(`[COMPRA UPDATE_ESTADO] #${id}: transición ${estadoAnterior}→${estadoNuevo} sin impacto en stock`);
      }
    } catch (stockErr) {
      console.error(`[COMPRA UPDATE_ESTADO] #${id}: ERROR al ajustar stock (estado ya guardado):`, stockErr.message);
    }

    invalidateNamespaces(['compras', 'dashboard']);
    return this.getById(id);
  }

  static async _validarReemplazosAntesDeAplicar(parsedDetalles, opts = {}) {
    const { transaction } = opts || {};
    const salidasPorInsumo = new Map();
    const entradasReemplazo = new Map();

    for (const item of parsedDetalles) {
      const idInsumo = Number(item.idInsumo);
      const cantDev = parseFloat(item.cantidadCancelada || item.cantidad || 0);
      if (!idInsumo || cantDev <= 0) continue;
      salidasPorInsumo.set(idInsumo, roundQty((salidasPorInsumo.get(idInsumo) || 0) + cantDev));

      const esCambio =
        item.tipoCompensacion === 'CAMBIO_PRODUCTO' ||
        item.tipoAccion === 'CAMBIO' ||
        item.tipoOperacion === 'CAMBIO_PRODUCTO';
      if (!esCambio) continue;

      const idReemplazo = Number(item.insumoReemplazoId || item.idInsumoReemplazo || item.insumoReemplazo?.idInsumo || item.insumoReemplazo || 0);
      const cantReemplazo = parseFloat(item.cantidadReemplazo || item.insumoReemplazo?.cantidad || 0);
      if (!idReemplazo) {
        const error = new Error(`Debes seleccionar el insumo de reemplazo para "${item.nombre || `Insumo #${idInsumo}`}".`);
        error.statusCode = 400;
        throw error;
      }
      if (!cantReemplazo || cantReemplazo <= 0) {
        const error = new Error(`La cantidad de reemplazo debe ser mayor a 0 para "${item.nombre || `Insumo #${idInsumo}`}".`);
        error.statusCode = 400;
        throw error;
      }

      entradasReemplazo.set(idReemplazo, roundQty((entradasReemplazo.get(idReemplazo) || 0) + cantReemplazo));
    }

    for (const [idReemplazo, cantReemplazoTotal] of entradasReemplazo.entries()) {
      const findOpts = transaction ? { transaction } : undefined;
      const insReemplazo = await Insumo.findByPk(idReemplazo, findOpts);
      if (!insReemplazo || Number(insReemplazo.eliminado || 0) === 1) {
        const error = new Error('El insumo de reemplazo seleccionado no existe o fue eliminado.');
        error.statusCode = 400;
        throw error;
      }
      if (!isInsumoActivoRecord(insReemplazo)) {
        const error = new Error(
          `El insumo de reemplazo "${insReemplazo.nombre}" está inactivo y no puede ingresar al inventario. Actívalo primero o selecciona otro insumo.`
        );
        error.statusCode = 400;
        throw error;
      }
      const controlarStock = hasStockControlEnabled(insReemplazo);
      const stockActualReemp = parseFloat(insReemplazo.stock) || 0;
      const salidaMismoInsumo = salidasPorInsumo.get(idReemplazo) || 0;
      const stockBaseReemp = Math.max(0, roundQty(stockActualReemp - salidaMismoInsumo));
      const stockMaxReemp = controlarStock && insReemplazo.stockMaximo !== undefined && insReemplazo.stockMaximo !== null
        ? parseFloat(insReemplazo.stockMaximo)
        : 0;
      const unidad = normalizeUnit(insReemplazo.unidadMedida, 'und');

      if (controlarStock && stockMaxReemp > 0 && stockBaseReemp + cantReemplazoTotal > stockMaxReemp + 0.0001) {
        const disponible = Math.max(0, roundQty(stockMaxReemp - stockBaseReemp));
        const msg = disponible <= 0
          ? `El insumo "${insReemplazo.nombre}" no tiene stock disponible (stock lleno: ${stockActualReemp} / ${stockMaxReemp} ${unidad}). Edita el stock máximo de ese insumo o cambia de insumo.`
          : `El insumo "${insReemplazo.nombre}" excede su stock máximo (${stockMaxReemp} ${unidad}). Stock actual: ${stockActualReemp}, espacio disponible: ${disponible} ${unidad}. Edita el stock máximo o cambia de insumo.`;
        const error = new Error(msg);
        error.statusCode = 400;
        throw error;
      }
    }
  }

  static async _emitirTrazabilidadMovimientos(trazabilidadQueue = []) {
    for (const payload of trazabilidadQueue) {
      await TrazabilidadService.create(payload).catch(e =>
        console.warn('[COMPRA CANCELAR] Trazabilidad error:', e.message)
      );
    }
  }

  static async _aplicarMovimientosCancelacion({ compra, parsedDetalles, usuarioId, numeroFactura, proveedorNombre, transaction = null, deferTrazabilidad = false }) {
    const idCompra = Number(compra.idCompra || compra.id);
    const movimientos = { salidas: [], entradas: [] };
    const trazabilidadQueue = [];
    const txOpts = transaction ? { transaction } : {};
    const lockOpts = transaction && transaction.LOCK?.UPDATE ? { transaction, lock: transaction.LOCK.UPDATE } : txOpts;

    // FASE 1: Aplicar primero todas las SALIDAS de inventario y descuentos de lotes
    for (const item of parsedDetalles) {
      const idInsumo = Number(item.idInsumo);
      const cantDev = parseFloat(item.cantidadCancelada || item.cantidad || 0);
      if (!idInsumo || cantDev <= 0) continue;

      const insumo = await Insumo.findByPk(idInsumo, lockOpts);
      if (!insumo) continue;

      const stockActual = parseFloat(insumo.stock) || 0;
      const nuevoStock = roundQty(Math.max(0, stockActual - cantDev));
      await Insumo.update({ stock: nuevoStock }, { where: { idInsumo }, ...txOpts });

      movimientos.salidas.push({
        idInsumo,
        nombre: insumo.nombre,
        cantidad: cantDev,
        unidadMedida: insumo.unidadMedida || '',
        stockAnterior: stockActual,
        stockNuevo: nuevoStock
      });

      const lotesInsumo = await LoteInsumo.findAll({
        where: { idCompra, idInsumo },
        order: [['idLote', 'ASC']],
        ...txOpts
      });
      let restantePorDescontar = cantDev;
      for (const lote of lotesInsumo) {
        if (restantePorDescontar <= 0.0001) break;
        const disp = parseFloat(lote.cantidadDisponible) || 0;
        if (disp <= 0) continue;
        const aDescontar = Math.min(disp, restantePorDescontar);
        const nuevoDisp = roundQty(Math.max(0, disp - aDescontar));
        await LoteInsumo.update(
          { cantidadDisponible: nuevoDisp, estado: nuevoDisp <= 0 ? 'AGOTADO' : lote.estado },
          { where: { idLote: lote.idLote }, ...txOpts }
        );
        restantePorDescontar = roundQty(Math.max(0, restantePorDescontar - aDescontar));
      }

      trazabilidadQueue.push({
        tipo: 'Devolución de Compra',
        entidadNombre: insumo.nombre,
        detalle: `Devolución de insumo en compra ${numeroFactura} — Proveedor: ${proveedorNombre} | Cantidad devuelta: ${cantDev} ${insumo.unidadMedida || ''} | Motivo: ${item.motivo} | Compensación: ${item.tipoCompensacion}`,
        idInsumo,
        tipoMovimiento: 'Salida',
        cantidad: cantDev,
        motivo: `Devolución compra ${numeroFactura}: ${item.motivo}`,
        usuarioId: usuarioId || null,
        skipStockUpdate: true
      });
    }

    // FASE 2: Aplicar después todas las ENTRADAS por cambio de producto (ya con las salidas aplicadas)
    let repIndex = 0;
    for (const item of parsedDetalles) {
      const idInsumo = Number(item.idInsumo);
      const cantDev = parseFloat(item.cantidadCancelada || item.cantidad || 0);
      if (!idInsumo || cantDev <= 0) continue;

      const esCambio =
        item.tipoCompensacion === 'CAMBIO_PRODUCTO' ||
        item.tipoAccion === 'CAMBIO' ||
        item.tipoOperacion === 'CAMBIO_PRODUCTO';
      const idReemplazo = Number(item.insumoReemplazoId || item.idInsumoReemplazo || item.insumoReemplazo?.idInsumo || item.insumoReemplazo || 0);

      if (!esCambio || !idReemplazo) continue;

      repIndex += 1;
      const cantReemplazo = parseFloat(item.cantidadReemplazo || item.insumoReemplazo?.cantidad || cantDev) || 0;
      if (cantReemplazo <= 0) continue;

      const numLoteReemplazo =
        (item.numeroLoteReemplazo && String(item.numeroLoteReemplazo).trim()) ||
        (item.insumoReemplazo?.numeroLote && String(item.insumoReemplazo.numeroLote).trim()) ||
        `LOT-REP-${idCompra}-${Date.now().toString().slice(-4)}-${repIndex}`;
      const fVencReemplazo = item.fechaVencimientoReemplazo || item.insumoReemplazo?.fechaVencimiento || null;

      const insReemplazo = await Insumo.findByPk(idReemplazo, lockOpts);
      if (!insReemplazo) continue;

      const stockActualReemp = parseFloat(insReemplazo.stock) || 0;
      const nuevoStockReemp = roundQty(stockActualReemp + cantReemplazo);
      await Insumo.update(
        { stock: nuevoStockReemp, ...(nuevoStockReemp > 0 ? { estado: 1 } : {}) },
        { where: { idInsumo: idReemplazo }, ...txOpts }
      );

      await LoteInsumo.create({
        idInsumo: idReemplazo,
        idCompra,
        numeroLote: numLoteReemplazo,
        cantidad: cantReemplazo,
        cantidadDisponible: cantReemplazo,
        fechaVencimiento: fVencReemplazo,
        estado: 'ACTIVO'
      }, txOpts);

      movimientos.entradas.push({
        idInsumo: idReemplazo,
        nombre: insReemplazo.nombre,
        cantidad: cantReemplazo,
        unidadMedida: insReemplazo.unidadMedida || item.unidadReemplazo || '',
        stockAnterior: stockActualReemp,
        stockNuevo: nuevoStockReemp,
        numeroLote: numLoteReemplazo
      });

      trazabilidadQueue.push({
        tipo: 'Reemplazo por Devolución',
        entidadNombre: insReemplazo.nombre,
        detalle: `Entrada por cambio de producto en compra ${numeroFactura} — Proveedor: ${proveedorNombre} | Cantidad: ${cantReemplazo} ${insReemplazo.unidadMedida || ''} | Lote: ${numLoteReemplazo}`,
        idInsumo: idReemplazo,
        tipoMovimiento: 'Entrada',
        cantidad: cantReemplazo,
        motivo: `Reposición por devolución en compra ${numeroFactura}`,
        usuarioId: usuarioId || null,
        skipStockUpdate: true
      });
    }

    if (deferTrazabilidad) {
      return { movimientos, trazabilidadQueue };
    }
    await this._emitirTrazabilidadMovimientos(trazabilidadQueue);
    return movimientos;
  }

  static async cancelar(id, opts = {}) {
    const { motivo, detallesCancelacion, cantidadesAjuste, usuarioId, fechaCancelacion, tipoCompensacion } = opts;
    const t = await sequelize.transaction();
    let movimientos = { salidas: [], entradas: [] };
    let trazabilidadQueue = [];

    try {
      const c = await Compra.findByPk(id, {
        include: [
          { model: Proveedor, as: 'proveedor', attributes: ['idProveedor', 'nombre'] },
          { model: DetalleCompraInsumo, as: 'detalles', include: [{ model: Insumo, as: 'insumo' }] },
          { model: LoteInsumo, as: 'lotes' }
        ],
        transaction: t
      });
      if (!c) {
        const error = new Error('Compra no encontrada');
        error.statusCode = 404;
        throw error;
      }

      // Bloqueo de fila directo sobre compra (evita FOR UPDATE en outer joins en MySQL/TiDB)
      if (t.LOCK?.UPDATE) {
        await Compra.findByPk(id, {
          attributes: ['idCompra', 'estado'],
          transaction: t,
          lock: t.LOCK.UPDATE
        });
      }

      const estadoActualUpper = String(c.estado || '').toUpperCase();
      if (estadoActualUpper === 'CANCELADA' || estadoActualUpper === 'ANULADA') {
        const error = new Error('Esta compra ya fue cancelada o anulada anteriormente.');
        error.statusCode = 400;
        throw error;
      }
      if (estadoActualUpper === 'DEVUELTA_PARCIAL') {
        const error = new Error('Esta compra ya tiene una devolución aplicada.');
        error.statusCode = 400;
        throw error;
      }
      if (estadoActualUpper === 'EN_ESPERA') {
        const error = new Error('Esta compra ya está en espera de confirmación de recepción.');
        error.statusCode = 400;
        throw error;
      }

      // Validar que la fecha de cancelación/devolución corresponda estrictamente a hoy en Colombia
      const hoyColombia = getColombiaDateISO();
      const rawDetObj = parseDetallesCancelacionObj(detallesCancelacion);

      const fechaCheck = rawDetObj?.fecha || (fechaCancelacion ? extractDateOnlyISO(fechaCancelacion) : null);
      if (fechaCheck && fechaCheck !== hoyColombia) {
        const error = new Error(`La fecha del movimiento debe corresponder estrictamente al día de hoy (${hoyColombia}). No se permiten fechas pasadas ni futuras.`);
        error.statusCode = 400;
        throw error;
      }

      let parsedDetalles = [];
      if (detallesCancelacion) {
        try {
          const rawParsed = typeof detallesCancelacion === 'string'
            ? JSON.parse(detallesCancelacion)
            : detallesCancelacion;
          if (Array.isArray(rawParsed)) {
            parsedDetalles = rawParsed;
          } else if (rawParsed && typeof rawParsed === 'object' && Array.isArray(rawParsed.items)) {
            parsedDetalles = rawParsed.items;
          } else {
            parsedDetalles = [];
          }
        } catch (_) {
          parsedDetalles = [];
        }
      } else if (Array.isArray(cantidadesAjuste) && cantidadesAjuste.length > 0) {
        parsedDetalles = cantidadesAjuste;
      } else {
        parsedDetalles = (c.detalles || []).map(d => ({
          idInsumo: d.idInsumo,
          nombre: d.insumo ? d.insumo.nombre : `Insumo #${d.idInsumo}`,
          unidadMedida: d.insumo ? d.insumo.unidadMedida : '',
          cantidadCancelada: parseFloat(d.cantidad) || 0,
          subtotal: parseFloat(d.subtotal) || 0,
          ivaCancelado: parseFloat(d.iva || 0),
          subtotalConIva: (parseFloat(d.subtotal) || 0) + (parseFloat(d.iva || 0)),
          motivo: motivo || 'Devolución completa de compra',
          tipoCompensacion: tipoCompensacion || 'DEVOLUCION_DINERO'
        }));
      }

      const tipoOperacionRoot = rawDetObj?.tipoOperacion || tipoCompensacion || 'PRODUCTO_VENCIDO';
      let ivaRevertidoTotal = 0;
      let baseRevertidaTotal = 0;
      let totalCompraDetallesConIva = 0;

      for (const d of (c.detalles || [])) {
        const subOrig = parseFloat(d.subtotal) || (parseFloat(d.cantidad || 0) * parseFloat(d.precioUnitario || 0));
        const ivaOrig = parseFloat(d.iva || 0) ||
          (d.incluyeIva ? roundQty(subOrig * ((parseFloat(d.porcentajeIva) || 0) / 100)) : 0);
        totalCompraDetallesConIva += subOrig + ivaOrig;
      }

      // Normalizar ítems, validar cantidades contra la compra original y calcular IVA proporcional
      parsedDetalles = (Array.isArray(parsedDetalles) ? parsedDetalles : []).map(item => {
        const idIns = Number(item.idInsumo);
        const cantDev = parseFloat(item.cantidadCancelada ?? item.cantidad ?? 0);
        if (cantDev < 0) {
          const error = new Error('La cantidad a devolver no puede ser negativa.');
          error.statusCode = 400;
          throw error;
        }
        const detOrig = (c.detalles || []).find(d => Number(d.idInsumo) === idIns);
        const cantOrig = parseFloat(detOrig?.cantidad) || 0;
        if (detOrig && cantDev > cantOrig + 0.001) {
          const nombreIns = detOrig.insumo?.nombre || item.nombre || `Insumo #${idIns}`;
          const error = new Error(`La cantidad a devolver de "${nombreIns}" (${cantDev}) supera la cantidad comprada (${cantOrig}).`);
          error.statusCode = 400;
          throw error;
        }
        const precioUnit = parseFloat(detOrig?.precioUnitario ?? item.precioUnitario) || 0;
        const subtotalBase = roundQty(cantDev * precioUnit);
        const ivaOrigItem = parseFloat(detOrig?.iva || 0) ||
          (detOrig?.incluyeIva ? roundQty(parseFloat(detOrig.subtotal || 0) * ((parseFloat(detOrig.porcentajeIva) || 0) / 100)) : 0);
        const ivaItemCanc = cantOrig > 0
          ? roundQty(ivaOrigItem * (cantDev / cantOrig))
          : (parseFloat(item.ivaCancelado || 0) || 0);
        const subtotalConIva = roundQty(subtotalBase + ivaItemCanc);

        if (cantDev > 0) {
          baseRevertidaTotal += subtotalBase;
          ivaRevertidoTotal += ivaItemCanc;
        }

        const itemMotivo = String(item.motivo || item.motivoIndividual || motivo || 'Devolución de insumo').trim();
        const esCambioItem =
          item.tipoAccion === 'CAMBIO' ||
          item.tipoCompensacion === 'CAMBIO_PRODUCTO' ||
          (tipoOperacionRoot === 'CAMBIO_PRODUCTO' && item.tipoAccion !== 'REEMBOLSO' && item.tipoAccion !== 'BAJA' && item.tipoAccion !== 'DEVOLUCION_SIMPLE');
        const resolvedComp = esCambioItem
          ? 'CAMBIO_PRODUCTO'
          : (item.tipoCompensacion || tipoCompensacion || 'DEVOLUCION_DINERO');

        return {
          ...item,
          cantidadCancelada: cantDev,
          motivo: itemMotivo,
          motivoIndividual: item.motivoIndividual || itemMotivo,
          tipoAccion: esCambioItem ? 'CAMBIO' : (item.tipoAccion || 'REEMBOLSO'),
          tipoCompensacion: resolvedComp,
          tipoOperacion: tipoOperacionRoot,
          subtotal: subtotalBase,
          ivaCancelado: ivaItemCanc,
          porcentajeIva: parseFloat(detOrig?.porcentajeIva || item.porcentajeIva || 0),
          subtotalConIva
        };
      });

      const itemsConMovimiento = parsedDetalles.filter(it => (parseFloat(it.cantidadCancelada || 0) || 0) > 0);
      if ((c.detalles || []).length > 0 && itemsConMovimiento.length === 0) {
        const error = new Error('Debes indicar al menos un insumo con cantidad mayor a 0 para devolver o cambiar.');
        error.statusCode = 400;
        throw error;
      }

      const totalRevertidoConIva = roundQty(baseRevertidaTotal + ivaRevertidoTotal);
      const maxMontoCompra = roundQty(parseFloat(c.total) || totalCompraDetallesConIva || totalRevertidoConIva);

      // Validar insumos de reemplazo antes de mutar inventario
      await this._validarReemplazosAntesDeAplicar(parsedDetalles, { transaction: t });

      const idCompra = Number(id);
      const proveedorNombre = c.proveedor ? c.proveedor.nombre : 'Proveedor Genérico';
      const numeroFactura = c.numeroFactura || `COMP-${String(idCompra).padStart(4, '0')}`;

      // Determinar si es devolución total o parcial (Ítem #91)
      let esTotal = true;
      for (const d of (c.detalles || [])) {
        const cantOriginal = parseFloat(d.cantidad) || 0;
        const cantDevuelta = parsedDetalles
          .filter(p => Number(p.idInsumo) === Number(d.idInsumo))
          .reduce((sum, p) => sum + (parseFloat(p.cantidadCancelada || p.cantidad || 0)), 0);
        if (cantDevuelta < cantOriginal - 0.001) {
          esTotal = false;
          break;
        }
      }

      const estadoMercanciaNorm = String(rawDetObj?.estadoMercancia || 'RECIBIDO').trim().toUpperCase();
      const productosRecibidosAhora = estadoMercanciaNorm === 'RECIBIDO' || estadoMercanciaNorm === 'ENTREGADO';
      const estadoDineroNorm = normalizeEstadoDinero(rawDetObj?.estadoDinero);

      const montoReembolsadoFinal = estadoDineroNorm === 'NO_APLICA'
        ? 0
        : (rawDetObj?.montoReembolsado !== undefined && rawDetObj?.montoReembolsado !== ''
          ? roundQty(parseFloat(rawDetObj.montoReembolsado) || 0)
          : totalRevertidoConIva);

      if (estadoDineroNorm !== 'NO_APLICA' && montoReembolsadoFinal < 0) {
        const error = new Error('El monto de reembolso no puede ser negativo.');
        error.statusCode = 400;
        throw error;
      }
      if (estadoDineroNorm !== 'NO_APLICA' && maxMontoCompra > 0 && montoReembolsadoFinal > maxMontoCompra + 0.01) {
        const error = new Error(
          `El monto de reembolso ($${montoReembolsadoFinal.toLocaleString('es-CO')}) no puede superar el total de la compra ($${maxMontoCompra.toLocaleString('es-CO')}).`
        );
        error.statusCode = 400;
        throw error;
      }

      if (productosRecibidosAhora) {
        const stockRes = await this._aplicarMovimientosCancelacion({
          compra: c,
          parsedDetalles,
          usuarioId,
          numeroFactura,
          proveedorNombre,
          transaction: t,
          deferTrazabilidad: true
        });
        movimientos = stockRes.movimientos;
        trazabilidadQueue = stockRes.trazabilidadQueue;
      }

      const nuevoEstado = productosRecibidosAhora
        ? (esTotal ? ESTADO_CANCELADA : ESTADO_DEVUELTA_PARCIAL)
        : ESTADO_EN_ESPERA;

      c.motivoCancelacion = motivo || 'Devolución de insumos';
      if (rawDetObj) {
        c.detallesCancelacion = JSON.stringify({
          ...rawDetObj,
          fecha: hoyColombia,
          estadoMercancia: productosRecibidosAhora ? 'RECIBIDO' : 'EN_PROCESO',
          estadoDinero: estadoDineroNorm,
          inventarioAplicado: productosRecibidosAhora,
          cicloDineroCerrado: estadoDineroNorm === 'REEMBOLSADO' || estadoDineroNorm === 'NO_APLICA' || estadoDineroNorm === 'SALDO_A_FAVOR',
          subtotalRevertido: roundQty(baseRevertidaTotal),
          ivaRevertido: roundQty(ivaRevertidoTotal),
          totalRevertidoConIva,
          montoReembolsado: montoReembolsadoFinal,
          esTotal,
          movimientosStock: movimientos,
          items: parsedDetalles
        });
      } else {
        c.detallesCancelacion = JSON.stringify(parsedDetalles);
      }
      if (usuarioId) c.usuarioCancelacionId = usuarioId;
      c.fechaCancelacion = fechaCancelacion ? new Date(fechaCancelacion) : new Date();
      c.estado = nuevoEstado;
      await c.save({ transaction: t });

      await t.commit();
    } catch (err) {
      try { if (!t.finished) await t.rollback(); } catch (_) {}
      throw err;
    }

    if (trazabilidadQueue.length > 0) {
      await this._emitirTrazabilidadMovimientos(trazabilidadQueue);
    }

    invalidateNamespaces(['compras', 'insumos', 'productos', 'dashboard', 'adiciones', 'insumos-preparados']);
    const updated = await this.getById(id);
    return {
      ...updated,
      stockMovimientos: movimientos
    };
  }

  static async confirmarRecepcionDevolucion(id, opts = {}) {
    const { usuarioId, observaciones } = opts;
    const t = await sequelize.transaction();
    let movimientos = { salidas: [], entradas: [] };
    let trazabilidadQueue = [];

    try {
      const c = await Compra.findByPk(id, {
        include: [
          { model: Proveedor, as: 'proveedor', attributes: ['idProveedor', 'nombre'] },
          { model: DetalleCompraInsumo, as: 'detalles', include: [{ model: Insumo, as: 'insumo' }] },
          { model: LoteInsumo, as: 'lotes' }
        ],
        transaction: t
      });
      if (!c) {
        const error = new Error('Compra no encontrada');
        error.statusCode = 404;
        throw error;
      }

      if (t.LOCK?.UPDATE) {
        await Compra.findByPk(id, {
          attributes: ['idCompra', 'estado'],
          transaction: t,
          lock: t.LOCK.UPDATE
        });
      }

      const detObj = parseDetallesCancelacionObj(c.detallesCancelacion);
      const estadoUpper = String(c.estado || '').toUpperCase();
      if (estadoUpper !== 'EN_ESPERA' && detObj?.inventarioAplicado !== false) {
        const error = new Error('La recepción de productos de esta devolución ya fue confirmada anteriormente.');
        error.statusCode = 400;
        throw error;
      }

      const parsedDetalles = Array.isArray(detObj?.items) ? detObj.items : [];
      await this._validarReemplazosAntesDeAplicar(parsedDetalles, { transaction: t });

      const idCompra = Number(id);
      const proveedorNombre = c.proveedor ? c.proveedor.nombre : 'Proveedor Genérico';
      const numeroFactura = c.numeroFactura || `COMP-${String(idCompra).padStart(4, '0')}`;

      const stockRes = await this._aplicarMovimientosCancelacion({
        compra: c,
        parsedDetalles,
        usuarioId,
        numeroFactura,
        proveedorNombre,
        transaction: t,
        deferTrazabilidad: true
      });
      movimientos = stockRes.movimientos;
      trazabilidadQueue = stockRes.trazabilidadQueue;

      let esTotal = detObj?.esTotal;
      if (esTotal === undefined) {
        esTotal = true;
        for (const d of (c.detalles || [])) {
          const cantOriginal = parseFloat(d.cantidad) || 0;
          const cantDevuelta = parsedDetalles
            .filter(p => Number(p.idInsumo) === Number(d.idInsumo))
            .reduce((sum, p) => sum + (parseFloat(p.cantidadCancelada || p.cantidad || 0)), 0);
          if (cantDevuelta < cantOriginal - 0.001) {
            esTotal = false;
            break;
          }
        }
      }

      c.estado = esTotal ? ESTADO_CANCELADA : ESTADO_DEVUELTA_PARCIAL;
      c.detallesCancelacion = JSON.stringify({
        ...(detObj || {}),
        estadoMercancia: 'RECIBIDO',
        inventarioAplicado: true,
        fechaConfirmacionRecepcion: new Date().toISOString(),
        movimientosStock: movimientos,
        ...(observaciones ? { observaciones: `${detObj?.observaciones ? `${detObj.observaciones} · ` : ''}${String(observaciones).trim()}` } : {}),
        actualizadoEn: new Date().toISOString()
      });
      await c.save({ transaction: t });

      await t.commit();
    } catch (err) {
      try { if (!t.finished) await t.rollback(); } catch (_) {}
      throw err;
    }

    if (trazabilidadQueue.length > 0) {
      await this._emitirTrazabilidadMovimientos(trazabilidadQueue);
    }

    invalidateNamespaces(['compras', 'insumos', 'productos', 'dashboard', 'adiciones', 'insumos-preparados']);
    const updated = await this.getById(id);
    return {
      ...updated,
      stockMovimientos: movimientos
    };
  }

  static async confirmarReembolsoDevolucion(id, opts = {}) {
    const { metodoReembolso, referencia } = opts;
    const t = await sequelize.transaction();

    try {
      const findOpts = t.LOCK?.UPDATE ? { transaction: t, lock: t.LOCK.UPDATE } : { transaction: t };
      const c = await Compra.findByPk(id, findOpts);
      if (!c) {
        const error = new Error('Compra no encontrada');
        error.statusCode = 404;
        throw error;
      }

      const detObj = parseDetallesCancelacionObj(c.detallesCancelacion);
      if (!detObj) {
        const error = new Error('Esta compra no tiene una devolución o cancelación pendiente de reembolso.');
        error.statusCode = 400;
        throw error;
      }

      const estDineroActual = String(detObj.estadoDinero || '').trim().toUpperCase();
      if (estDineroActual === 'REEMBOLSADO' || estDineroActual === 'ENTREGA_INMEDIATA') {
        const error = new Error('El dinero de esta devolución ya fue marcado como recibido.');
        error.statusCode = 400;
        throw error;
      }
      if (estDineroActual === 'NO_APLICA') {
        const error = new Error('Esta devolución corresponde a un movimiento sin reembolso monetario.');
        error.statusCode = 400;
        throw error;
      }
      if (estDineroActual === 'SALDO_A_FAVOR') {
        const error = new Error('El ciclo financiero de esta devolución ya fue cerrado como saldo a favor.');
        error.statusCode = 400;
        throw error;
      }

      const montoFinal = Math.max(
        0,
        roundQty(parseFloat(detObj.montoReembolsado) || parseFloat(detObj.totalRevertidoConIva) || 0)
      );

      c.detallesCancelacion = JSON.stringify({
        ...detObj,
        estadoDinero: 'REEMBOLSADO',
        montoReembolsado: montoFinal,
        cicloDineroCerrado: true,
        ...(metodoReembolso ? { metodoReembolso } : {}),
        ...(referencia ? { referenciaReembolso: String(referencia).trim() } : {}),
        fechaConfirmacionReembolso: new Date().toISOString(),
        actualizadoEn: new Date().toISOString()
      });
      await c.save({ transaction: t });

      await t.commit();
    } catch (err) {
      try { if (!t.finished) await t.rollback(); } catch (_) {}
      throw err;
    }

    invalidateNamespaces(['compras', 'dashboard']);
    return this.getById(id);
  }

  static async _agruparCantidadesPorInsumo(detalles) {
    const mapa = new Map();
    for (const d of (detalles || [])) {
      const idIns = Number(d.idInsumo);
      if (!mapa.has(idIns)) {
        mapa.set(idIns, 0);
      }
      mapa.set(idIns, mapa.get(idIns) + (parseFloat(d.cantidad) || 0));
    }
    return mapa;
  }

  static async _aplicarDiferenciaStock(idCompra, mapaViejo, mapaNuevo, opts = {}) {
    const { estadoFinalCompraNormalizado, estadoInicialCompraNormalizado } = opts;
    const idsInsumos = new Set([...mapaViejo.keys(), ...mapaNuevo.keys()]);
    for (const idIns of idsInsumos) {
      const viejo = mapaViejo.get(idIns) || 0;
      const nuevo = mapaNuevo.get(idIns) || 0;
      const diff = nuevo - viejo;
      if (Math.abs(diff) < 0.0001) continue;

      const finalEsRecibida = estadoFinalCompraNormalizado !== undefined ? esEstadoRecibida(estadoFinalCompraNormalizado) : undefined;
      const inicialEsRecibida = estadoInicialCompraNormalizado !== undefined ? esEstadoRecibida(estadoInicialCompraNormalizado) : undefined;

      if (diff > 0 && finalEsRecibida === false) {
        console.warn(`[COMPRA STOCK] BLOQUEADO diff +(sumar) insumo #${idIns} compra #${idCompra}: diff=${diff} estadoFinal=${estadoFinalCompraNormalizado} necesita RECIBIDA.`);
        continue;
      }
      if (diff < 0 && inicialEsRecibida === false) {
        console.warn(`[COMPRA STOCK] BLOQUEADO diff -(restar) insumo #${idIns} compra #${idCompra}: diff=${diff} estadoInicial=${estadoInicialCompraNormalizado} debe haber sido RECIBIDA para permitir reversa.`);
        continue;
      }

      try {
        const operacion = diff > 0 ? "SUMAR" : "RESTAR";
        // CORRECCIÓN: Leer stock actual y calcular nuevo valor de forma segura
        const insumo = await Insumo.findByPk(idIns);
        if (!insumo) {
          console.warn(`[COMPRA STOCK] Insumo #${idIns} no encontrado en _aplicarDiferenciaStock`);
          continue;
        }
        const stockActual = parseFloat(insumo.stock) || 0;
        const nuevoStock = diff > 0
          ? stockActual + diff
          : Math.max(0, stockActual + diff); // diff ya es negativo

        console.log(`[COMPRA STOCK] DIF ${operacion} insumo #${idIns} compra #${idCompra}: stock=${stockActual} + diff=${diff} = ${nuevoStock}`);
        await Insumo.update(
          { stock: nuevoStock, ...(diff > 0 && nuevoStock > 0 ? { estado: 1 } : {}) },
          { where: { idInsumo: idIns } }
        );
      } catch (err) {
        console.warn(`Advertencia al ajustar diferencia stock insumo #${idIns} diff=${diff}:`, err.message);
      }
    }
  }

  static async update(id, data) {
    const error = new Error('Las compras no se pueden editar una vez registradas. Si requieres corregir una compra, debes anularla.');
    error.statusCode = 400;
    throw error;
  }
}

CompraService.calcularInversionNetaCompra = calcularInversionNetaCompra;
module.exports = CompraService;
