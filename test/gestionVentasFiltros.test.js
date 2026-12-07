const test = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');
const connectDB = require('../src/persistence/config/db');
const VentaService = require('../src/application/services/ventaService');
const { getColombiaPeriodRange } = require('../src/infrastructure/utils/colombiaDateUtils');
const fs = require('node:fs');
const path = require('node:path');

const qg = connectDB.sequelize.getQueryInterface().queryGenerator;
const { Venta } = require('../src/persistence/models');

test('Sequelize configura timezone UTC explícito (+00:00) alineado con colombiaDateUtils', () => {
  assert.equal(connectDB.sequelize.options.timezone, '+00:00');
});

test('getColombiaPeriodRange("hoy") cubre 00:00:00 a 23:59:59.999 Colombia y _applyFilters usa intervalo semiabierto [gte, lt)', () => {
  // 2026-12-07 00:24 AM Colombia = 2026-12-07T05:24:00.000Z
  const now = new Date('2026-12-07T05:24:00.000Z');
  const range = getColombiaPeriodRange('hoy', { now });
  assert.equal(range.todayISO, '2026-12-07');
  assert.equal(range.start.toISOString(), '2026-12-07T05:00:00.000Z');
  assert.equal(range.end.toISOString(), '2026-12-08T04:59:59.999Z');

  const where = {};
  VentaService._applyFilters(where, { periodo: 'hoy' }, Op);
  assert.ok(where.fechaVenta[Op.gte] instanceof Date);
  assert.ok(where.fechaVenta[Op.lt] instanceof Date);
  assert.equal(where.fechaVenta[Op.lte], undefined);
  assert.equal(where.fechaVenta[Op.lt].getTime() - where.fechaVenta[Op.gte].getTime(), 86400000);
});

test('getColombiaPeriodRange prioriza rango explícito startDate/endDate aunque llegue un periodo preset', () => {
  const range = getColombiaPeriodRange('hoy', {
    startDate: '2026-12-05',
    endDate: '2026-12-06',
    now: new Date('2026-12-07T05:24:00.000Z')
  });
  assert.equal(range.periodo, 'personalizado');
  assert.equal(range.start.toISOString(), '2026-12-05T05:00:00.000Z');
  assert.equal(range.end.toISOString(), '2026-12-07T04:59:59.999Z');
});

test('VentaService._applyFilters separa Completada de Listo y genera SQL consistente para origen, tipoEntrega y metodoPago', () => {
  // 1. Estado Completada NO incluye LISTO
  const whereComp = {};
  VentaService._applyFilters(whereComp, { estado: 'Completada' }, Op);
  assert.deepEqual(whereComp.estadoEntrega[Op.in], ['ENTREGADO', 'Completada']);

  // 2. Estado Listo consulta LISTO por separado
  const whereListo = {};
  VentaService._applyFilters(whereListo, { estado: 'Listo' }, Op);
  assert.deepEqual(whereListo.estadoEntrega[Op.in], ['LISTO', 'Listo', 'Listos']);

  // 3. Origen ONLINE revisa columna `origen` además de tipoVenta y observaciones
  const whereOnline = {};
  VentaService._applyFilters(whereOnline, { origen: 'ONLINE' }, Op);
  const sqlOnline = qg.whereQuery(whereOnline, { model: Venta });
  assert.match(sqlOnline, /`origen` = 'ONLINE'/);
  assert.match(sqlOnline, /`tipoVenta` = 'DOMICILIO'/);

  // 4. Origen PUNTO_FISICO contempla NULL en origen/tipoVenta y excluye ONLINE
  const wherePos = {};
  VentaService._applyFilters(wherePos, { origen: 'PUNTO_FISICO' }, Op);
  const sqlPos = qg.whereQuery(wherePos, { model: Venta });
  assert.match(sqlPos, /`origen` IS NULL OR `origen` != 'ONLINE'/);
  assert.match(sqlPos, /`tipoVenta` IS NULL OR `tipoVenta` != 'DOMICILIO'/);

  // 5. Tipo de entrega En Mesa agrupa ventas locales no-domicilio (incluyendo Para Llevar / Recoger y tipoVenta NULL)
  const whereMesa = {};
  VentaService._applyFilters(whereMesa, { tipoEntrega: 'En Mesa' }, Op);
  const sqlMesa = qg.whereQuery(whereMesa, { model: Venta });
  assert.match(sqlMesa, /`tipoVenta` IS NULL OR `tipoVenta` != 'DOMICILIO'/);
  assert.match(sqlMesa, /NOT LIKE '%\\"tipoEntrega\\":\\"Domicilio%'/);

  // 6. Método de pago Efectivo excluye ventas ONLINE (evita falsos positivos por texto libre "efectivo")
  const whereEfectivo = {};
  VentaService._applyFilters(whereEfectivo, { metodoPago: 'Efectivo' }, Op);
  const sqlEfectivo = qg.whereQuery(whereEfectivo, { model: Venta });
  assert.match(sqlEfectivo, /`origen` IS NULL OR `origen` != 'ONLINE'/);
  assert.match(sqlEfectivo, /`observaciones` IS NULL/);

  // 7. Método de pago Wompi incluye ventas online y referencias/transacciones Wompi
  const whereWompi = {};
  VentaService._applyFilters(whereWompi, { metodoPago: 'Wompi' }, Op);
  const sqlWompi = qg.whereQuery(whereWompi, { model: Venta });
  assert.match(sqlWompi, /`origen` = 'ONLINE'/);
  assert.match(sqlWompi, /wompiTransactionId/);
});

test('ventaRoutes usa Cache-Control private, no-cache y aísla caché de misPedidos=1 por usuario', () => {
  const routesSrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'presentation', 'routes', 'ventaRoutes.js'),
    'utf8'
  );
  assert.ok(!routesSrc.includes('max-age=8'), 'cacheVentasScoped no debe usar max-age=8');
  assert.ok(!routesSrc.includes('max-age=10'), 'cacheVentasStats no debe usar max-age=10');
  assert.match(routesSrc, /cacheControl:\s*'private,\s*no-cache'/);
  assert.match(routesSrc, /misPedidos === '1'/);
});
