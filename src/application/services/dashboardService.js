const { Venta, Insumo, CategoriaInsumo, LoteInsumo, Cliente, User, Role, Product, Compra, Resena, DetalleVentaProducto, Variante, Devolucion, sequelize } = require('../../persistence/models');
const { Op } = require('sequelize');
const {
  computeInsumoStockBreakdown,
  isInsumoNoStockControl
} = require('../../infrastructure/utils/stockFefoUtils');
const { sanitizeChazinBrandName } = require('../../infrastructure/utils/brandAndDrinkUtils');
const { normalizeUnit, resolveInventoryItemType } = require('../../infrastructure/utils/unitUtils');
const {
  ensureDevolucionSchema,
  ensureZanahoriaInsumoRealOnce,
  ensureValidationPendingDevolucionOnce
} = require('../../infrastructure/utils/dbUtils');

let _devolucionSchemaReadyPromise = null;
function ensureDevolucionSchemaOnce() {
  if (!_devolucionSchemaReadyPromise) {
    _devolucionSchemaReadyPromise = ensureDevolucionSchema().catch((err) => {
      console.warn('[DashboardService] Advertencia verificando esquema devolucion:', err?.message);
      _devolucionSchemaReadyPromise = null;
    });
  }
  return _devolucionSchemaReadyPromise;
}
const {
  COLOMBIA_OFFSET,
  getColombiaDateISO,
  getColombiaYear,
  getColombiaParts,
  colombiaStartOfDay,
  colombiaEndOfDay,
  addDaysColombiaISO,
  diffCalendarDaysColombia,
  getColombiaPeriodRange,
  getDaysInMonth,
  shiftMonthYear,
  formatColombiaDateES
} = require('../../infrastructure/utils/colombiaDateUtils');

function parseDateRange(filtro = {}) {
  const startParam = filtro.startDate || filtro.desde || filtro.fechaInicio;
  const endParam = filtro.endDate || filtro.hasta || filtro.fechaFin;
  const range = getColombiaPeriodRange(filtro.periodo, {
    year: filtro.year,
    startDate: startParam,
    endDate: endParam
  });
  return {
    ...range,
    startDate: range.start,
    endDate: range.end
  };
}

function buildDateRangeWhere(startDate, endDate, OpObj = Op) {
  const cond = {};
  if (startDate instanceof Date && !isNaN(startDate.getTime())) {
    cond[OpObj.gte] = startDate;
  }
  if (endDate instanceof Date && !isNaN(endDate.getTime())) {
    cond[OpObj.lt] = new Date(endDate.getTime() + 1);
  }
  return Object.getOwnPropertySymbols(cond).length > 0 ? cond : null;
}

function parseObsJsonSafe(observaciones) {
  if (!observaciones) return {};
  if (typeof observaciones === 'object' && !Array.isArray(observaciones)) return observaciones;
  if (typeof observaciones === 'string' && observaciones.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(observaciones);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (_) {
      return {};
    }
  }
  return {};
}

function isUnpaidWompiIntentionSafe(v) {
  try {
    const VentaService = require('./ventaService');
    if (VentaService && typeof VentaService.isUnpaidWompiIntention === 'function') {
      return VentaService.isUnpaidWompiIntention(v);
    }
  } catch (_) {}
  return false;
}

function isValidCompletedOrApprovedSale(v) {
  if (!v) return false;
  const entrega = String(v.estadoEntrega || '').toUpperCase().trim();
  if (entrega === 'CANCELADO' || entrega === 'RECHAZADO') return false;
  const aprob = String(v.estadoAprobacion || '').toUpperCase().trim();
  if (aprob === 'PENDIENTE' || aprob === 'RECHAZADO') return false;
  if (v.observaciones) {
    const rawObs = typeof v.observaciones === 'string' ? v.observaciones : JSON.stringify(v.observaciones);
    if (rawObs.includes('"esDevolucion":true') || rawObs.includes('"wompiAbandonada":true')) return false;
  }
  if (isUnpaidWompiIntentionSafe(v)) return false;
  return true;
}

function parseCompraCancelacionObj(raw) {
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

function getPurchaseNetAmount(c) {
  if (!c) return 0;
  const st = String(c.estado || '').toUpperCase().trim();
  const rawTotal = c.total !== undefined && c.total !== null && c.total !== ''
    ? c.total
    : c.subtotal;
  const totalCompra = Math.max(0, parseFloat(rawTotal || 0) || 0);
  const dcObj = parseCompraCancelacionObj(c.detallesCancelacion);
  const estDinero = String(dcObj?.estadoDinero || '').toUpperCase().trim();
  const montoReemb = Math.max(0, parseFloat(dcObj?.montoReembolsado || 0) || 0);

  if (st === 'CANCELADA' || st === 'ANULADA') {
    if (!dcObj) return 0;
    if (estDinero === 'NO_APLICA') return totalCompra;
    if (montoReemb > 0) return Math.max(0, Math.round((totalCompra - montoReemb) * 100) / 100);
    return 0;
  }

  if ((st === 'DEVUELTA_PARCIAL' || st === 'EN_ESPERA') && dcObj) {
    if (estDinero !== 'NO_APLICA' && montoReemb > 0) {
      return Math.max(0, Math.round((totalCompra - montoReemb) * 100) / 100);
    }
  }
  return totalCompra;
}

function isValidPurchaseForDashboard(c) {
  if (!c) return false;
  return getPurchaseNetAmount(c) > 0;
}

function isOnlineOrDomicilioSale(v) {
  if (!v) return false;
  const obs = parseObsJsonSafe(v.observaciones);
  const origenRaw = String(v.origen || obs.origen || '').toUpperCase().trim();
  if (origenRaw === 'ONLINE') return true;
  if (origenRaw === 'PUNTO_FISICO' || origenRaw === 'POS' || origenRaw === 'PUNTO_DE_VENTA') return false;
  const tipoVentaRaw = String(v.tipoVenta || '').toUpperCase().trim();
  const tipoEntregaRaw = String(obs.tipoEntrega || v.tipoEntrega || '').toLowerCase().trim();
  return tipoVentaRaw === 'DOMICILIO' || tipoVentaRaw.includes('ONLINE') || tipoEntregaRaw.includes('domicilio');
}

function normalizeProductKey(name = '') {
  return String(name || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanPopularProductName(rawName) {
  if (!rawName) return null;
  const trimmed = String(rawName).trim();
  if (
    !trimmed ||
    trimmed.startsWith('__SISTEMA') ||
    trimmed === 'Producto' ||
    trimmed === 'Pedido de Venta' ||
    trimmed === 'Producto General' ||
    trimmed.startsWith('Producto #')
  ) {
    return null;
  }
  const nombreLimpio = sanitizeChazinBrandName(trimmed)
    .replace(/\s*\(.*?\)/g, '')
    .replace(/\s*-\s*base/i, '')
    .trim();
  if (
    !nombreLimpio ||
    nombreLimpio.startsWith('__SISTEMA') ||
    nombreLimpio === 'Producto' ||
    nombreLimpio === 'Pedido de Venta' ||
    nombreLimpio === 'Producto General' ||
    nombreLimpio.startsWith('Producto #')
  ) {
    return null;
  }
  return nombreLimpio;
}

function buildRefundMapByVenta(devoluciones = []) {
  const map = new Map();
  for (const d of (Array.isArray(devoluciones) ? devoluciones : [])) {
    const vid = Number(d?.idVenta || 0);
    if (!vid) continue;
    const est = String(d?.estado || '').toUpperCase().trim();
    if (est !== 'APROBADA' && est !== 'COMPLETADA') continue;
    const tipo = String(d?.tipoResolucion || '').toLowerCase();
    if (!tipo.includes('dinero')) continue;
    const estReemb = String(d?.estadoReembolso || '').toUpperCase().trim();
    if (estReemb === 'NO_VALIDO') continue;
    const val = Math.max(0, parseFloat(d?.valorDevuelto || 0));
    if (val <= 0) continue;
    map.set(vid, (map.get(vid) || 0) + val);
  }
  return map;
}

function getSaleRefundAmount(venta, refundMap) {
  if (!venta || !refundMap || refundMap.size === 0) return 0;
  const vid = Number(venta.idVenta || 0);
  if (!vid) return 0;
  const gross = Math.max(0, parseFloat(venta.total || 0));
  const rawRefund = refundMap.get(vid) || 0;
  return Math.min(gross, rawRefund);
}

function getSaleNetAmount(venta, refundMap) {
  const gross = Math.max(0, parseFloat(venta?.total || 0));
  const refund = getSaleRefundAmount(venta, refundMap);
  return Math.max(0, gross - refund);
}

function isRegisteredNonStaffClient(c) {
  if (!c) return false;
  const dirLower = String(c.direccion || '').toLowerCase();
  if (!c.idUsuario && (dirLower.includes('mostrador') || dirLower.includes('"esmostrador":true'))) {
    return false;
  }
  if (c.usuario) {
    const userRolId = Number(c.usuario.idRol);
    const rolNom = String(c.usuario.rolInfo?.nombre || '').toLowerCase();
    if (
      userRolId === 1 ||
      userRolId === 2 ||
      userRolId === 3 ||
      rolNom.includes('admin') ||
      rolNom.includes('vendedor') ||
      rolNom.includes('cocinero')
    ) {
      return false;
    }
  }
  return true;
}

function isRegisteredClientActive(c) {
  if (c.usuario) {
    const st = String(c.usuario.estado || '').toUpperCase().trim();
    return st === 'ACTIVO' || c.usuario.estado === 1 || c.usuario.estado === true;
  }
  return c.estado !== 0 && c.estado !== false;
}

class DashboardService {
  static async _getInsumosStockCritico(todayISO = getColombiaDateISO()) {
    const activos = await Insumo.findAll({
      where: {
        estado: 1,
        eliminado: 0
      },
      attributes: ['idInsumo', 'idCategoriaInsumo', 'nombre', 'stock', 'stockMinimo', 'stockMaximo', 'unidadMedida', 'precioUnitario', 'precioVenta', 'esProducto', 'idProveedor', 'descripcion'],
      include: [
        {
          model: CategoriaInsumo,
          as: 'categoria',
          required: false,
          attributes: ['idCategoriaInsumo', 'nombre']
        },
        {
          model: LoteInsumo,
          as: 'lotes',
          required: false,
          separate: true,
          attributes: ['idLote', 'idInsumo', 'cantidad', 'cantidadDisponible', 'fechaVencimiento', 'estado']
        }
      ]
    }).catch(() => []);

    const criticos = [];
    for (const ins of activos) {
      if (isInsumoNoStockControl(ins)) continue;
      const breakdown = computeInsumoStockBreakdown(ins, ins.lotes || [], todayISO);
      const stockMin = parseFloat(ins.stockMinimo || 0);
      if (breakdown.stockVigente <= stockMin) {
        const tipoItem = resolveInventoryItemType(ins);
        criticos.push({
          id: ins.idInsumo,
          idInsumo: ins.idInsumo,
          nombre: ins.nombre,
          tipoItem,
          esProducto: tipoItem === 'PRODUCTO_REVENTA' ? 1 : 0,
          stock: breakdown.stockVigente,
          stockVigente: breakdown.stockVigente,
          stockVencido: breakdown.stockVencido,
          stockTotal: parseFloat(ins.stock || 0),
          minimo: stockMin,
          stockMinimo: stockMin,
          stockMaximo: parseFloat(ins.stockMaximo || 0),
          unidadMedida: normalizeUnit(ins.unidadMedida, 'und'),
          precioUnitario: parseFloat(ins.precioUnitario || 0),
          precioVenta: parseFloat(ins.precioVenta || 0),
          idProveedor: ins.idProveedor || null
        });
      }
    }
    criticos.sort((a, b) => (a.stock - a.minimo) - (b.stock - b.minimo));
    return criticos;
  }

  static async getStats(filtro = {}) {
    try {
      const range = parseDateRange(filtro);
      const {
        startDate,
        endDate,
        prevStart,
        prevEnd,
        currentCompareStart,
        currentCompareEnd,
        todayISO,
        currentYear,
        month,
        day,
        periodo
      } = range;

      const [todasVentas, todasDevoluciones, todasCompras, rawClientes, usuariosTotal, usuariosActivos, criticosList, productosTotal] = await Promise.all([
        Venta.findAll({
          attributes: ['idVenta', 'idCliente', 'fechaVenta', 'total', 'tipoVenta', 'origen', 'estadoEntrega', 'estadoAprobacion', 'observaciones'],
          raw: true
        }).catch(() => []),
        Devolucion && typeof Devolucion.findAll === 'function'
          ? Devolucion.findAll({
              where: { estado: { [Op.in]: ['APROBADA', 'COMPLETADA'] } },
              attributes: ['idDevolucion', 'idVenta', 'tipoResolucion', 'valorDevuelto', 'estado', 'estadoReembolso'],
              raw: true
            }).catch(() => [])
          : Promise.resolve([]),
        Compra.findAll({
          attributes: ['fechaCompra', 'total', 'subtotal', 'estado', 'detallesCancelacion'],
          raw: true
        }).catch(() => []),
        Cliente.findAll({
          attributes: ['idCliente', 'idUsuario', 'direccion', 'estado'],
          include: [
            {
              model: User,
              as: 'usuario',
              required: false,
              attributes: ['idUsuario', 'estado', 'idRol'],
              include: [{ model: Role, as: 'rolInfo', attributes: ['idRol', 'nombre'] }]
            }
          ]
        }).catch(() => []),
        User.count().catch(() => 0),
        User.count({ where: { estado: 'ACTIVO' } }).catch(() => 0),
        this._getInsumosStockCritico(todayISO).catch(() => []),
        Product.count({ where: { estado: 1, eliminado: 0 } }).catch(() => 0)
      ]);

      // Alinear conteo de clientes exactamente con ClienteService.getAll (sin Cliente Mostrador ni Staff)
      const clientesReales = rawClientes.filter(isRegisteredNonStaffClient);
      const clientesTotal = clientesReales.length;
      const clientesActivos = clientesReales.filter(isRegisteredClientActive).length;
      const criticosCocina = criticosList.filter((c) => c.tipoItem !== 'PRODUCTO_REVENTA');
      const criticosReventa = criticosList.filter((c) => c.tipoItem === 'PRODUCTO_REVENTA');
      const insumosBajoStock = criticosCocina.length;
      const productosReventaBajoStock = criticosReventa.length;

      const ventasValidas = todasVentas.filter(isValidCompletedOrApprovedSale);
      const refundMap = buildRefundMapByVenta(todasDevoluciones);

      // Total Global acumulado (Bruto - Reembolsos aprobados = Neto real, consistente con VentasReportesView)
      const totalVentasBrutasGlobal = ventasValidas.reduce((sum, v) => sum + parseFloat(v.total || 0), 0);
      const totalReembolsosGlobal = ventasValidas.reduce((sum, v) => sum + getSaleRefundAmount(v, refundMap), 0);
      const totalVentasGlobal = Math.max(0, totalVentasBrutasGlobal - totalReembolsosGlobal);

      // Ventas filtradas estrictamente por el periodo seleccionado en Colombia
      let pedidosPeriodo = ventasValidas;
      if (startDate || endDate) {
        pedidosPeriodo = ventasValidas.filter(v => {
          if (!v.fechaVenta) return false;
          const d = new Date(v.fechaVenta);
          if (isNaN(d.getTime())) return false;
          return (!startDate || d >= startDate) && (!endDate || d <= endDate);
        });
      }

      const ventasBrutasPeriodo = pedidosPeriodo.reduce((sum, v) => sum + parseFloat(v.total || 0), 0);
      const reembolsosPeriodo = pedidosPeriodo.reduce((sum, v) => sum + getSaleRefundAmount(v, refundMap), 0);
      const totalVentasPeriodo = Math.max(0, ventasBrutasPeriodo - reembolsosPeriodo);
      const pedidosPeriodoIds = new Set(pedidosPeriodo.map(v => Number(v.idVenta || 0)).filter(Boolean));
      const devolucionesAprobadasPeriodo = (Array.isArray(todasDevoluciones) ? todasDevoluciones : [])
        .filter(d => pedidosPeriodoIds.has(Number(d?.idVenta || 0))).length;
      const pedidosTotal = pedidosPeriodo.length;
      const ticketPromedio = pedidosTotal > 0 ? Math.round(totalVentasPeriodo / pedidosTotal) : 0;

      // Distribución exacta por canal sobre TODAS las ventas válidas del período (ingresos netos tras reembolsos)
      let puntoFisicoPedidos = 0;
      let puntoFisicoIngresos = 0;
      let onlineDomicilioPedidos = 0;
      let onlineDomicilioIngresos = 0;
      for (const v of pedidosPeriodo) {
        const net = getSaleNetAmount(v, refundMap);
        if (isOnlineOrDomicilioSale(v)) {
          onlineDomicilioPedidos += 1;
          onlineDomicilioIngresos += net;
        } else {
          puntoFisicoPedidos += 1;
          puntoFisicoIngresos += net;
        }
      }
      const onlinePct = pedidosTotal > 0 ? Math.round((onlineDomicilioPedidos / pedidosTotal) * 100) : 0;
      const fisicoPct = pedidosTotal > 0 ? (100 - onlinePct) : 0;
      const canalesPedidos = {
        totalPedidos: pedidosTotal,
        puntoFisico: {
          pedidos: puntoFisicoPedidos,
          ingresos: Math.round(puntoFisicoIngresos),
          porcentaje: puntoFisicoPedidos > 0 ? fisicoPct : 0
        },
        onlineDomicilio: {
          pedidos: onlineDomicilioPedidos,
          ingresos: Math.round(onlineDomicilioIngresos),
          porcentaje: onlineDomicilioPedidos > 0 ? onlinePct : 0
        }
      };

      // Compras válidas del período y margen operativo real (alineado con CompraService: descuenta DEVUELTA_PARCIAL)
      const comprasValidas = (Array.isArray(todasCompras) ? todasCompras : []).filter(isValidPurchaseForDashboard);
      const comprasPeriodo = (startDate || endDate)
        ? comprasValidas.filter((c) => {
            if (!c.fechaCompra) return false;
            const d = new Date(c.fechaCompra);
            if (isNaN(d.getTime())) return false;
            return (!startDate || d >= startDate) && (!endDate || d <= endDate);
          })
        : comprasValidas;
      const totalComprasPeriodo = comprasPeriodo.reduce((sum, c) => sum + getPurchaseNetAmount(c), 0);
      const utilidadBrutaPeriodo = Math.round(totalVentasPeriodo - totalComprasPeriodo);
      const margenOperativoPct = totalVentasPeriodo > 0
        ? parseFloat((((totalVentasPeriodo - totalComprasPeriodo) / totalVentasPeriodo) * 100).toFixed(1))
        : 0;

      // Cálculo de variación porcentual sin solapamiento contra el periodo equivalente anterior
      let ventasVariacion = 0;
      let pedidosVariacion = 0;
      let ticketVariacion = 0;
      const labelVariacion = range.labelVariacion || 'vs período anterior';

      if (prevStart && prevEnd) {
        const refCurrentList = (currentCompareStart && currentCompareEnd)
          ? ventasValidas.filter(v => {
              if (!v.fechaVenta) return false;
              const d = new Date(v.fechaVenta);
              return !isNaN(d.getTime()) && d >= currentCompareStart && d <= currentCompareEnd;
            })
          : pedidosPeriodo;

        const refPrevList = ventasValidas.filter(v => {
          if (!v.fechaVenta) return false;
          const d = new Date(v.fechaVenta);
          return !isNaN(d.getTime()) && d >= prevStart && d <= prevEnd;
        });

        const curTotal = refCurrentList.reduce((sum, v) => sum + getSaleNetAmount(v, refundMap), 0);
        const curCount = refCurrentList.length;
        const prevTotal = refPrevList.reduce((sum, v) => sum + getSaleNetAmount(v, refundMap), 0);
        const prevCount = refPrevList.length;
        const curTicket = curCount > 0 ? curTotal / curCount : 0;
        const prevTicket = prevCount > 0 ? prevTotal / prevCount : 0;

        if (prevTotal > 0) {
          ventasVariacion = parseFloat((((curTotal - prevTotal) / prevTotal) * 100).toFixed(1));
        } else if (curTotal > 0) {
          ventasVariacion = 100;
        }

        if (prevCount > 0) {
          pedidosVariacion = parseFloat((((curCount - prevCount) / prevCount) * 100).toFixed(1));
        } else if (curCount > 0) {
          pedidosVariacion = 100;
        }

        if (prevTicket > 0) {
          ticketVariacion = parseFloat((((curTicket - prevTicket) / prevTicket) * 100).toFixed(1));
        } else if (curTicket > 0) {
          ticketVariacion = 100;
        }
      }

      // Frecuencia de ventas promedio diaria en horario Colombia
      let frecuenciaVentas = 0;
      if (periodo === 'hoy') {
        frecuenciaVentas = pedidosTotal;
      } else if (periodo === '7_dias' || periodo === '7dias' || periodo === 'ultima_semana' || periodo === 'semana') {
        frecuenciaVentas = parseFloat((pedidosTotal / 7).toFixed(1));
      } else if (periodo === 'este_mes' || periodo === 'mes' || periodo === 'mes_actual' || periodo === 'mes actual') {
        frecuenciaVentas = parseFloat((pedidosTotal / Math.max(1, day)).toFixed(1));
      } else if (periodo === 'mes_anterior' || periodo === 'mes anterior') {
        const prevMY = shiftMonthYear(currentYear, month, -1);
        const daysPrevMonth = getDaysInMonth(prevMY.year, prevMY.month);
        frecuenciaVentas = parseFloat((pedidosTotal / Math.max(1, daysPrevMonth)).toFixed(1));
      } else if (startDate && endDate) {
        const endIso = getColombiaDateISO(endDate);
        const effectiveEndISO = endIso > todayISO ? todayISO : endIso;
        const startIso = getColombiaDateISO(startDate);
        const spanDays = Math.max(1, (diffCalendarDaysColombia(effectiveEndISO, startIso) ?? 0) + 1);
        frecuenciaVentas = parseFloat((pedidosTotal / spanDays).toFixed(1));
      } else if (startDate && !endDate) {
        const startIso = getColombiaDateISO(startDate);
        const spanDays = Math.max(1, (diffCalendarDaysColombia(todayISO, startIso) ?? 0) + 1);
        frecuenciaVentas = parseFloat((pedidosTotal / spanDays).toFixed(1));
      } else if (!startDate && endDate) {
        const endIso = getColombiaDateISO(endDate);
        const effectiveEndISO = endIso > todayISO ? todayISO : endIso;
        let earliestMs = Infinity;
        for (const v of pedidosPeriodo) {
          if (!v.fechaVenta) continue;
          const t = new Date(v.fechaVenta).getTime();
          if (!isNaN(t) && t < earliestMs) earliestMs = t;
        }
        const spanDays = isFinite(earliestMs)
          ? Math.max(1, (diffCalendarDaysColombia(effectiveEndISO, getColombiaDateISO(earliestMs)) ?? 0) + 1)
          : 1;
        frecuenciaVentas = parseFloat((pedidosTotal / spanDays).toFixed(1));
      } else {
        // 'todos': días desde la primera venta registrada hasta hoy en Colombia
        let earliestMs = Infinity;
        for (const v of ventasValidas) {
          if (!v.fechaVenta) continue;
          const t = new Date(v.fechaVenta).getTime();
          if (!isNaN(t) && t < earliestMs) earliestMs = t;
        }
        const spanAll = isFinite(earliestMs)
          ? Math.max(1, (diffCalendarDaysColombia(todayISO, getColombiaDateISO(earliestMs)) ?? 0) + 1)
          : Math.max(1, (diffCalendarDaysColombia(todayISO, `${currentYear}-01-01`) ?? 0) + 1);
        frecuenciaVentas = parseFloat((pedidosTotal / spanAll).toFixed(1));
      }

      return {
        totalVentasGlobal: Math.round(totalVentasGlobal),
        totalVentasBrutasGlobal: Math.round(totalVentasBrutasGlobal),
        totalReembolsosGlobal: Math.round(totalReembolsosGlobal),
        ventasTotal: Math.round(totalVentasPeriodo),
        ventasBrutasPeriodo: Math.round(ventasBrutasPeriodo),
        reembolsosPeriodo: Math.round(reembolsosPeriodo),
        ventasNetasPeriodo: Math.round(totalVentasPeriodo),
        devolucionesAprobadasPeriodo,
        ventasMesActual: Math.round(totalVentasPeriodo),
        ventasVariacion,
        labelVariacion,
        pedidosTotal,
        pedidosVariacion,
        frecuenciaVentas,
        ticketPromedio,
        ticketVariacion,
        comprasPeriodo: Math.round(totalComprasPeriodo),
        utilidadBrutaPeriodo,
        margenOperativoPct,
        canalesPedidos,
        clientesTotal,
        clientesActivos: clientesActivos ?? clientesTotal,
        usuariosTotal,
        usuariosActivos,
        clientesVariacion: 0,
        productosTotal,
        insumosBajoStock,
        productosReventaBajoStock,
        alertasStockTotal: criticosList.length,
        divisa: "COP"
      };
    } catch (error) {
      console.error('Error in DashboardService.getStats:', error);
      return {
        totalVentasGlobal: 0,
        ventasTotal: 0,
        ventasMesActual: 0,
        ventasVariacion: 0,
        labelVariacion: "vs período anterior",
        pedidosTotal: 0,
        pedidosVariacion: 0,
        frecuenciaVentas: 0,
        clientesTotal: 0,
        clientesActivos: 0,
        usuariosTotal: 0,
        usuariosActivos: 0,
        clientesVariacion: 0,
        productosTotal: 0,
        insumosBajoStock: 0,
        productosReventaBajoStock: 0,
        alertasStockTotal: 0,
        canalesPedidos: {
          totalPedidos: 0,
          puntoFisico: { pedidos: 0, ingresos: 0, porcentaje: 0 },
          onlineDomicilio: { pedidos: 0, ingresos: 0, porcentaje: 0 }
        },
        divisa: "COP"
      };
    }
  }

  static async getVentasChart(filtro = {}) {
    try {
      const mesesNombres = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];
      const { year, currentYear, month, todayISO, periodo, startDate: customStart, endDate: customEnd } = parseDateRange(filtro);
      const pad2 = (n) => String(n).padStart(2, '0');
      const monthRangeMs = (y, m1) => {
        const last = getDaysInMonth(y, m1);
        return {
          startMs: colombiaStartOfDay(`${y}-${pad2(m1)}-01`).getTime(),
          endMs: colombiaEndOfDay(`${y}-${pad2(m1)}-${pad2(last)}`).getTime()
        };
      };

      const devolucionesConfirmadas = (Devolucion && typeof Devolucion.findAll === 'function')
        ? await Devolucion.findAll({
            where: { estado: { [Op.in]: ['APROBADA', 'COMPLETADA'] } },
            attributes: ['idVenta', 'tipoResolucion', 'valorDevuelto', 'estado', 'estadoReembolso'],
            raw: true
          }).catch(() => [])
        : [];
      const refundMap = buildRefundMapByVenta(devolucionesConfirmadas);

      if (periodo === 'todos' || periodo === 'historico' || periodo === 'all') {
        const [ventasAllRaw, comprasAllRaw] = await Promise.all([
          Venta.findAll({
            where: { estadoEntrega: { [Op.notIn]: ['CANCELADO', 'RECHAZADO'] } },
            attributes: ['idVenta', 'fechaVenta', 'total', 'tipoVenta', 'origen', 'estadoEntrega', 'estadoAprobacion', 'observaciones'],
            raw: true
          }).catch(() => []),
          Compra.findAll({
            attributes: ['fechaCompra', 'total', 'subtotal', 'estado', 'detallesCancelacion'],
            raw: true
          }).catch(() => [])
        ]);
        const ventasAll = ventasAllRaw.filter(isValidCompletedOrApprovedSale);
        const comprasAll = comprasAllRaw.filter(isValidPurchaseForDashboard);

        const yearMap = new Map();
        for (let y = currentYear - 2; y <= currentYear; y++) {
          yearMap.set(y, { mes: String(y), ventas: 0, compras: 0 });
        }

        ventasAll.forEach(v => {
          if (!v.fechaVenta) return;
          const y = getColombiaYear(v.fechaVenta);
          if (!yearMap.has(y)) yearMap.set(y, { mes: String(y), ventas: 0, compras: 0 });
          yearMap.get(y).ventas += getSaleNetAmount(v, refundMap);
        });

        comprasAll.forEach(c => {
          if (!c.fechaCompra) return;
          const y = getColombiaYear(c.fechaCompra);
          if (!yearMap.has(y)) yearMap.set(y, { mes: String(y), ventas: 0, compras: 0 });
          yearMap.get(y).compras += getPurchaseNetAmount(c);
        });

        return Array.from(yearMap.entries())
          .sort(([a], [b]) => a - b)
          .map(([_, val]) => ({
            mes: val.mes,
            ventas: Math.round(val.ventas),
            compras: Math.round(val.compras)
          }));
      }

      const buckets = [];
      let exclusiveUpperBounds = false;
      let prefetchedVentasRange = null;
      let prefetchedComprasRange = null;

      const buildCustomSpanBuckets = (safeStartIso, safeEndIso) => {
        const spanDays = Math.max(1, (diffCalendarDaysColombia(safeEndIso, safeStartIso) ?? 0) + 1);
        if (spanDays === 1) {
          exclusiveUpperBounds = true;
          const horas = [
            { label: "08:00", startHour: 0, endHour: 8 },
            { label: "12:00", startHour: 8, endHour: 12 },
            { label: "15:00", startHour: 12, endHour: 15 },
            { label: "18:00", startHour: 15, endHour: 18 },
            { label: "21:00", startHour: 18, endHour: 21 },
            { label: "23:59", startHour: 21, endHour: 24 }
          ];
          for (const h of horas) {
            const start = new Date(`${safeStartIso}T${pad2(h.startHour)}:00:00.000${COLOMBIA_OFFSET}`);
            const end = h.endHour === 24
              ? colombiaEndOfDay(safeStartIso)
              : new Date(`${safeStartIso}T${pad2(h.endHour)}:00:00.000${COLOMBIA_OFFSET}`);
            buckets.push({ mes: h.label, startMs: start.getTime(), endMs: end.getTime(), ventas: 0, compras: 0 });
          }
        } else if (spanDays <= 31) {
          for (let i = 0; i < spanDays; i++) {
            const dIso = addDaysColombiaISO(safeStartIso, i);
            const start = colombiaStartOfDay(dIso);
            const end = colombiaEndOfDay(dIso);
            const dParts = getColombiaParts(start);
            buckets.push({
              mes: `${pad2(dParts.day)}/${pad2(dParts.month)}`,
              startMs: start.getTime(),
              endMs: end.getTime(),
              ventas: 0,
              compras: 0
            });
          }
        } else if (spanDays <= 180) {
          for (let offset = 0; offset < spanDays; offset += 7) {
            const chunkStartIso = addDaysColombiaISO(safeStartIso, offset);
            const chunkEndOffset = Math.min(spanDays - 1, offset + 6);
            const chunkEndIso = addDaysColombiaISO(safeStartIso, chunkEndOffset);
            const sp = getColombiaParts(colombiaStartOfDay(chunkStartIso));
            const ep = getColombiaParts(colombiaEndOfDay(chunkEndIso));
            buckets.push({
              mes: `${pad2(sp.day)}/${pad2(sp.month)}-${pad2(ep.day)}/${pad2(ep.month)}`,
              startMs: colombiaStartOfDay(chunkStartIso).getTime(),
              endMs: colombiaEndOfDay(chunkEndIso).getTime(),
              ventas: 0,
              compras: 0
            });
          }
        } else {
          const sp = getColombiaParts(colombiaStartOfDay(safeStartIso));
          const ep = getColombiaParts(colombiaEndOfDay(safeEndIso));
          let curY = sp.year;
          let curM = sp.month;
          while (curY < ep.year || (curY === ep.year && curM <= ep.month)) {
            const { startMs, endMs } = monthRangeMs(curY, curM);
            buckets.push({
              mes: `${mesesNombres[curM - 1]} ${String(curY).slice(-2)}`,
              startMs: Math.max(startMs, colombiaStartOfDay(safeStartIso).getTime()),
              endMs: Math.min(endMs, colombiaEndOfDay(safeEndIso).getTime()),
              ventas: 0,
              compras: 0
            });
            const nextMY = shiftMonthYear(curY, curM, 1);
            curY = nextMY.year;
            curM = nextMY.month;
          }
        }
      };

      const fetchRangeRecords = async (startDateBound, endDateBound) => {
        const fechaVentaCond = buildDateRangeWhere(startDateBound, endDateBound, Op);
        const fechaCompraCond = buildDateRangeWhere(startDateBound, endDateBound, Op);
        const ventaWhere = {
          estadoEntrega: { [Op.notIn]: ['CANCELADO', 'RECHAZADO'] },
          ...(fechaVentaCond ? { fechaVenta: fechaVentaCond } : {})
        };
        const compraWhere = {
          ...(fechaCompraCond ? { fechaCompra: fechaCompraCond } : {})
        };
        const [vRaw, cRaw] = await Promise.all([
          Venta.findAll({
            where: ventaWhere,
            attributes: ['idVenta', 'fechaVenta', 'total', 'tipoVenta', 'origen', 'estadoEntrega', 'estadoAprobacion', 'observaciones'],
            raw: true
          }).catch(() => []),
          Compra.findAll({
            where: compraWhere,
            attributes: ['fechaCompra', 'total', 'subtotal', 'estado', 'detallesCancelacion'],
            raw: true
          }).catch(() => [])
        ]);
        return {
          ventas: vRaw.filter(isValidCompletedOrApprovedSale),
          compras: cRaw.filter(isValidPurchaseForDashboard)
        };
      };

      if (periodo === 'hoy') {
        exclusiveUpperBounds = true;
        const horas = [
          { label: "08:00", startHour: 0, endHour: 8 },
          { label: "12:00", startHour: 8, endHour: 12 },
          { label: "15:00", startHour: 12, endHour: 15 },
          { label: "18:00", startHour: 15, endHour: 18 },
          { label: "21:00", startHour: 18, endHour: 21 },
          { label: "23:59", startHour: 21, endHour: 24 }
        ];
        for (const h of horas) {
          const start = new Date(`${todayISO}T${pad2(h.startHour)}:00:00.000${COLOMBIA_OFFSET}`);
          const end = h.endHour === 24
            ? colombiaEndOfDay(todayISO)
            : new Date(`${todayISO}T${pad2(h.endHour)}:00:00.000${COLOMBIA_OFFSET}`);
          buckets.push({ mes: h.label, startMs: start.getTime(), endMs: end.getTime(), ventas: 0, compras: 0 });
        }
      } else if (periodo === '7_dias' || periodo === '7dias' || periodo === 'ultima_semana' || periodo === 'semana') {
        const diasNombres = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
        for (let i = 6; i >= 0; i--) {
          const dayISO = addDaysColombiaISO(todayISO, -i);
          const start = colombiaStartOfDay(dayISO);
          const end = colombiaEndOfDay(dayISO);
          const dParts = getColombiaParts(start);
          buckets.push({
            mes: `${diasNombres[dParts.dayOfWeek]} ${dParts.day}`,
            startMs: start.getTime(),
            endMs: end.getTime(),
            ventas: 0,
            compras: 0
          });
        }
      } else if (periodo === 'este_mes' || periodo === 'mes' || periodo === 'mes_actual' || periodo === 'mes actual') {
        const lastDay = getDaysInMonth(currentYear, month);
        const semanas = [
          { label: "1 - 7", startDay: 1, endDay: 7 },
          { label: "8 - 14", startDay: 8, endDay: 14 },
          { label: "15 - 21", startDay: 15, endDay: 21 },
          { label: `22 - ${lastDay}`, startDay: 22, endDay: lastDay }
        ];
        for (const s of semanas) {
          const start = colombiaStartOfDay(`${currentYear}-${pad2(month)}-${pad2(s.startDay)}`);
          const end = colombiaEndOfDay(`${currentYear}-${pad2(month)}-${pad2(s.endDay)}`);
          buckets.push({ mes: `Sem ${s.label}`, startMs: start.getTime(), endMs: end.getTime(), ventas: 0, compras: 0 });
        }
      } else if (periodo === 'mes_anterior' || periodo === 'mes anterior') {
        const prevMY = shiftMonthYear(currentYear, month, -1);
        const lastDay = getDaysInMonth(prevMY.year, prevMY.month);
        const semanas = [
          { label: "1 - 7", startDay: 1, endDay: 7 },
          { label: "8 - 14", startDay: 8, endDay: 14 },
          { label: "15 - 21", startDay: 15, endDay: 21 },
          { label: `22 - ${lastDay}`, startDay: 22, endDay: lastDay }
        ];
        for (const s of semanas) {
          const start = colombiaStartOfDay(`${prevMY.year}-${pad2(prevMY.month)}-${pad2(s.startDay)}`);
          const end = colombiaEndOfDay(`${prevMY.year}-${pad2(prevMY.month)}-${pad2(s.endDay)}`);
          buckets.push({ mes: `Sem ${s.label}`, startMs: start.getTime(), endMs: end.getTime(), ventas: 0, compras: 0 });
        }
      } else if (periodo === 'ultimos_3_meses' || periodo === 'últimos 3 meses' || periodo === 'ultimos 3 meses' || periodo === '3_meses' || periodo === '3meses') {
        for (let i = 2; i >= 0; i--) {
          const my = shiftMonthYear(currentYear, month, -i);
          const { startMs, endMs } = monthRangeMs(my.year, my.month);
          buckets.push({ mes: mesesNombres[my.month - 1], startMs, endMs, ventas: 0, compras: 0 });
        }
      } else if (periodo === 'ultimos_6_meses' || periodo === 'últimos 6 meses' || periodo === 'ultimos 6 meses' || periodo === '6_meses' || periodo === '6meses') {
        for (let i = 5; i >= 0; i--) {
          const my = shiftMonthYear(currentYear, month, -i);
          const { startMs, endMs } = monthRangeMs(my.year, my.month);
          buckets.push({ mes: mesesNombres[my.month - 1], startMs, endMs, ventas: 0, compras: 0 });
        }
      } else if (periodo === 'personalizado' && (customStart || customEnd)) {
        const endIso = customEnd ? getColombiaDateISO(customEnd) : todayISO;
        let startIso;
        if (customStart) {
          startIso = getColombiaDateISO(customStart);
        } else {
          // Solo se seleccionó "Hasta": consultar registros <= customEnd y abrir desde la fecha real más antigua
          // para que la gráfica cuadre 100% con getStats (sin recortar arbitrariamente a 7 días).
          const fetched = await fetchRangeRecords(null, customEnd);
          const maxEndMs = customEnd.getTime();
          prefetchedVentasRange = fetched.ventas.filter((v) => {
            const t = v.fechaVenta ? new Date(v.fechaVenta).getTime() : NaN;
            return !isNaN(t) && t <= maxEndMs;
          });
          prefetchedComprasRange = fetched.compras.filter((c) => {
            const t = c.fechaCompra ? new Date(c.fechaCompra).getTime() : NaN;
            return !isNaN(t) && t <= maxEndMs;
          });
          let earliestMs = Infinity;
          for (const v of prefetchedVentasRange) {
            const t = new Date(v.fechaVenta).getTime();
            if (!isNaN(t) && t < earliestMs) earliestMs = t;
          }
          for (const c of prefetchedComprasRange) {
            const t = new Date(c.fechaCompra).getTime();
            if (!isNaN(t) && t < earliestMs) earliestMs = t;
          }
          startIso = isFinite(earliestMs)
            ? getColombiaDateISO(earliestMs)
            : addDaysColombiaISO(endIso, -6);
        }
        const safeStartIso = startIso <= endIso ? startIso : endIso;
        const safeEndIso = startIso <= endIso ? endIso : startIso;
        buildCustomSpanBuckets(safeStartIso, safeEndIso);
      } else {
        const chartYear = (periodo === 'ano_anterior' || periodo === 'año anterior' || periodo === 'ano anterior')
          ? (year - 1)
          : year;
        for (let m = 1; m <= 12; m++) {
          const { startMs, endMs } = monthRangeMs(chartYear, m);
          buckets.push({ mes: mesesNombres[m - 1], startMs, endMs, ventas: 0, compras: 0 });
        }
      }

      if (buckets.length === 0) return [];

      let ventasRange = prefetchedVentasRange;
      let comprasRange = prefetchedComprasRange;
      if (ventasRange === null || comprasRange === null) {
        const rangeStart = new Date(buckets[0].startMs);
        const rangeEnd = new Date(buckets[buckets.length - 1].endMs);
        const fetched = await fetchRangeRecords(rangeStart, rangeEnd);
        ventasRange = fetched.ventas;
        comprasRange = fetched.compras;
      }

      const lastIdx = buckets.length - 1;
      const matchesBucket = (ts, b, idx) => (
        exclusiveUpperBounds && idx < lastIdx
          ? (ts >= b.startMs && ts < b.endMs)
          : (ts >= b.startMs && ts <= b.endMs)
      );

      for (const v of ventasRange) {
        if (!v.fechaVenta) continue;
        const ts = new Date(v.fechaVenta).getTime();
        if (isNaN(ts)) continue;
        const monto = getSaleNetAmount(v, refundMap);
        for (let idx = 0; idx < buckets.length; idx++) {
          if (matchesBucket(ts, buckets[idx], idx)) {
            buckets[idx].ventas += monto;
            break;
          }
        }
      }

      for (const c of comprasRange) {
        if (!c.fechaCompra) continue;
        const ts = new Date(c.fechaCompra).getTime();
        if (isNaN(ts)) continue;
        const monto = getPurchaseNetAmount(c);
        for (let idx = 0; idx < buckets.length; idx++) {
          if (matchesBucket(ts, buckets[idx], idx)) {
            buckets[idx].compras += monto;
            break;
          }
        }
      }

      return buckets.map(b => ({
        mes: b.mes,
        ventas: Math.round(b.ventas),
        compras: Math.round(b.compras)
      }));
    } catch (error) {
      console.error('Error in getVentasChart:', error);
      return [];
    }
  }

  static async getProductosPopulares(filtro = {}) {
    try {
      const { startDate, endDate } = parseDateRange(filtro);

      const dateClauses = [];
      const replacements = {};
      if (startDate instanceof Date && !isNaN(startDate.getTime())) {
        dateClauses.push('AND v.fechaVenta >= :startDate');
        replacements.startDate = startDate;
      }
      if (endDate instanceof Date && !isNaN(endDate.getTime())) {
        dateClauses.push('AND v.fechaVenta < :endDateExclusive');
        replacements.endDateExclusive = new Date(endDate.getTime() + 1);
      }
      const dateFilter = dateClauses.join(' ');

      // Consultar los detalles de venta reales uniendo con venta, producto y variante
      const [rows] = await sequelize.query(`
        SELECT dv.idDetalleVenta, dv.idVenta, dv.idVariante, dv.observaciones, dv.cantidad, dv.precioUnitario, dv.subtotal,
               p.nombre as productoNombre, p.precio as productoPrecio,
               var.nombre as varNombre, var.precio as varPrecio,
               v.fechaVenta, v.tipoVenta, v.origen, v.estadoEntrega, v.estadoAprobacion,
               v.observaciones as ventaObservaciones
        FROM detalleventaproducto dv
        INNER JOIN venta v ON dv.idVenta = v.idVenta
        LEFT JOIN variante var ON dv.idVariante = var.idVariante
        LEFT JOIN producto p ON var.idProducto = p.idProducto
        WHERE v.estadoEntrega NOT IN ('CANCELADO', 'RECHAZADO')
          AND (v.estadoAprobacion IS NULL OR v.estadoAprobacion NOT IN ('PENDIENTE', 'RECHAZADO'))
          AND (v.observaciones IS NULL OR (
            v.observaciones NOT LIKE '%"esDevolucion":true%'
            AND v.observaciones NOT LIKE '%"wompiAbandonada":true%'
          ))
        ${dateFilter}
      `, { replacements }).catch(() => [[]]);

      if (!rows || rows.length === 0) {
        return [];
      }

      const productCounts = {};
      const itemsByVenta = new Map();
      const validVentaIdsSet = new Set();

      rows.forEach(r => {
        // Excluir intenciones Wompi no pagadas, canceladas, rechazadas o devoluciones con la misma regla de getStats
        if (
          !isValidCompletedOrApprovedSale({
            idVenta: r.idVenta,
            tipoVenta: r.tipoVenta,
            origen: r.origen,
            estadoEntrega: r.estadoEntrega,
            estadoAprobacion: r.estadoAprobacion,
            observaciones: r.ventaObservaciones
          })
        ) {
          return;
        }

        const vid = Number(r.idVenta || 0);
        if (vid) validVentaIdsSet.add(vid);

        // Ignorar referencias al marcador de sistema (variante/producto 0)
        const isSistema = Number(r.idVariante) === 0 ||
          String(r.productoNombre || '').startsWith('__SISTEMA') ||
          String(r.varNombre || '').startsWith('__SISTEMA');
        const realProdName = !isSistema && r.productoNombre && !String(r.productoNombre).startsWith('__SISTEMA') ? r.productoNombre : null;
        const realVarName = !isSistema && r.varNombre && !String(r.varNombre).startsWith('__SISTEMA') ? r.varNombre : null;

        // Priorizar el nombre real del producto en base de datos
        let pName = realProdName || realVarName || null;
        let unitPrice = parseFloat(r.precioUnitario) || (!isSistema ? (parseFloat(r.varPrecio) || parseFloat(r.productoPrecio)) : 0) || 0;

        // Si no tiene nombre por join (o producto fue eliminado), verificar observaciones JSON o texto
        if (r.observaciones) {
          try {
            if (typeof r.observaciones === 'string' && r.observaciones.startsWith('{')) {
              const parsed = JSON.parse(r.observaciones);
              pName = parsed.nombre || parsed.nombreProducto || pName;
              if (parsed.precio && !unitPrice) {
                unitPrice = parseFloat(parsed.precio) || 0;
              }
            } else if (!pName && typeof r.observaciones === 'string' && r.observaciones.trim()) {
              pName = r.observaciones.split('—')[0].trim();
            }
          } catch (e) {}
        }

        const nombreLimpio = cleanPopularProductName(pName);
        if (!nombreLimpio) return;

        const qty = parseInt(r.cantidad, 10) || 1;
        let subtotal = parseFloat(r.subtotal) || 0;
        if (subtotal <= 0 && unitPrice > 0) {
          subtotal = unitPrice * qty;
        } else if (subtotal > 0 && unitPrice <= 0) {
          unitPrice = Math.round(subtotal / qty);
        }

        const key = normalizeProductKey(nombreLimpio);
        if (!productCounts[key]) {
          productCounts[key] = {
            nombre: nombreLimpio,
            cantidadBruta: 0,
            cantidadDevuelta: 0,
            ingresosBrutos: 0,
            montoReembolsado: 0,
            unitPrice
          };
        }
        productCounts[key].cantidadBruta += qty;
        productCounts[key].ingresosBrutos += subtotal;
        if (!productCounts[key].unitPrice && unitPrice > 0) {
          productCounts[key].unitPrice = unitPrice;
        }

        if (vid) {
          if (!itemsByVenta.has(vid)) itemsByVenta.set(vid, []);
          itemsByVenta.get(vid).push({
            idDetalleVenta: r.idDetalleVenta ? Number(r.idDetalleVenta) : null,
            idVariante: r.idVariante ? Number(r.idVariante) : null,
            key,
            nombreLimpio,
            unitPrice
          });
        }
      });

      // Descontar devoluciones confirmadas (APROBADA / COMPLETADA) igual que VentasReportesView
      const validVentaIds = Array.from(validVentaIdsSet);
      if (validVentaIds.length > 0 && Devolucion && typeof Devolucion.findAll === 'function') {
        const devRows = await Devolucion.findAll({
          where: {
            idVenta: { [Op.in]: validVentaIds },
            estado: { [Op.in]: ['APROBADA', 'COMPLETADA'] }
          },
          attributes: ['idVenta', 'tipoResolucion', 'valorDevuelto', 'productosDevueltos', 'estado', 'estadoReembolso'],
          raw: true
        }).catch(() => []);

        for (const dev of (devRows || [])) {
          const vid = Number(dev?.idVenta || 0);
          const saleItems = itemsByVenta.get(vid) || [];
          let devItems = [];
          if (dev?.productosDevueltos) {
            try {
              const parsed = typeof dev.productosDevueltos === 'string'
                ? JSON.parse(dev.productosDevueltos)
                : dev.productosDevueltos;
              if (Array.isArray(parsed)) devItems = parsed;
            } catch (_) {
              devItems = [];
            }
          }
          if (devItems.length === 0) continue;

          const estReemb = String(dev.estadoReembolso || '').toUpperCase().trim();
          const devIsMoney = String(dev.tipoResolucion || '').toLowerCase().includes('dinero') && estReemb !== 'NO_VALIDO';
          const rawValorDevuelto = devIsMoney ? Math.max(0, parseFloat(dev.valorDevuelto || 0)) : 0;

          const resolved = devItems.map((di) => {
            const cleanDiName = cleanPopularProductName(di?.nombre || di?.nombreProducto || '');
            const diKey = cleanDiName ? normalizeProductKey(cleanDiName) : '';
            const matched = saleItems.find(
              (si) =>
                (di?.idDetalleVenta && si.idDetalleVenta && Number(di.idDetalleVenta) === si.idDetalleVenta) ||
                (di?.idVariante && si.idVariante && Number(di.idVariante) === si.idVariante) ||
                (diKey && si.key === diKey)
            );
            const targetKey = matched?.key || diKey;
            const qty = Math.max(0, parseInt(di?.cantidad, 10) || 0);
            const unitPrice = parseFloat(di?.precioUnitario || matched?.unitPrice || 0) || 0;
            const rawSub = parseFloat(di?.subtotal || 0) || (qty * unitPrice);
            return { key: targetKey, qty, rawSub };
          }).filter((ri) => ri.key && ri.qty > 0 && productCounts[ri.key]);

          const totalRawSub = resolved.reduce((s, x) => s + x.rawSub, 0);
          const totalRawQty = resolved.reduce((s, x) => s + x.qty, 0);
          let remainingRefund = rawValorDevuelto;

          resolved.forEach((ri, idx) => {
            let allocatedMoney = 0;
            if (rawValorDevuelto > 0) {
              if (idx === resolved.length - 1) {
                allocatedMoney = Math.max(0, remainingRefund);
              } else if (totalRawSub > 0) {
                allocatedMoney = Math.round((ri.rawSub / totalRawSub) * rawValorDevuelto);
              } else if (totalRawQty > 0) {
                allocatedMoney = Math.round((ri.qty / totalRawQty) * rawValorDevuelto);
              }
              remainingRefund = Math.max(0, remainingRefund - allocatedMoney);
            }
            productCounts[ri.key].cantidadDevuelta += ri.qty;
            productCounts[ri.key].montoReembolsado += allocatedMoney;
          });
        }
      }

      const netList = Object.values(productCounts)
        .map((p) => {
          const ventasNetas = Math.max(0, p.cantidadBruta - p.cantidadDevuelta);
          const ingresosBrutos = Math.round(p.ingresosBrutos);
          const montoReembolsado = Math.min(ingresosBrutos, Math.round(p.montoReembolsado));
          const ingresosNetos = Math.max(0, ingresosBrutos - montoReembolsado);
          const precioUnitario = p.cantidadBruta > 0 && ingresosBrutos > 0
            ? Math.round(ingresosBrutos / p.cantidadBruta)
            : (p.unitPrice || 0);
          return {
            nombre: p.nombre,
            ventas: ventasNetas,
            ingresos: ingresosNetos,
            precioUnitario
          };
        })
        .filter((p) => p.ventas > 0);

      const totalGlobalUnidades = netList.reduce((acc, p) => acc + p.ventas, 0);
      const totalGlobalIngresos = netList.reduce((acc, p) => acc + p.ingresos, 0);

      const sorted = netList
        .sort((a, b) => b.ventas - a.ventas || b.ingresos - a.ingresos)
        .slice(0, 5);

      return sorted.map((p, i) => {
        const porcentajeUnidades = totalGlobalUnidades > 0
          ? Math.round((p.ventas / totalGlobalUnidades) * 1000) / 10
          : 0;
        const porcentajeIngresos = totalGlobalIngresos > 0
          ? Math.round((p.ingresos / totalGlobalIngresos) * 1000) / 10
          : 0;

        return {
          id: i + 1,
          nombre: p.nombre,
          ventas: p.ventas,
          ingresos: p.ingresos,
          precioUnitario: p.precioUnitario,
          porcentaje: porcentajeUnidades,
          porcentajeIngresos
        };
      });
    } catch (error) {
      console.error('Error in getProductosPopulares:', error);
      return [];
    }
  }

  static async getProductosFavoritos(filtro = {}) {
    try {
      const { startDate, endDate } = parseDateRange(filtro);
      const whereVentas = {
        estadoEntrega: { [Op.notIn]: ['CANCELADO', 'RECHAZADO'] }
      };
      const fechaCond = buildDateRangeWhere(startDate, endDate, Op);
      if (fechaCond) {
        whereVentas.fechaVenta = fechaCond;
      }

      const [resenasRaw, ventasRaw, productosCatalogo] = await Promise.all([
        Resena.findAll({
          where: { estado: 1 },
          attributes: ['idProducto', 'puntuacion', 'idUsuario'],
          raw: true
        }).catch(() => []),
        Venta.findAll({
          where: whereVentas,
          attributes: ['idVenta', 'idCliente', 'tipoVenta', 'origen', 'estadoEntrega', 'estadoAprobacion', 'observaciones'],
          include: [
            {
              model: DetalleVentaProducto,
              as: 'detalles',
              separate: true,
              attributes: ['cantidad', 'idVariante'],
              include: [
                {
                  model: Variante,
                  as: 'variante',
                  attributes: ['idProducto']
                }
              ]
            }
          ]
        }).catch(() => []),
        Product.findAll({
          where: { eliminado: 0 },
          attributes: ['idProducto', 'nombre', 'precio', 'imagen', 'categoria'],
          raw: true
        }).catch(() => [])
      ]);

      const prodMap = new Map();
      for (const p of productosCatalogo) {
        prodMap.set(Number(p.idProducto), p);
      }

      const agg = new Map();
      const ensureEntry = (idProducto) => {
        const pid = Number(idProducto);
        if (!pid || !prodMap.has(pid)) return null;
        if (!agg.has(pid)) {
          const meta = prodMap.get(pid);
          agg.set(pid, {
            idProducto: pid,
            nombre: meta.nombre,
            categoria: meta.categoria || '',
            imagen: meta.imagen || null,
            precio: Number(meta.precio || 0),
            sumaRating: 0,
            totalResenas: 0,
            clientesSet: new Set(),
            pedidos: 0,
            unidades: 0
          });
        }
        return agg.get(pid);
      };

      for (const r of resenasRaw) {
        const entry = ensureEntry(r.idProducto);
        if (!entry) continue;
        const pts = Number(r.puntuacion || 0);
        if (pts > 0) {
          entry.sumaRating += pts;
          entry.totalResenas += 1;
        }
      }

      const ventasValidas = ventasRaw.filter(isValidCompletedOrApprovedSale);
      for (const v of ventasValidas) {
        const clientKey = v.idCliente ? `c:${v.idCliente}` : `v:${v.idVenta}`;
        const seenInOrder = new Set();
        for (const d of (v.detalles || [])) {
          const pid = Number(d.variante?.idProducto || 0);
          const entry = ensureEntry(pid);
          if (!entry) continue;
          entry.unidades += Number(d.cantidad || 1);
          entry.clientesSet.add(clientKey);
          if (!seenInOrder.has(pid)) {
            entry.pedidos += 1;
            seenInOrder.add(pid);
          }
        }
      }

      const ranked = Array.from(agg.values())
        .filter((e) => e.totalResenas > 0 || e.clientesSet.size > 0)
        .map((e) => {
          const promedioCalificacion = e.totalResenas > 0
            ? Math.round((e.sumaRating / e.totalResenas) * 10) / 10
            : 0;
          const clientesUnicos = e.clientesSet.size;
          const ratingScore = e.totalResenas > 0
            ? promedioCalificacion * (1 + Math.log10(1 + e.totalResenas)) * 12
            : 0;
          const preferenceScore = ratingScore + (clientesUnicos * 3) + (e.pedidos * 0.5);
          return {
            idProducto: e.idProducto,
            nombre: e.nombre,
            categoria: e.categoria,
            imagen: e.imagen,
            precio: e.precio,
            promedioCalificacion,
            totalResenas: e.totalResenas,
            clientesUnicos,
            pedidos: e.pedidos,
            unidades: e.unidades,
            score: preferenceScore
          };
        })
        .sort((a, b) => b.score - a.score || b.promedioCalificacion - a.promedioCalificacion || b.clientesUnicos - a.clientesUnicos)
        .slice(0, 5);

      const maxScore = ranked[0]?.score || 1;
      return ranked.map((item, idx) => ({
        id: idx + 1,
        idProducto: item.idProducto,
        nombre: item.nombre,
        categoria: item.categoria,
        imagen: item.imagen,
        precio: item.precio,
        promedioCalificacion: item.promedioCalificacion,
        totalResenas: item.totalResenas,
        clientesUnicos: item.clientesUnicos,
        pedidos: item.pedidos,
        unidades: item.unidades,
        porcentajeFavorito: Math.min(100, Math.round((item.score / maxScore) * 100))
      }));
    } catch (error) {
      console.error('Error in getProductosFavoritos:', error);
      return [];
    }
  }

  static async getAlertasStock() {
    try {
      await ensureZanahoriaInsumoRealOnce();
      const criticos = await this._getInsumosStockCritico(getColombiaDateISO());
      return criticos.slice(0, 8);
    } catch (error) {
      console.error('Error in getAlertasStock:', error);
      return [];
    }
  }

  static async getVentasRecientes(filtro = {}) {
    try {
      const VentaService = require('./ventaService');
      const { Venta, Cliente, User, DetalleVentaProducto } = require('../../persistence/models');
      const andClauses = [
        ...VentaService.buildExcludeUnpaidWompiClauses(Op),
        {
          [Op.or]: [
            { estadoAprobacion: null },
            { estadoAprobacion: { [Op.ne]: 'RECHAZADO' } }
          ]
        },
        {
          [Op.or]: [
            { observaciones: null },
            { observaciones: { [Op.notLike]: '%"esDevolucion":true%' } }
          ]
        }
      ];
      const where = {
        estadoEntrega: {
          [Op.notIn]: ['LISTO', 'ENTREGADO', 'CANCELADO', 'EN_CAMINO', 'RECHAZADO']
        },
        [Op.and]: andClauses
      };
      // Operación en tiempo real: no filtrar comandas activas por períodos históricos del dashboard
      // a menos que el llamador pida explícitamente respectDateRange=true.
      if (filtro && (filtro.respectDateRange === true || filtro.respectDateRange === 'true')) {
        const { startDate, endDate } = parseDateRange(filtro);
        const fechaCond = buildDateRangeWhere(startDate, endDate, Op);
        if (fechaCond) {
          where.fechaVenta = fechaCond;
        }
      }

      const ventas = await Venta.findAll({
        where,
        include: [
          {
            model: Cliente,
            as: 'cliente',
            include: [{ model: User, as: 'usuario', attributes: ['idUsuario', 'nombre', 'apellidos'] }]
          },
          { model: User, as: 'usuario', attributes: ['idUsuario', 'nombre', 'apellidos'] },
          { model: DetalleVentaProducto, as: 'detalles' }
        ],
        order: [['idVenta', 'DESC']],
        limit: 20
      });

      return ventas
        .filter((v) => {
          if (VentaService.isUnpaidWompiIntention(v)) return false;
          const aprob = String(v?.estadoAprobacion || '').toUpperCase().trim();
          if (aprob === 'RECHAZADO') return false;
          const obs = parseObsJsonSafe(v?.observaciones);
          if (obs.esDevolucion === true || obs.wompiAbandonada === true) return false;
          return true;
        })
        .map(v => VentaService.formatVenta(v));
    } catch (error) {
      console.error('Error in getVentasRecientes:', error);
      return [];
    }
  }

  static async getComentariosObservaciones(filtro = {}) {
    try {
      const ResenaService = require('./resenaService');
      const VentaService = require('./ventaService');
      const { Venta, Cliente, User, DetalleVentaProducto } = require('../../persistence/models');
      const { startDate, endDate } = parseDateRange(filtro);

      const whereVentas = {
        estadoEntrega: { [Op.notIn]: ['CANCELADO', 'RECHAZADO'] },
        [Op.and]: [
          ...VentaService.buildExcludeUnpaidWompiClauses(Op),
          {
            [Op.or]: [
              { estadoAprobacion: null },
              { estadoAprobacion: { [Op.ne]: 'RECHAZADO' } }
            ]
          },
          {
            [Op.or]: [
              { observaciones: null },
              { observaciones: { [Op.notLike]: '%"esDevolucion":true%' } }
            ]
          }
        ]
      };
      const fechaCond = buildDateRangeWhere(startDate, endDate, Op);
      if (fechaCond) {
        whereVentas.fechaVenta = fechaCond;
      }

      const [resenasData, ventasRaw] = await Promise.all([
        ResenaService.getRecientes(20).catch(() => ({ promedioGlobal: 0, total: 0, resenas: [] })),
        Venta.findAll({
          where: whereVentas,
          include: [
            {
              model: Cliente,
              as: 'cliente',
              include: [{ model: User, as: 'usuario', attributes: ['idUsuario', 'nombre', 'apellidos'] }]
            },
            { model: User, as: 'usuario', attributes: ['idUsuario', 'nombre', 'apellidos'] },
            { model: DetalleVentaProducto, as: 'detalles' }
          ],
          order: [['idVenta', 'DESC']],
          limit: 80
        }).catch(() => [])
      ]);

      const ventas = (Array.isArray(ventasRaw) ? ventasRaw : []).filter((v) => {
        if (VentaService.isUnpaidWompiIntention(v)) return false;
        const entrega = String(v?.estadoEntrega || '').toUpperCase().trim();
        if (entrega === 'CANCELADO' || entrega === 'RECHAZADO') return false;
        const aprob = String(v?.estadoAprobacion || '').toUpperCase().trim();
        if (aprob === 'RECHAZADO') return false;
        const obs = parseObsJsonSafe(v?.observaciones);
        if (obs.esDevolucion === true || obs.wompiAbandonada === true) return false;
        return true;
      });

      const isTrivialObservation = (raw) => {
        const clean = String(raw || '').trim();
        if (!clean || clean.length < 3) return true;
        if (clean.startsWith('{') || clean.startsWith('[')) return true;
        const lower = clean.toLowerCase();
        return (
          lower === 'n/a' ||
          lower === 'na' ||
          lower === 'ninguna' ||
          lower === 'ninguno' ||
          lower === 'sin observaciones' ||
          lower === 'sin notas' ||
          lower === 'ninguna observacion' ||
          lower === 'ninguna observación' ||
          lower === 'prueba' ||
          lower === 'test' ||
          lower.startsWith('qa_') ||
          lower.includes('prueba automatizada')
        );
      };

      const observaciones = [];
      for (const v of ventas) {
        const formatted = VentaService.formatVenta(v);
        const parts = [];
        const seen = new Set();

        const pushPart = (val) => {
          const clean = String(val || '').trim();
          if (isTrivialObservation(clean)) return;
          const key = clean.toLowerCase();
          if (seen.has(key)) return;
          seen.add(key);
          parts.push(clean);
        };

        pushPart(formatted.especificaciones);
        pushPart(formatted.observacionCocina);

        if (Array.isArray(formatted.productos)) {
          for (const item of formatted.productos) {
            const itemNote = String(item?.observaciones || item?.observacion || item?.nota || '').trim();
            const itemNameLower = String(item?.nombre || item?.nombreProducto || '').trim().toLowerCase();
            if (itemNote && itemNote.toLowerCase() !== itemNameLower) {
              pushPart(itemNote);
            }
          }
        }

        if (parts.length > 0) {
          observaciones.push({
            id: formatted.id || formatted.idVenta,
            codigo: formatted.codigoPedido || formatted.numeroVenta || `#${String(formatted.id || '').padStart(4, '0')}`,
            cliente: formatted.clienteNombre || formatted.cliente || 'Cliente General',
            origen: formatted.origenNombre || (formatted.tipoEntrega === 'Domicilio' ? 'Venta Online' : 'Punto Físico'),
            nota: parts.join(' · '),
            fecha: formatted.fechaFormatted || (formatted.fecha ? formatColombiaDateES(formatted.fecha) : ''),
            estado: formatted.estado || ''
          });
          if (observaciones.length >= 15) break;
        }
      }

      return {
        promedioGlobal: Number(resenasData?.promedioGlobal || 0),
        totalResenas: Number(resenasData?.total || 0),
        resenas: Array.isArray(resenasData?.resenas) ? resenasData.resenas : [],
        observaciones
      };
    } catch (error) {
      console.error('Error in getComentariosObservaciones:', error);
      return {
        promedioGlobal: 0,
        totalResenas: 0,
        resenas: [],
        observaciones: []
      };
    }
  }

  static async getDevolucionesPendientes() {
    try {
      await ensureDevolucionSchemaOnce();
      await ensureValidationPendingDevolucionOnce();
      const rows = await Devolucion.findAll({
        where: {
          estado: { [Op.like]: '%PENDIENTE%' }
        },
        attributes: [
          'idDevolucion',
          'idVenta',
          'idCliente',
          'motivo',
          'tipoResolucion',
          'productosDevueltos',
          'valorDevuelto',
          'descripcion',
          'fecha',
          'estado'
        ],
        include: [
          {
            model: Cliente,
            as: 'cliente',
            attributes: ['idCliente', 'idUsuario'],
            required: false,
            include: [
              {
                model: User,
                as: 'usuario',
                attributes: ['idUsuario', 'nombre', 'apellidos'],
                required: false
              }
            ]
          },
          {
            model: Venta,
            as: 'venta',
            attributes: ['idVenta', 'observaciones', 'tipoVenta', 'total'],
            required: false,
            include: [
              {
                model: Cliente,
                as: 'cliente',
                attributes: ['idCliente', 'idUsuario'],
                required: false,
                include: [
                  {
                    model: User,
                    as: 'usuario',
                    attributes: ['idUsuario', 'nombre', 'apellidos'],
                    required: false
                  }
                ]
              },
              {
                model: User,
                as: 'usuario',
                attributes: ['idUsuario', 'nombre', 'apellidos'],
                required: false
              }
            ]
          }
        ],
        order: [['fecha', 'DESC'], ['idDevolucion', 'DESC']],
        limit: 20
      });

      return (rows || []).map((row) => {
        const plain = typeof row.get === 'function' ? row.get({ plain: true }) : row;

        let obsClienteNombre = '';
        if (plain.venta?.observaciones) {
          try {
            const parsedObs = typeof plain.venta.observaciones === 'string'
              ? JSON.parse(plain.venta.observaciones)
              : plain.venta.observaciones;
            if (parsedObs && typeof parsedObs === 'object' && parsedObs.clienteNombre) {
              obsClienteNombre = String(parsedObs.clienteNombre).trim();
            }
          } catch (_) {
            // observaciones en texto plano
          }
        }

        const userObj =
          plain.cliente?.usuario ||
          plain.venta?.cliente?.usuario ||
          plain.venta?.usuario ||
          null;
        const nombreDesdeUsuario = userObj
          ? `${userObj.nombre || ''} ${userObj.apellidos || ''}`.trim()
          : '';
        const clienteNombre = obsClienteNombre || nombreDesdeUsuario || 'Cliente General';

        let productos = [];
        if (plain.productosDevueltos) {
          try {
            const parsed = typeof plain.productosDevueltos === 'string'
              ? JSON.parse(plain.productosDevueltos)
              : plain.productosDevueltos;
            if (Array.isArray(parsed)) productos = parsed;
          } catch (_) {
            productos = [];
          }
        }

        const cantidadProductos = productos.reduce((acc, p) => acc + Math.max(1, Number(p?.cantidad || 1)), 0);
        let productosResumen = '';
        if (productos.length > 0) {
          const first = productos[0];
          const firstName = String(first?.nombre || first?.nombreProducto || 'Producto').trim();
          const firstQty = Math.max(1, Number(first?.cantidad || 1));
          productosResumen = productos.length > 1
            ? `${firstName} (x${firstQty}) +${productos.length - 1} más`
            : `${firstName} (x${firstQty})`;
        }

        const idDev = plain.idDevolucion;
        const idVen = plain.idVenta;

        return {
          id: idDev,
          idDevolucion: idDev,
          codigoDevolucion: `DEV-${String(idDev || 0).padStart(4, '0')}`,
          idVenta: idVen,
          codigoVenta: idVen ? `VEN-${String(idVen).padStart(4, '0')}` : '',
          clienteNombre,
          motivo: plain.motivo || 'Sin motivo especificado',
          tipoResolucion: plain.tipoResolucion || 'Cambio de producto',
          valorDevuelto: Number(plain.valorDevuelto || 0),
          descripcion: plain.descripcion || '',
          fecha: plain.fecha,
          fechaFormatted: plain.fecha ? formatColombiaDateES(plain.fecha) : '',
          estado: 'PENDIENTE',
          cantidadProductos,
          productosResumen
        };
      });
    } catch (error) {
      console.error('Error in getDevolucionesPendientes:', error);
      return [];
    }
  }
}

DashboardService._helpers = {
  parseDateRange,
  buildDateRangeWhere,
  isValidCompletedOrApprovedSale,
  isValidPurchaseForDashboard,
  getPurchaseNetAmount,
  isOnlineOrDomicilioSale,
  normalizeProductKey,
  cleanPopularProductName
};

module.exports = DashboardService;
