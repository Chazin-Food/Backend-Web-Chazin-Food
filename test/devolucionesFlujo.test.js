'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DevolucionService = require('../src/application/services/devolucionService');
const DashboardService = require('../src/application/services/dashboardService');
const VentaService = require('../src/application/services/ventaService');
const TrazabilidadService = require('../src/application/services/trazabilidadService');
const dbUtils = require('../src/infrastructure/utils/dbUtils');
const models = require('../src/persistence/models');

test('calculateSaleEligibility bloquea ventas con pago PENDIENTE o Wompi abandonada', () => {
  const nowIso = new Date().toISOString();

  const pendientePago = DevolucionService.calculateSaleEligibility({
    idVenta: 901,
    estadoEntrega: 'LISTO',
    estadoAprobacion: 'PENDIENTE',
    fechaVenta: nowIso,
    observaciones: '{}'
  });
  assert.equal(pendientePago.elegible, false);
  assert.match(pendientePago.razon, /pago aún no ha sido aprobado/i);

  const abandonada = DevolucionService.calculateSaleEligibility({
    idVenta: 902,
    estadoEntrega: 'ENTREGADO',
    estadoAprobacion: 'APROBADO',
    fechaVenta: nowIso,
    observaciones: JSON.stringify({ wompiAbandonada: true })
  });
  assert.equal(abandonada.elegible, false);
});

test('checkVentaElegibilidad marca elegible=false si la venta ya tiene devolución activa (PENDIENTE/APROBADA/COMPLETADA)', async (t) => {
  const origFindByPk = models.Venta.findByPk;
  const origEnsure = dbUtils.ensureDevolucionSchema;
  const nowIso = new Date().toISOString();

  dbUtils.ensureDevolucionSchema = async () => true;
  models.Venta.findByPk = async () => ({
    idVenta: 55,
    fechaVenta: nowIso,
    subtotal: 40000,
    descuentoAplicado: 6000,
    total: 34000,
    estadoEntrega: 'ENTREGADO',
    estadoAprobacion: 'APROBADO',
    observaciones: JSON.stringify({ aceptaPoliticaDevoluciones: true }),
    cliente: { idCliente: 1, usuario: { nombre: 'Ana', apellidos: 'Gómez' } },
    detalles: [],
    devoluciones: [{ idDevolucion: 7, estado: 'APROBADA', motivo: 'Pedido incorrecto', fecha: nowIso, valorDevuelto: 17000 }],
    get() { return this; }
  });

  t.after(() => {
    models.Venta.findByPk = origFindByPk;
    dbUtils.ensureDevolucionSchema = origEnsure;
  });

  const res = await DevolucionService.checkVentaElegibilidad(55, { idRol: 1, rol: 'Administrador' });
  assert.equal(res.elegible, false);
  assert.equal(res.tieneDevolucionActiva, true);
  assert.equal(res.subtotalVenta, 40000);
  assert.equal(res.descuentoAplicado, 6000);
  assert.match(res.politicaInfo.razon, /DEV-0007/);
});

test('DevolucionService.create bloquea ítems duplicados, respeta idDetalleVenta exacto y prorratea descuentos al reembolsar', async (t) => {
  const origVentaFindByPk = models.Venta.findByPk;
  const origDevFindOne = models.Devolucion.findOne;
  const origDevCreate = models.Devolucion.create;
  const origGetById = DevolucionService.getById;
  const origTrazCreate = TrazabilidadService.create;

  const nowIso = new Date().toISOString();
  let createdRecord = null;

  // Venta con 2 líneas separadas de la MISMA variante (idVariante=10) + descuento VIP 15% ($40k -> $34k)
  models.Venta.findByPk = async () => ({
    idVenta: 88,
    idCliente: 5,
    fechaVenta: nowIso,
    subtotal: 40000,
    descuentoAplicado: 6000,
    total: 34000,
    estadoEntrega: 'ENTREGADO',
    estadoAprobacion: 'APROBADO',
    observaciones: JSON.stringify({ aceptaPoliticaDevoluciones: true }),
    cliente: { idCliente: 5 },
    detalles: [
      { idDetalleVenta: 201, idVariante: 10, cantidad: 1, precioUnitario: 20000, subtotal: 20000 },
      { idDetalleVenta: 202, idVariante: 10, cantidad: 1, precioUnitario: 20000, subtotal: 20000 }
    ]
  });
  models.Devolucion.findOne = async () => null;
  models.Devolucion.create = async (payload) => {
    createdRecord = { idDevolucion: 99, ...payload };
    return createdRecord;
  };
  DevolucionService.getById = async () => createdRecord;
  TrazabilidadService.create = async () => ({});

  t.after(() => {
    models.Venta.findByPk = origVentaFindByPk;
    models.Devolucion.findOne = origDevFindOne;
    models.Devolucion.create = origDevCreate;
    DevolucionService.getById = origGetById;
    TrazabilidadService.create = origTrazCreate;
  });

  const adminUser = { idUsuario: 1, idRol: 1, rol: 'Administrador' };
  const validBank = {
    banco: 'Bancolombia',
    numeroCuenta: '1234567890',
    titularNombre: 'Carlos Ruiz',
    titularDocumento: '10101010'
  };

  // 1) Enviar el mismo idDetalleVenta=201 dos veces (1 + 1 > cantidad comprada 1) -> DEBE FALLAR
  await assert.rejects(
    () => DevolucionService.create({
      idVenta: 88,
      motivo: 'Comida en mal estado',
      tipoResolucion: 'Devolución de dinero',
      productosDevueltos: [
        { idDetalleVenta: 201, idVariante: 10, nombre: 'Hamburguesa', cantidad: 1 },
        { idDetalleVenta: 201, idVariante: 10, nombre: 'Hamburguesa', cantidad: 1 }
      ],
      datosReembolso: validBank
    }, adminUser),
    /excede la cantidad comprada/i
  );

  // 2) Devolver específicamente idDetalleVenta=202 (misma variante 10 que 201) -> conserva 202 y prorratea $17.000 (no $20.000)
  const created = await DevolucionService.create({
    idVenta: 88,
    motivo: 'Comida en mal estado',
    tipoResolucion: 'Devolución de dinero',
    productosDevueltos: [
      { idDetalleVenta: 202, idVariante: 10, nombre: 'Hamburguesa sin cebolla', cantidad: 1 }
    ],
    datosReembolso: validBank
  }, adminUser);

  const savedItems = JSON.parse(created.productosDevueltos);
  assert.equal(savedItems[0].idDetalleVenta, 202);
  assert.equal(created.valorDevuelto, 17000);
});

test('DevolucionService.updateEstado aplica máquina de estados estricta y soporta acciones de reembolso sin estado explícito', async (t) => {
  const origDevFindByPk = models.Devolucion.findByPk;
  const origGetById = DevolucionService.getById;
  const origTrazCreate = TrazabilidadService.create;

  let currentMock = null;
  models.Devolucion.findByPk = async () => currentMock;
  DevolucionService.getById = async () => currentMock;
  TrazabilidadService.create = async () => ({});

  t.after(() => {
    models.Devolucion.findByPk = origDevFindByPk;
    DevolucionService.getById = origGetById;
    TrazabilidadService.create = origTrazCreate;
  });

  const makeMock = (overrides = {}) => ({
    idDevolucion: 40,
    idVenta: 100,
    motivo: 'Comida en mal estado',
    tipoResolucion: 'Devolución de dinero',
    valorDevuelto: 20000,
    estado: 'PENDIENTE',
    estadoReembolso: 'PENDIENTE',
    idVentaReemplazo: null,
    codigoVentaReemplazo: null,
    venta: { idVenta: 100, total: 40000 },
    async save() { return this; },
    ...overrides
  });

  // 1) Marcar NO_VALIDO sin pasar `estado` sobre devolución SOLO dinero PENDIENTE -> pasa a RECHAZADA (ya no da 400!)
  currentMock = makeMock({ estado: 'PENDIENTE', tipoResolucion: 'Devolución de dinero' });
  const r1 = await DevolucionService.updateEstado(40, {
    estadoReembolso: 'NO_VALIDO',
    motivoRechazo: 'Cuenta Nequi no existe'
  }, { idUsuario: 1 });
  assert.equal(r1.estado, 'RECHAZADA');
  assert.equal(r1.estadoReembolso, 'NO_VALIDO');

  // 2) Confirmar REALIZADO sin pasar `estado` sobre devolución ya APROBADA -> mantiene APROBADA y marca REALIZADO
  currentMock = makeMock({ estado: 'APROBADA', estadoReembolso: 'PENDIENTE' });
  const r2 = await DevolucionService.updateEstado(40, {
    estadoReembolso: 'REALIZADO',
    referenciaReembolso: 'NEQUI-9988'
  }, { idUsuario: 1 });
  assert.equal(r2.estado, 'APROBADA');
  assert.equal(r2.estadoReembolso, 'REALIZADO');
  assert.equal(r2.referenciaReembolso, 'NEQUI-9988');

  // 3) No permite saltar PENDIENTE -> COMPLETADA sin aprobar
  currentMock = makeMock({ estado: 'PENDIENTE' });
  await assert.rejects(
    () => DevolucionService.updateEstado(40, { estado: 'COMPLETADA', estadoReembolso: 'REALIZADO' }, { idUsuario: 1 }),
    /aprobar la devolución antes/i
  );

  // 4) No permite completar devolución de dinero si estadoReembolso sigue PENDIENTE
  currentMock = makeMock({ estado: 'APROBADA', estadoReembolso: 'PENDIENTE' });
  await assert.rejects(
    () => DevolucionService.updateEstado(40, { estado: 'COMPLETADA', accionRealizada: 'Cierre' }, { idUsuario: 1 }),
    /confirmar que el reembolso fue REALIZADO/i
  );

  // 5) Sí permite completar pasando estadoReembolso='REALIZADO' en la misma llamada
  const r5 = await DevolucionService.updateEstado(40, {
    estado: 'COMPLETADA',
    estadoReembolso: 'REALIZADO',
    referenciaReembolso: 'COMP-123',
    accionRealizada: 'Reembolso entregado'
  }, { idUsuario: 1 });
  assert.equal(r5.estado, 'COMPLETADA');
  assert.equal(r5.estadoReembolso, 'REALIZADO');

  // 6) No permite modificar devolución ya COMPLETADA ni RECHAZADA
  currentMock = makeMock({ estado: 'COMPLETADA', estadoReembolso: 'REALIZADO' });
  await assert.rejects(
    () => DevolucionService.updateEstado(40, { estado: 'RECHAZADA', motivoRechazo: 'Error' }, { idUsuario: 1 }),
    /ya fue completada/i
  );

  currentMock = makeMock({ estado: 'RECHAZADA' });
  await assert.rejects(
    () => DevolucionService.updateEstado(40, { estado: 'APROBADA' }, { idUsuario: 1 }),
    /ya fue rechazada/i
  );

  // 7) No permite rechazar devolución APROBADA que ya tiene orden de reposición generada
  currentMock = makeMock({
    estado: 'APROBADA',
    tipoResolucion: 'Cambio de producto',
    valorDevuelto: 0,
    idVentaReemplazo: 501,
    codigoVentaReemplazo: 'VEN-0501'
  });
  await assert.rejects(
    () => DevolucionService.updateEstado(40, { estado: 'RECHAZADA', motivoRechazo: 'Cambio de opinión' }, { idUsuario: 1 }),
    /ya se generó la orden de reposición/i
  );

  // 8) Bloquea valorDevuelto > venta.total o negativo
  currentMock = makeMock({ estado: 'APROBADA', estadoReembolso: 'REALIZADO' });
  await assert.rejects(
    () => DevolucionService.updateEstado(40, { estado: 'COMPLETADA', valorDevuelto: 999000 }, { idUsuario: 1 }),
    /no puede superar el total pagado/i
  );
});

test('Reembolsos NO_VALIDO no se descuentan en DevolucionService.getStats, VentaService.getStats ni DashboardService.getStats', async (t) => {
  const origVentaFindAll = models.Venta.findAll;
  const origDevFindAll = models.Devolucion.findAll;
  const origCompraFindAll = models.Compra.findAll;
  const origClienteFindAll = models.Cliente.findAll;
  const origUserCount = models.User.count;
  const origProdCount = models.Product.count;
  const origCriticos = DashboardService._getInsumosStockCritico;

  models.Venta.findAll = async () => [
    {
      idVenta: 300,
      idCliente: 1,
      fechaVenta: '2026-05-10T18:00:00.000Z',
      subtotal: 100000,
      total: 100000,
      descuentoAplicado: 0,
      tipoVenta: 'DOMICILIO',
      origen: 'ONLINE',
      estadoEntrega: 'ENTREGADO',
      estadoAprobacion: 'APROBADO',
      observaciones: null
    }
  ];
  models.Devolucion.findAll = async () => [
    // Mixta aprobada pero reembolso NO_VALIDO -> NO debe restar $30.000
    {
      idDevolucion: 1,
      idVenta: 300,
      tipoResolucion: 'Cambio de producto y devolución de dinero',
      valorDevuelto: 30000,
      estado: 'APROBADA',
      estadoReembolso: 'NO_VALIDO'
    },
    // Reembolso REALIZADO -> SÍ resta $10.000
    {
      idDevolucion: 2,
      idVenta: 300,
      tipoResolucion: 'Devolución de dinero',
      valorDevuelto: 10000,
      estado: 'COMPLETADA',
      estadoReembolso: 'REALIZADO'
    }
  ];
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

  const devStats = await DevolucionService.getStats();
  assert.equal(devStats.totalValorDevuelto, 10000);

  const ventaStats = await VentaService.getStats({ periodo: 'personalizado' });
  assert.equal(ventaStats.totalReembolsos, 10000);
  assert.equal(ventaStats.totalVentasNetas, 90000);

  const dashStats = await DashboardService.getStats({
    periodo: 'personalizado',
    startDate: '2026-05-10',
    endDate: '2026-05-10'
  });
  assert.equal(dashStats.reembolsosPeriodo, 10000);
  assert.equal(dashStats.ventasNetasPeriodo, 90000);
});

test('devolucionRoutes usa Cache-Control private, no-cache en listados y estadísticas', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../src/presentation/routes/devolucionRoutes.js'), 'utf8');
  assert.match(src, /cacheDevoluciones\s*=\s*cacheResponse\('devoluciones',\s*\{\s*ttlMs:\s*10000,\s*cacheControl:\s*'private, no-cache'\s*\}\)/);
});
