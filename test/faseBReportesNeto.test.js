'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

test('VentaService.getStats cruza devoluciones aprobadas/completadas y cuadra bruto - reembolsos = neto', async (t) => {
  const models = require('../src/persistence/models');
  const VentaService = require('../src/application/services/ventaService');

  const origVentaFindAll = models.Venta.findAll;
  const origDevFindAll = models.Devolucion.findAll;

  models.Venta.findAll = async () => [
    {
      idVenta: 101,
      idCliente: 10,
      fechaVenta: '2026-05-10T18:00:00.000Z',
      tipoVenta: 'DOMICILIO',
      origen: 'ONLINE',
      subtotal: 1800000,
      total: 1800000,
      descuentoAplicado: 0,
      estadoEntrega: 'ENTREGADO',
      estadoAprobacion: 'APROBADO',
      observaciones: JSON.stringify({ clienteNombre: 'Ana Pérez' })
    },
    {
      idVenta: 102,
      idCliente: 11,
      fechaVenta: '2026-05-11T19:00:00.000Z',
      tipoVenta: 'PUNTO_DE_VENTA',
      origen: 'PUNTO_FISICO',
      subtotal: 200000,
      total: 200000,
      descuentoAplicado: 0,
      estadoEntrega: 'ENTREGADO',
      estadoAprobacion: 'APROBADO',
      observaciones: JSON.stringify({ clienteNombre: 'Luis Gómez' })
    }
  ];

  // Solo las devoluciones APROBADA/COMPLETADA retornadas por la consulta
  models.Devolucion.findAll = async () => [
    {
      idDevolucion: 1,
      idVenta: 101,
      tipoResolucion: 'Devolución de dinero',
      valorDevuelto: 72000,
      productosDevueltos: JSON.stringify([{ nombre: 'Hamburguesa Clásica Chazin', cantidad: 4, precioUnitario: 18000 }])
    },
    {
      idDevolucion: 2,
      idVenta: 102,
      tipoResolucion: 'Cambio de producto',
      valorDevuelto: 0,
      productosDevueltos: JSON.stringify([{ nombre: 'Perro Especial', cantidad: 2, precioUnitario: 14000 }])
    }
  ];

  t.after(() => {
    models.Venta.findAll = origVentaFindAll;
    models.Devolucion.findAll = origDevFindAll;
  });

  const stats = await VentaService.getStats({ periodo: 'personalizado' });
  assert.equal(stats.totalVentasBrutas, 2000000);
  assert.equal(stats.totalReembolsos, 72000);
  assert.equal(stats.totalVentasNetas, 1928000);
  assert.equal(stats.totalVentas, 1928000);
  assert.equal(stats.devolucionesCount, 2);
  assert.equal(stats.unidadesDevueltas, 6);
  assert.equal(stats.ticketPromedio, 964000);
});

test('ventasReportMetrics cuadra 100 hamburguesas vendidas menos 4 devueltas con reembolso y filtros específicos', async () => {
  const metricsPath = path.resolve(
    __dirname,
    '../../Frontend-Web-Chazin-Food/src/features/ventas/utils/ventasReportMetrics.js'
  );
  const { computeSalesReportMetrics } = await import(pathToFileURL(metricsPath).href);

  const ventas = [
    {
      idVenta: 1,
      numeroVenta: 'VEN-0001',
      fechaVenta: '2026-05-10T18:00:00.000Z',
      origen: 'ONLINE',
      tipoEntrega: 'Domicilio',
      metodoPago: 'Wompi',
      clienteNombre: 'Ana Pérez',
      total: 1800000,
      estadoEntrega: 'ENTREGADO',
      estadoAprobacion: 'APROBADO',
      detalles: [
        {
          idDetalleVenta: 10,
          idVariante: 5,
          cantidad: 100,
          precioUnitario: 18000,
          subtotal: 1800000,
          variante: { nombre: 'Clásica 150g', producto: { idProducto: 1, nombre: 'Hamburguesa Clásica Chazin' } }
        }
      ]
    },
    {
      idVenta: 2,
      numeroVenta: 'VEN-0002',
      fechaVenta: '2026-05-11T19:00:00.000Z',
      origen: 'PUNTO_FISICO',
      tipoEntrega: 'En Mesa',
      metodoPago: 'Efectivo',
      clienteNombre: 'Carlos Ruiz',
      total: 50000,
      estadoEntrega: 'ENTREGADO',
      estadoAprobacion: 'APROBADO',
      detalles: [
        {
          idDetalleVenta: 11,
          idVariante: 9,
          cantidad: 2,
          precioUnitario: 25000,
          subtotal: 50000,
          variante: { nombre: 'Personal', producto: { idProducto: 2, nombre: 'Salchipapa Salvaje Gourmet' } }
        }
      ]
    }
  ];

  const devoluciones = [
    {
      idDevolucion: 50,
      codigoDevolucion: 'DEV-0050',
      idVenta: 1,
      fecha: '2026-05-10T20:00:00.000Z',
      estado: 'COMPLETADA',
      tipoResolucion: 'Devolución de dinero',
      estadoReembolso: 'REALIZADO',
      valorDevuelto: 72000,
      productosDevueltos: [
        { idDetalleVenta: 10, idVariante: 5, nombre: 'Hamburguesa Clásica Chazin', cantidad: 4, precioUnitario: 18000, subtotal: 72000 }
      ]
    },
    // Pendiente no debe descontarse aún del neto confirmado
    {
      idDevolucion: 51,
      codigoDevolucion: 'DEV-0051',
      idVenta: 2,
      fecha: '2026-05-11T21:00:00.000Z',
      estado: 'PENDIENTE',
      tipoResolucion: 'Devolución de dinero',
      estadoReembolso: 'PENDIENTE',
      valorDevuelto: 25000,
      productosDevueltos: [
        { idDetalleVenta: 11, idVariante: 9, nombre: 'Salchipapa Salvaje Gourmet', cantidad: 1, precioUnitario: 25000, subtotal: 25000 }
      ]
    }
  ];

  // Reporte global sin filtros
  const full = computeSalesReportMetrics({ ventas, devoluciones });
  assert.equal(full.kpis.unidadesBrutas, 102);
  assert.equal(full.kpis.unidadesDevueltas, 4);
  assert.equal(full.kpis.unidadesNetas, 98);
  assert.equal(full.kpis.ingresosBrutos, 1850000);
  assert.equal(full.kpis.totalReembolsos, 72000);
  assert.equal(full.kpis.ingresosNetos, 1778000);
  assert.equal(full.kpis.reembolsosRealizados, 72000);
  assert.equal(full.kpis.devolucionesPendientesCount, 1);

  const burgerRow = full.productosDetalle.find((p) => p.nombreLimpio === 'Hamburguesa Clásica Chazin');
  assert.ok(burgerRow);
  assert.equal(burgerRow.cantidadBruta, 100);
  assert.equal(burgerRow.cantidadDevuelta, 4);
  assert.equal(burgerRow.cantidadNeta, 96);
  assert.equal(burgerRow.ingresosBrutos, 1800000);
  assert.equal(burgerRow.montoReembolsado, 72000);
  assert.equal(burgerRow.ingresosNetos, 1728000);

  // Filtro específico por producto ("Hamburguesa Clásica Chazin") + canal ONLINE
  const filteredBurger = computeSalesReportMetrics({
    ventas,
    devoluciones,
    filters: { producto: 'Hamburguesa Clásica Chazin', origen: 'ONLINE' }
  });
  assert.equal(filteredBurger.kpis.totalVentasCount, 1);
  assert.equal(filteredBurger.kpis.unidadesBrutas, 100);
  assert.equal(filteredBurger.kpis.unidadesDevueltas, 4);
  assert.equal(filteredBurger.kpis.unidadesNetas, 96);
  assert.equal(filteredBurger.kpis.ingresosBrutos, 1800000);
  assert.equal(filteredBurger.kpis.totalReembolsos, 72000);
  assert.equal(filteredBurger.kpis.ingresosNetos, 1728000);

  // Filtro "Solo ventas con devolución"
  const onlyReturned = computeSalesReportMetrics({
    ventas,
    devoluciones,
    filters: { estadoDevolucion: 'con_devolucion' }
  });
  assert.equal(onlyReturned.kpis.totalVentasCount, 1);
  assert.equal(onlyReturned.devolucionesAplicadas.length, 1);
});

test('DashboardService.getStats y getVentasChart descuentan reembolsos aprobados y soportan rango de fechas exacto', async (t) => {
  const models = require('../src/persistence/models');
  const DashboardService = require('../src/application/services/dashboardService');

  const origVentaFindAll = models.Venta.findAll;
  const origDevFindAll = models.Devolucion.findAll;
  const origCompraFindAll = models.Compra.findAll;
  const origClienteFindAll = models.Cliente.findAll;
  const origUserCount = models.User.count;
  const origProdCount = models.Product.count;
  const origCriticos = DashboardService._getInsumosStockCritico;

  models.Venta.findAll = async () => [
    {
      idVenta: 501,
      idCliente: 1,
      fechaVenta: '2026-05-10T18:00:00.000Z',
      total: 100000,
      estadoEntrega: 'ENTREGADO',
      estadoAprobacion: 'APROBADO',
      observaciones: null
    },
    {
      idVenta: 502,
      idCliente: 2,
      fechaVenta: '2026-05-12T18:00:00.000Z',
      total: 50000,
      estadoEntrega: 'ENTREGADO',
      estadoAprobacion: 'APROBADO',
      observaciones: null
    }
  ];
  models.Devolucion.findAll = async () => [
    { idDevolucion: 1, idVenta: 501, tipoResolucion: 'Devolución de dinero', valorDevuelto: 20000, estado: 'COMPLETADA' },
    { idDevolucion: 2, idVenta: 502, tipoResolucion: 'Cambio de producto', valorDevuelto: 15000, estado: 'APROBADA' }
  ];
  models.Compra.findAll = async () => [
    { fechaCompra: '2026-05-11T15:00:00.000Z', total: 30000, subtotal: 30000, estado: 'COMPLETADA' }
  ];
  models.Cliente.findAll = async () => [];
  models.User.count = async () => 5;
  models.Product.count = async () => 12;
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

  const stats = await DashboardService.getStats({
    periodo: 'personalizado',
    startDate: '2026-05-10',
    endDate: '2026-05-12'
  });
  assert.equal(stats.ventasBrutasPeriodo, 150000);
  assert.equal(stats.reembolsosPeriodo, 20000);
  assert.equal(stats.ventasTotal, 130000);
  assert.equal(stats.ventasNetasPeriodo, 130000);
  assert.equal(stats.totalVentasBrutasGlobal, 150000);
  assert.equal(stats.totalReembolsosGlobal, 20000);
  assert.equal(stats.totalVentasGlobal, 130000);
  assert.equal(stats.utilidadBrutaPeriodo, 100000); // 130k neto - 30k compras

  const chart = await DashboardService.getVentasChart({
    periodo: 'personalizado',
    startDate: '2026-05-10',
    endDate: '2026-05-12'
  });
  assert.equal(chart.length, 3);
  assert.equal(chart[0].mes, '10/05');
  assert.equal(chart[0].ventas, 80000); // 100k - 20k reembolso
  assert.equal(chart[1].mes, '11/05');
  assert.equal(chart[1].compras, 30000);
  assert.equal(chart[2].mes, '12/05');
  assert.equal(chart[2].ventas, 50000);
});
