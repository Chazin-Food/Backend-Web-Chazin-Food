'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');

const DashboardService = require('../src/application/services/dashboardService');
const { getColombiaPeriodRange } = require('../src/infrastructure/utils/colombiaDateUtils');
const models = require('../src/persistence/models');

test('getColombiaPeriodRange intercambia fechas invertidas y etiqueta año pasado correctamente', () => {
  const inverted = getColombiaPeriodRange('personalizado', {
    startDate: '2026-05-20',
    endDate: '2026-05-10',
    now: new Date('2026-06-01T15:00:00.000Z')
  });
  assert.equal(inverted.periodo, 'personalizado');
  assert.equal(inverted.start.toISOString(), '2026-05-10T05:00:00.000Z');
  assert.equal(inverted.end.toISOString(), '2026-05-21T04:59:59.999Z');

  const pastYear = getColombiaPeriodRange('este_ano', {
    year: 2025,
    now: new Date('2026-06-01T15:00:00.000Z')
  });
  assert.equal(pastYear.labelVariacion, 'vs 2024');
  assert.equal(pastYear.start.toISOString(), '2025-01-01T05:00:00.000Z');
  assert.equal(pastYear.end.toISOString(), '2026-01-01T04:59:59.999Z');
});

test('DashboardService.getStats y getVentasChart excluyen intenciones Wompi no pagadas, cuadran canalesPedidos y descuentan DEVUELTA_PARCIAL en compras', async (t) => {
  const origVentaFindAll = models.Venta.findAll;
  const origDevFindAll = models.Devolucion.findAll;
  const origCompraFindAll = models.Compra.findAll;
  const origClienteFindAll = models.Cliente.findAll;
  const origUserCount = models.User.count;
  const origProdCount = models.Product.count;
  const origCriticos = DashboardService._getInsumosStockCritico;

  const mockVentas = [
    // Venta POS válida ($60.000)
    {
      idVenta: 1,
      idCliente: 10,
      fechaVenta: '2026-05-10T16:00:00.000Z',
      total: 60000,
      tipoVenta: 'PUNTO_DE_VENTA',
      origen: 'PUNTO_FISICO',
      estadoEntrega: 'ENTREGADO',
      estadoAprobacion: 'APROBADO',
      observaciones: JSON.stringify({ tipoEntrega: 'En Mesa' })
    },
    // Venta Online válida ($100.000, tendrá reembolso de $25.000 -> neto $75.000)
    {
      idVenta: 2,
      idCliente: 11,
      fechaVenta: '2026-05-11T18:00:00.000Z',
      total: 100000,
      tipoVenta: 'DOMICILIO',
      origen: 'ONLINE',
      estadoEntrega: 'ENTREGADO',
      estadoAprobacion: 'APROBADO',
      observaciones: JSON.stringify({ wompiTransactionId: 'TX-OK-2', tipoEntrega: 'Domicilio' })
    },
    // Intención Wompi NO pagada con estadoAprobacion NULL y entrega PENDIENTE -> DEBE EXCLUIRSE
    {
      idVenta: 3,
      idCliente: 12,
      fechaVenta: '2026-05-11T19:00:00.000Z',
      total: 85000,
      tipoVenta: 'DOMICILIO',
      origen: 'ONLINE',
      estadoEntrega: 'PENDIENTE',
      estadoAprobacion: null,
      observaciones: JSON.stringify({ wompiReference: 'REF-UNPAID-3', esIntencionWompi: true })
    },
    // Venta de devolución -> DEBE EXCLUIRSE
    {
      idVenta: 4,
      idCliente: 11,
      fechaVenta: '2026-05-12T15:00:00.000Z',
      total: 25000,
      tipoVenta: 'PUNTO_DE_VENTA',
      origen: 'PUNTO_FISICO',
      estadoEntrega: 'ENTREGADO',
      estadoAprobacion: 'APROBADO',
      observaciones: JSON.stringify({ esDevolucion: true })
    }
  ];

  const mockCompras = [
    // Compra recibida normal ($40.000)
    {
      fechaCompra: '2026-05-10T14:00:00.000Z',
      total: 40000,
      subtotal: 40000,
      estado: 'RECIBIDA',
      detallesCancelacion: null
    },
    // Compra con estado NULL (legacy válida, $10.000)
    {
      fechaCompra: '2026-05-11T14:00:00.000Z',
      total: 10000,
      subtotal: 10000,
      estado: null,
      detallesCancelacion: null
    },
    // Compra DEVUELTA_PARCIAL ($50.000 - $20.000 reembolsados = $30.000 neto)
    {
      fechaCompra: '2026-05-11T16:00:00.000Z',
      total: 50000,
      subtotal: 50000,
      estado: 'DEVUELTA_PARCIAL',
      detallesCancelacion: JSON.stringify({ estadoDinero: 'REEMBOLSADO', montoReembolsado: 20000 })
    },
    // Compra ANULADA -> DEBE EXCLUIRSE
    {
      fechaCompra: '2026-05-11T17:00:00.000Z',
      total: 99000,
      subtotal: 99000,
      estado: 'ANULADA',
      detallesCancelacion: null
    },
    // Compra CANCELADA -> DEBE EXCLUIRSE
    {
      fechaCompra: '2026-05-12T17:00:00.000Z',
      total: 88000,
      subtotal: 88000,
      estado: 'CANCELADA',
      detallesCancelacion: null
    }
  ];

  models.Venta.findAll = async () => mockVentas;
  models.Devolucion.findAll = async () => [
    { idDevolucion: 10, idVenta: 2, tipoResolucion: 'Devolución de dinero', valorDevuelto: 25000, estado: 'COMPLETADA' }
  ];
  models.Compra.findAll = async () => mockCompras;
  models.Cliente.findAll = async () => [];
  models.User.count = async () => 2;
  models.Product.count = async () => 10;
  DashboardService._getInsumosStockCritico = async () => [];

  t.after(() => {
    models.Venta.findAll = origVentaFindAll;
    models.Devolucion.findAll = origDevFindAll;
    models.Compra.findAll = origCompraFindAll;
    models.Cliente.findAll = origClienteFindAll;
    models.User.count = origUserCount;
    models.Product.count = origProdCount;
    DashboardService._getInsumosStockCritico = origCriticos;
  });

  const filter = { periodo: 'personalizado', startDate: '2026-05-10', endDate: '2026-05-12' };
  const stats = await DashboardService.getStats(filter);

  // Solo ventas 1 ($60k) y 2 ($100k - $25k = $75k) => $135k neto, 2 pedidos
  assert.equal(stats.pedidosTotal, 2);
  assert.equal(stats.ventasBrutasPeriodo, 160000);
  assert.equal(stats.reembolsosPeriodo, 25000);
  assert.equal(stats.ventasNetasPeriodo, 135000);
  assert.equal(stats.ventasTotal, 135000);

  // Compras: 40k + 10k + (50k - 20k) = 80k (excluye ANULADA y CANCELADA)
  assert.equal(stats.comprasPeriodo, 80000);
  assert.equal(stats.utilidadBrutaPeriodo, 55000);

  // Canales sobre todo el período
  assert.equal(stats.canalesPedidos.totalPedidos, 2);
  assert.equal(stats.canalesPedidos.puntoFisico.pedidos, 1);
  assert.equal(stats.canalesPedidos.puntoFisico.ingresos, 60000);
  assert.equal(stats.canalesPedidos.puntoFisico.porcentaje, 50);
  assert.equal(stats.canalesPedidos.onlineDomicilio.pedidos, 1);
  assert.equal(stats.canalesPedidos.onlineDomicilio.ingresos, 75000);
  assert.equal(stats.canalesPedidos.onlineDomicilio.porcentaje, 50);

  // Chart cuadra EXACTAMENTE con getStats (ventas = 135k, compras = 80k)
  const chart = await DashboardService.getVentasChart(filter);
  const sumChartVentas = chart.reduce((s, r) => s + r.ventas, 0);
  const sumChartCompras = chart.reduce((s, r) => s + r.compras, 0);
  assert.equal(sumChartVentas, stats.ventasNetasPeriodo);
  assert.equal(sumChartCompras, stats.comprasPeriodo);
});

test('Rango personalizado solo con endDate ("Hasta") cuadra entre getStats y getVentasChart y usa límite semiabierto [Op.lt]', async (t) => {
  const origVentaFindAll = models.Venta.findAll;
  const origDevFindAll = models.Devolucion.findAll;
  const origCompraFindAll = models.Compra.findAll;
  const origClienteFindAll = models.Cliente.findAll;
  const origUserCount = models.User.count;
  const origProdCount = models.Product.count;
  const origCriticos = DashboardService._getInsumosStockCritico;

  const capturedChartWheres = [];
  const mockVentas = [
    // Hace 15 días antes de endDate -> antes getVentasChart la recortaba a 7 días y no cuadraba con getStats
    {
      idVenta: 10,
      idCliente: 1,
      fechaVenta: '2026-04-20T16:00:00.000Z',
      total: 40000,
      tipoVenta: 'PUNTO_DE_VENTA',
      origen: 'PUNTO_FISICO',
      estadoEntrega: 'ENTREGADO',
      estadoAprobacion: 'APROBADO',
      observaciones: null
    },
    {
      idVenta: 11,
      idCliente: 2,
      fechaVenta: '2026-05-10T16:00:00.000Z',
      total: 60000,
      tipoVenta: 'PUNTO_DE_VENTA',
      origen: 'PUNTO_FISICO',
      estadoEntrega: 'ENTREGADO',
      estadoAprobacion: 'APROBADO',
      observaciones: null
    },
    // Posterior a endDate (2026-05-15) -> debe excluirse
    {
      idVenta: 12,
      idCliente: 3,
      fechaVenta: '2026-05-15T16:00:00.000Z',
      total: 999000,
      tipoVenta: 'PUNTO_DE_VENTA',
      origen: 'PUNTO_FISICO',
      estadoEntrega: 'ENTREGADO',
      estadoAprobacion: 'APROBADO',
      observaciones: null
    }
  ];

  models.Venta.findAll = async (opts = {}) => {
    if (opts.where && opts.where.fechaVenta) capturedChartWheres.push(opts.where.fechaVenta);
    return mockVentas;
  };
  models.Devolucion.findAll = async () => [];
  models.Compra.findAll = async () => [];
  models.Cliente.findAll = async () => [];
  models.User.count = async () => 1;
  models.Product.count = async () => 1;
  DashboardService._getInsumosStockCritico = async () => [];

  t.after(() => {
    models.Venta.findAll = origVentaFindAll;
    models.Devolucion.findAll = origDevFindAll;
    models.Compra.findAll = origCompraFindAll;
    models.Cliente.findAll = origClienteFindAll;
    models.User.count = origUserCount;
    models.Product.count = origProdCount;
    DashboardService._getInsumosStockCritico = origCriticos;
  });

  const filter = { periodo: 'personalizado', endDate: '2026-05-10' };
  const stats = await DashboardService.getStats(filter);
  const chart = await DashboardService.getVentasChart(filter);

  assert.equal(stats.ventasTotal, 100000);
  const sumChartVentas = chart.reduce((s, r) => s + r.ventas, 0);
  assert.equal(sumChartVentas, 100000);
  assert.ok(capturedChartWheres.length >= 1);
  assert.ok(capturedChartWheres[0][Op.lt] instanceof Date);
  assert.equal(capturedChartWheres[0][Op.lt].toISOString(), '2026-05-11T05:00:00.000Z');
});

test('getProductosPopulares soporta solo endDate, excluye Wompi impago, descuenta devoluciones, normaliza acentos/marca y calcula % por unidades', async (t) => {
  const origQuery = models.sequelize.query;
  const origDevFindAll = models.Devolucion.findAll;

  let capturedSql = '';
  let capturedReplacements = null;

  models.sequelize.query = async (sql, opts = {}) => {
    capturedSql = sql;
    capturedReplacements = opts.replacements || {};
    return [[
      // 6 unidades con acento
      {
        idDetalleVenta: 101,
        idVenta: 1,
        idVariante: 10,
        observaciones: null,
        cantidad: 6,
        precioUnitario: 20000,
        subtotal: 120000,
        productoNombre: 'Hamburguesa Clásica Corral',
        productoPrecio: 20000,
        varNombre: 'Clásica',
        varPrecio: 20000,
        fechaVenta: '2026-05-10T16:00:00.000Z',
        tipoVenta: 'PUNTO_DE_VENTA',
        origen: 'PUNTO_FISICO',
        estadoEntrega: 'ENTREGADO',
        estadoAprobacion: 'APROBADO',
        ventaObservaciones: null
      },
      // 4 unidades sin acento (debe fusionarse con la anterior -> 10 brutas)
      {
        idDetalleVenta: 102,
        idVenta: 2,
        idVariante: 10,
        observaciones: null,
        cantidad: 4,
        precioUnitario: 20000,
        subtotal: 80000,
        productoNombre: 'Hamburguesa Clasica Chazin - base',
        productoPrecio: 20000,
        varNombre: 'Clásica',
        varPrecio: 20000,
        fechaVenta: '2026-05-10T17:00:00.000Z',
        tipoVenta: 'PUNTO_DE_VENTA',
        origen: 'PUNTO_FISICO',
        estadoEntrega: 'ENTREGADO',
        estadoAprobacion: 'APROBADO',
        ventaObservaciones: null
      },
      // 2 unidades de otro producto (para validar porcentaje por unidades: 8 / (8+2) = 80%)
      {
        idDetalleVenta: 103,
        idVenta: 2,
        idVariante: 11,
        observaciones: null,
        cantidad: 2,
        precioUnitario: 50000,
        subtotal: 100000,
        productoNombre: 'Combo Pareja Chazin',
        productoPrecio: 50000,
        varNombre: 'Combo',
        varPrecio: 50000,
        fechaVenta: '2026-05-10T17:00:00.000Z',
        tipoVenta: 'PUNTO_DE_VENTA',
        origen: 'PUNTO_FISICO',
        estadoEntrega: 'ENTREGADO',
        estadoAprobacion: 'APROBADO',
        ventaObservaciones: null
      },
      // Intención Wompi NO pagada -> debe ignorarse
      {
        idDetalleVenta: 104,
        idVenta: 3,
        idVariante: 11,
        observaciones: null,
        cantidad: 50,
        precioUnitario: 50000,
        subtotal: 2500000,
        productoNombre: 'Combo Pareja Chazin',
        productoPrecio: 50000,
        varNombre: 'Combo',
        varPrecio: 50000,
        fechaVenta: '2026-05-10T18:00:00.000Z',
        tipoVenta: 'DOMICILIO',
        origen: 'ONLINE',
        estadoEntrega: 'PENDIENTE',
        estadoAprobacion: null,
        ventaObservaciones: JSON.stringify({ wompiReference: 'UNPAID-3' })
      }
    ]];
  };

  // Devolución aprobada de 2 hamburguesas con reembolso de $40.000 -> 10 - 2 = 8 netas, $200k - $40k = $160k neto
  models.Devolucion.findAll = async () => [
    {
      idVenta: 1,
      tipoResolucion: 'Devolución de dinero',
      valorDevuelto: 40000,
      estado: 'COMPLETADA',
      productosDevueltos: JSON.stringify([{ idDetalleVenta: 101, cantidad: 2, precioUnitario: 20000 }])
    }
  ];

  t.after(() => {
    models.sequelize.query = origQuery;
    models.Devolucion.findAll = origDevFindAll;
  });

  const populares = await DashboardService.getProductosPopulares({
    periodo: 'personalizado',
    endDate: '2026-05-10'
  });

  // Verifica que endDate-only generó filtro SQL con < :endDateExclusive
  assert.match(capturedSql, /v\.fechaVenta < :endDateExclusive/);
  assert.equal(capturedReplacements.endDateExclusive.toISOString(), '2026-05-11T05:00:00.000Z');

  assert.equal(populares.length, 2);
  assert.equal(populares[0].nombre, 'Hamburguesa Clásica Chazin');
  assert.equal(populares[0].ventas, 8);
  assert.equal(populares[0].ingresos, 160000);
  assert.equal(populares[0].precioUnitario, 20000);
  assert.equal(populares[0].porcentaje, 80); // 8 / 10 unidades = 80%
  assert.equal(populares[1].nombre, 'Combo Pareja Chazin');
  assert.equal(populares[1].ventas, 2);
  assert.equal(populares[1].porcentaje, 20); // 2 / 10 unidades = 20%
});

test('getVentasRecientes es tiempo real (no filtra por año/período histórico) y excluye RECHAZADO/Wompi impago', async (t) => {
  const origVentaFindAll = models.Venta.findAll;
  let capturedWhere = null;
  let capturedLimit = null;

  models.Venta.findAll = async (opts = {}) => {
    capturedWhere = opts.where;
    capturedLimit = opts.limit;
    return [
      {
        idVenta: 500,
        fechaVenta: new Date().toISOString(),
        total: 32000,
        tipoVenta: 'PUNTO_DE_VENTA',
        origen: 'PUNTO_FISICO',
        estadoEntrega: 'PREPARANDO',
        estadoAprobacion: 'APROBADO',
        observaciones: '{}'
      },
      {
        idVenta: 501,
        fechaVenta: new Date().toISOString(),
        total: 45000,
        tipoVenta: 'DOMICILIO',
        origen: 'ONLINE',
        estadoEntrega: 'PENDIENTE',
        estadoAprobacion: 'RECHAZADO',
        observaciones: '{}'
      }
    ];
  };

  t.after(() => {
    models.Venta.findAll = origVentaFindAll;
  });

  const liveOrders = await DashboardService.getVentasRecientes({ periodo: 'este_ano', year: 2025 });
  assert.equal(capturedWhere.fechaVenta, undefined);
  assert.equal(capturedLimit, 20);
  assert.equal(liveOrders.length, 1);
  assert.equal(liveOrders[0].id, 500);
});

test('getComentariosObservaciones respeta endDate-only y excluye intenciones Wompi impagas y RECHAZADO', async (t) => {
  const origVentaFindAll = models.Venta.findAll;
  const ResenaService = require('../src/application/services/resenaService');
  const origGetRecientes = ResenaService.getRecientes;

  let capturedWhere = null;
  ResenaService.getRecientes = async () => ({ promedioGlobal: 4.8, total: 5, resenas: [] });
  models.Venta.findAll = async (opts = {}) => {
    capturedWhere = opts.where;
    return [
      {
        idVenta: 700,
        fechaVenta: '2026-05-10T16:00:00.000Z',
        total: 35000,
        tipoVenta: 'PUNTO_DE_VENTA',
        origen: 'PUNTO_FISICO',
        estadoEntrega: 'ENTREGADO',
        estadoAprobacion: 'APROBADO',
        observaciones: JSON.stringify({ especificaciones: 'Sin cebolla por favor', clienteNombre: 'María' })
      },
      {
        idVenta: 701,
        fechaVenta: '2026-05-10T17:00:00.000Z',
        total: 55000,
        tipoVenta: 'DOMICILIO',
        origen: 'ONLINE',
        estadoEntrega: 'PENDIENTE',
        estadoAprobacion: null,
        observaciones: JSON.stringify({ wompiReference: 'UNPAID-701', especificaciones: 'No debe aparecer' })
      },
      {
        idVenta: 702,
        fechaVenta: '2026-05-10T18:00:00.000Z',
        total: 55000,
        tipoVenta: 'DOMICILIO',
        origen: 'ONLINE',
        estadoEntrega: 'PENDIENTE',
        estadoAprobacion: 'RECHAZADO',
        observaciones: JSON.stringify({ especificaciones: 'Rechazada tampoco aparece' })
      }
    ];
  };

  t.after(() => {
    models.Venta.findAll = origVentaFindAll;
    ResenaService.getRecientes = origGetRecientes;
  });

  const res = await DashboardService.getComentariosObservaciones({
    periodo: 'personalizado',
    endDate: '2026-05-10'
  });

  assert.ok(capturedWhere.fechaVenta[Op.lt] instanceof Date);
  assert.equal(capturedWhere.fechaVenta[Op.lt].toISOString(), '2026-05-11T05:00:00.000Z');
  assert.equal(res.observaciones.length, 1);
  assert.equal(res.observaciones[0].nota, 'Sin cebolla por favor');
});

test('dashboardRoutes usa Cache-Control private, no-cache para evitar vistas obsoletas en el navegador', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.resolve(__dirname, '../src/presentation/routes/dashboardRoutes.js'), 'utf8');
  assert.doesNotMatch(src, /max-age=/);
  assert.match(src, /cacheControl:\s*['"]private, no-cache['"]/);
});
