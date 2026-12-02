const test = require('node:test');
const assert = require('node:assert/strict');

const models = require('../src/persistence/models');
const database = require('../src/persistence/config/db');
const InsumoService = require('../src/application/services/insumoService');
const InsumoPreparadoService = require('../src/application/services/insumoPreparadoService');
const CompraService = require('../src/application/services/compraService');

test('InsumoService.update permite cambiar unidadMedida cuando el insumo es nuevo (stock=0 y sin lotes activos)', async () => {
  const { Insumo, DetalleInsumoPreparadoInsumo, LoteInsumo } = models;
  const origTx = database.sequelize.transaction;
  const origFindByPk = Insumo.findByPk;
  const origDipiCount = DetalleInsumoPreparadoInsumo.count;
  const origLoteCount = LoteInsumo.count;
  const origGetById = InsumoService.getById;

  let savedPayload = null;
  const mockInsumo = {
    idInsumo: 210002,
    nombre: 'pan bolita',
    idCategoriaInsumo: 1,
    stock: 0,
    stockMinimo: 5,
    stockMaximo: 100,
    unidadMedida: 'Paquete',
    tamanioPaquete: '1x5',
    precioUnitario: 5500,
    descripcion: '',
    estado: 1,
    async save() {
      savedPayload = {
        unidadMedida: this.unidadMedida,
        tamanioPaquete: this.tamanioPaquete,
        stock: this.stock
      };
      return this;
    }
  };

  try {
    database.sequelize.transaction = async () => ({
      commit: async () => {},
      rollback: async () => {}
    });
    Insumo.findByPk = async () => mockInsumo;
    DetalleInsumoPreparadoInsumo.count = async () => 0;
    LoteInsumo.count = async () => 0;
    InsumoService.getById = async () => ({ ...mockInsumo, unidadMedida: mockInsumo.unidadMedida });

    const updated = await InsumoService.update(210002, {
      unidadMedida: 'Unidad',
      tamanioPaquete: null
    });

    assert.equal(savedPayload.unidadMedida, 'Unidad');
    assert.equal(updated.unidadMedida, 'Unidad');
  } finally {
    database.sequelize.transaction = origTx;
    Insumo.findByPk = origFindByPk;
    DetalleInsumoPreparadoInsumo.count = origDipiCount;
    LoteInsumo.count = origLoteCount;
    InsumoService.getById = origGetById;
  }
});

test('InsumoService.update bloquea cambio de unidadMedida si tiene lotes activos o stock activo', async () => {
  const { Insumo, DetalleInsumoPreparadoInsumo, LoteInsumo } = models;
  const origTx = database.sequelize.transaction;
  const origFindByPk = Insumo.findByPk;
  const origDipiCount = DetalleInsumoPreparadoInsumo.count;
  const origLoteCount = LoteInsumo.count;

  try {
    database.sequelize.transaction = async () => ({
      commit: async () => {},
      rollback: async () => {}
    });
    DetalleInsumoPreparadoInsumo.count = async () => 0;

    // Caso 1: con lotes activos
    Insumo.findByPk = async () => ({
      idInsumo: 1,
      unidadMedida: 'Kg',
      stock: 0,
      descripcion: '',
      async save() {}
    });
    LoteInsumo.count = async () => 1;

    await assert.rejects(
      () => InsumoService.update(1, { unidadMedida: 'Gr' }),
      (err) => err.statusCode === 400 && /lotes de compra activos/i.test(err.message)
    );

    // Caso 2: sin lotes, pero con stock activo > 0
    Insumo.findByPk = async () => ({
      idInsumo: 2,
      unidadMedida: 'Kg',
      stock: 10,
      descripcion: '',
      async save() {}
    });
    LoteInsumo.count = async () => 0;

    await assert.rejects(
      () => InsumoService.update(2, { unidadMedida: 'Gr' }),
      (err) => err.statusCode === 400 && /stock activo/i.test(err.message)
    );
  } finally {
    database.sequelize.transaction = origTx;
    Insumo.findByPk = origFindByPk;
    DetalleInsumoPreparadoInsumo.count = origDipiCount;
    LoteInsumo.count = origLoteCount;
  }
});

test('InsumoPreparadoService.getAll retorna stockMinimo=0 y stockMaximo=0', async () => {
  const { InsumoPreparado, LoteInsumo } = models;
  const origFindAll = InsumoPreparado.findAll;
  const origLoteFindAll = LoteInsumo.findAll;

  try {
    InsumoPreparado.findAll = async () => ([
      {
        id: 300002,
        nombre: 'salmon de barbiqui',
        descripcion: '',
        unidadMedida: 'porcion',
        estado: 1,
        eliminado: 0,
        rendimiento: 1,
        unidadRendimiento: 'porcion',
        precioVenta: 15399,
        costoTotal: 15399,
        esAdicion: 0,
        precioAdicion: 0,
        imagen: '',
        detalles: [],
        fichaTecnica: null
      }
    ]);
    LoteInsumo.findAll = async () => [];

    const list = await InsumoPreparadoService.getAll();
    assert.equal(list.length, 1);
    assert.equal(list[0].stockMinimo, 0);
    assert.equal(list[0].stockMaximo, 0);
  } finally {
    InsumoPreparado.findAll = origFindAll;
    LoteInsumo.findAll = origLoteFindAll;
  }
});

test('CompraService.getById incluye stock, stockMinimo, stockMaximo y puedeComprar en cada detalle', async () => {
  const { Compra } = models;
  const origFindByPk = Compra.findByPk;

  try {
    Compra.findByPk = async () => ({
      idCompra: 99,
      idProveedor: 1,
      numeroFactura: 'FAC-0099',
      fechaFactura: '2026-12-01',
      fechaCompra: '2026-12-01',
      subtotal: 50000,
      iva: 0,
      total: 50000,
      incluyeIva: 0,
      estado: 'RECIBIDA',
      proveedor: { idProveedor: 1, nombre: 'Proveedor Test' },
      lotes: [],
      detalles: [
        {
          idDetalleCompra: 1,
          idInsumo: 10,
          cantidad: 15,
          precioUnitario: 2000,
          subtotal: 30000,
          iva: 0,
          porcentajeIva: 0,
          incluyeIva: 0,
          insumo: {
            idInsumo: 10,
            nombre: 'Queso',
            unidadMedida: 'Kg',
            stock: 35,
            stockMinimo: 5,
            stockMaximo: 100,
            descripcion: ''
          }
        },
        {
          idDetalleCompra: 2,
          idInsumo: 11,
          cantidad: 4,
          precioUnitario: 5000,
          subtotal: 20000,
          iva: 0,
          porcentajeIva: 0,
          incluyeIva: 0,
          insumo: {
            idInsumo: 11,
            nombre: 'Especia',
            unidadMedida: 'Gr',
            stock: 0,
            stockMinimo: 0,
            stockMaximo: 0,
            descripcion: '[NO_STOCK_CONTROL]'
          }
        }
      ]
    });

    const compra = await CompraService.getById(99);
    assert.equal(compra.detalles[0].insumo.stock, 35);
    assert.equal(compra.detalles[0].insumo.stockMinimo, 5);
    assert.equal(compra.detalles[0].insumo.stockMaximo, 100);
    assert.equal(compra.detalles[0].insumo.puedeComprar, 65);
    assert.equal(compra.detalles[1].insumo.controlarStock, false);
    assert.equal(compra.detalles[1].insumo.puedeComprar, null);
  } finally {
    Compra.findByPk = origFindByPk;
  }
});

test('CompraService.create bloquea registrar compra con proveedor inactivo o eliminado', async () => {
  const { Proveedor } = models;
  const origFindProv = Proveedor.findByPk;
  const todayCol = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });

  try {
    // Proveedor inactivo (estado = 0)
    Proveedor.findByPk = async () => ({
      idProveedor: 5,
      nombre: 'Distribuidora Inactiva',
      estado: 0,
      eliminado: 0
    });

    await assert.rejects(
      () => CompraService.create({
        idProveedor: 5,
        numeroFactura: 'FAC-TEST-INACT',
        fechaFactura: todayCol,
        detalles: [{ idInsumo: 1, cantidad: 2, precioUnitario: 1000 }]
      }),
      (err) => err.statusCode === 400 && /inactivo/i.test(err.message)
    );

    // Proveedor eliminado (eliminado = 1)
    Proveedor.findByPk = async () => ({
      idProveedor: 6,
      nombre: 'Proveedor Eliminado',
      estado: 1,
      eliminado: 1
    });

    await assert.rejects(
      () => CompraService.create({
        idProveedor: 6,
        numeroFactura: 'FAC-TEST-DEL',
        fechaFactura: todayCol,
        detalles: [{ idInsumo: 1, cantidad: 2, precioUnitario: 1000 }]
      }),
      (err) => err.statusCode === 400 && /eliminado/i.test(err.message)
    );
  } finally {
    Proveedor.findByPk = origFindProv;
  }
});

test('InsumoPreparadoService.update convierte unidades (gr->kg, und->paquete) al recalcular costoTotal', async () => {
  const { InsumoPreparado, DetalleInsumoPreparadoInsumo, Insumo } = models;
  const TrazabilidadService = require('../src/application/services/trazabilidadService');

  const origPrepFindByPk = InsumoPreparado.findByPk;
  const origDipiDestroy = DetalleInsumoPreparadoInsumo.destroy;
  const origDipiCreate = DetalleInsumoPreparadoInsumo.create;
  const origInsumoFindAll = Insumo.findAll;
  const origInsumoFindOne = Insumo.findOne;
  const origPrepFindOne = InsumoPreparado.findOne;
  const origGetById = InsumoPreparadoService.getById;
  const origTrazCreate = TrazabilidadService.create;

  const mockPrep = {
    id: 55,
    nombre: 'Salsa Especial Unit',
    descripcion: '',
    unidadMedida: 'porción',
    estado: 1,
    costoTotal: 99999,
    async save() {
      return this;
    }
  };

  try {
    InsumoPreparado.findByPk = async () => mockPrep;
    Insumo.findOne = async () => null;
    InsumoPreparado.findOne = async () => null;
    Insumo.findAll = async () => ([
      { idInsumo: 10, precioUnitario: 10000, unidadMedida: 'Kg', tamanioPaquete: null },
      { idInsumo: 11, precioUnitario: 5000, unidadMedida: 'Paquete', tamanioPaquete: '1x5' }
    ]);
    DetalleInsumoPreparadoInsumo.destroy = async () => 1;
    DetalleInsumoPreparadoInsumo.create = async (row) => row;
    TrazabilidadService.create = async () => ({});
    InsumoPreparadoService.getById = async () => ({ ...mockPrep });

    const res = await InsumoPreparadoService.update(55, {
      insumos: [
        { idInsumo: 10, cantidad: 250, unidadMedida: 'gr' }, // 0.25 kg * 10000 = 2500
        { idInsumo: 11, cantidad: 2, unidadMedida: 'und' }   // (2/5) paq * 5000 = 2000
      ]
    });

    assert.equal(mockPrep.costoTotal, 4500);
    assert.equal(res.costoTotal, 4500);
  } finally {
    InsumoPreparado.findByPk = origPrepFindByPk;
    DetalleInsumoPreparadoInsumo.destroy = origDipiDestroy;
    DetalleInsumoPreparadoInsumo.create = origDipiCreate;
    Insumo.findAll = origInsumoFindAll;
    Insumo.findOne = origInsumoFindOne;
    InsumoPreparado.findOne = origPrepFindOne;
    InsumoPreparadoService.getById = origGetById;
    TrazabilidadService.create = origTrazCreate;
  }
});

test('InsumoService.update bloquea inactivar un insumo si tiene stock > 0 o lotes activos, y lo permite en stock 0', async () => {
  const { Insumo, DetalleInsumoPreparadoInsumo, LoteInsumo } = models;
  const origTx = database.sequelize.transaction;
  const origFindByPk = Insumo.findByPk;
  const origDipiCount = DetalleInsumoPreparadoInsumo.count;
  const origLoteCount = LoteInsumo.count;
  const origGetById = InsumoService.getById;

  const mockInsumoConStock = {
    idInsumo: 3001,
    nombre: 'Tomate Fresco',
    idCategoriaInsumo: 1,
    stock: 12,
    stockMinimo: 2,
    stockMaximo: 50,
    unidadMedida: 'Kg',
    tamanioPaquete: null,
    precioUnitario: 4000,
    descripcion: '',
    estado: 1,
    async save() {
      return this;
    }
  };

  let rollbackCount = 0;
  try {
    database.sequelize.transaction = async () => ({
      commit: async () => {},
      rollback: async () => {
        rollbackCount += 1;
      }
    });
    DetalleInsumoPreparadoInsumo.count = async () => 0;
    InsumoService.getById = async () => ({ ...mockInsumoConStock, estado: 0 });

    // Caso 1: stock > 0 -> rechaza inactivar
    Insumo.findByPk = async () => mockInsumoConStock;
    LoteInsumo.count = async () => 0;

    await assert.rejects(
      () => InsumoService.update(3001, { estado: 'Inactivo' }),
      (err) => err.statusCode === 400 && /stock activo/i.test(err.message)
    );

    // Caso 2: stock == 0 pero aún hay lotes activos -> rechaza inactivar
    mockInsumoConStock.stock = 0;
    LoteInsumo.count = async () => 1;

    await assert.rejects(
      () => InsumoService.update(3001, { estado: 0 }),
      (err) => err.statusCode === 400 && /lotes activos/i.test(err.message)
    );

    // Caso 3: stock == 0 y 0 lotes activos -> permite inactivar
    LoteInsumo.count = async () => 0;
    await InsumoService.update(3001, { estado: 'Inactivo' });
    assert.equal(mockInsumoConStock.estado, 0);
    assert.ok(rollbackCount >= 2);
  } finally {
    database.sequelize.transaction = origTx;
    Insumo.findByPk = origFindByPk;
    DetalleInsumoPreparadoInsumo.count = origDipiCount;
    LoteInsumo.count = origLoteCount;
    InsumoService.getById = origGetById;
  }
});

test('CompraService.create rechaza compras con insumos inactivos o eliminados', async () => {
  const { Compra, Proveedor, Insumo } = models;
  const origCompraFindOne = Compra.findOne;
  const origFindProv = Proveedor.findByPk;
  const origFindInsumo = Insumo.findByPk;

  const todayCol = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());

  try {
    Compra.findOne = async () => null;
    Proveedor.findByPk = async () => ({
      idProveedor: 1,
      nombre: 'Proveedor Activo',
      estado: 1,
      eliminado: 0
    });

    // Insumo inactivo (estado = 0)
    Insumo.findByPk = async () => ({
      idInsumo: 77,
      nombre: 'Harina Inactiva',
      estado: 0,
      eliminado: 0,
      stock: 0,
      stockMaximo: 50,
      unidadMedida: 'Kg',
      descripcion: ''
    });

    await assert.rejects(
      () => CompraService.create({
        idProveedor: 1,
        numeroFactura: 'FAC-INS-INACT',
        fechaFactura: todayCol,
        detalles: [{ idInsumo: 77, cantidad: 5, precioUnitario: 2000 }]
      }),
      (err) => err.statusCode === 400 && /inactivo/i.test(err.message)
    );

    // Insumo eliminado (eliminado = 1)
    Insumo.findByPk = async () => ({
      idInsumo: 78,
      nombre: 'Sal Eliminada',
      estado: 1,
      eliminado: 1,
      stock: 0,
      stockMaximo: 50,
      unidadMedida: 'Kg',
      descripcion: ''
    });

    await assert.rejects(
      () => CompraService.create({
        idProveedor: 1,
        numeroFactura: 'FAC-INS-DEL',
        fechaFactura: todayCol,
        detalles: [{ idInsumo: 78, cantidad: 5, precioUnitario: 2000 }]
      }),
      (err) => err.statusCode === 400 && /eliminado/i.test(err.message)
    );
  } finally {
    Compra.findOne = origCompraFindOne;
    Proveedor.findByPk = origFindProv;
    Insumo.findByPk = origFindInsumo;
  }
});

test('InsumoService.update bloquea bajar stockMaximo por debajo del stock activo, pero permite mantenerlo o subirlo', async () => {
  const { Insumo, DetalleInsumoPreparadoInsumo } = models;
  const origTx = database.sequelize.transaction;
  const origFindByPk = Insumo.findByPk;
  const origDipiCount = DetalleInsumoPreparadoInsumo.count;
  const origGetById = InsumoService.getById;

  const mockInsumo = {
    idInsumo: 3050,
    nombre: 'Pan Brioche',
    idCategoriaInsumo: 1,
    stock: 100,
    stockMinimo: 10,
    stockMaximo: 100,
    unidadMedida: 'und',
    tamanioPaquete: null,
    precioUnitario: 1200,
    descripcion: '',
    estado: 1,
    async save() {
      return this;
    }
  };

  let rollbackCount = 0;
  try {
    database.sequelize.transaction = async () => ({
      commit: async () => {},
      rollback: async () => {
        rollbackCount += 1;
      }
    });
    DetalleInsumoPreparadoInsumo.count = async () => 0;
    Insumo.findByPk = async () => mockInsumo;
    InsumoService.getById = async () => ({ ...mockInsumo });

    // Caso 1: stock = 100, stockMaximo = 99 -> BLOQUEADO (400)
    await assert.rejects(
      () => InsumoService.update(3050, { stockMinimo: 10, stockMaximo: 99 }),
      (err) => err.statusCode === 400 && /inferior al stock activo actual/i.test(err.message)
    );
    assert.equal(mockInsumo.stockMaximo, 100);
    assert.equal(rollbackCount, 1);

    // Caso 2: stock = 100, mantener stockMaximo = 100 -> PERMITIDO
    await InsumoService.update(3050, { stockMinimo: 15, stockMaximo: 100 });
    assert.equal(mockInsumo.stockMinimo, 15);
    assert.equal(mockInsumo.stockMaximo, 100);

    // Caso 3: stock = 100, subir stockMaximo a 150 -> PERMITIDO
    await InsumoService.update(3050, { stockMinimo: 15, stockMaximo: 150 });
    assert.equal(mockInsumo.stockMaximo, 150);

    // Caso 4: stock = 0 (sin stock activo), reducir stockMaximo a 50 -> PERMITIDO
    mockInsumo.stock = 0;
    await InsumoService.update(3050, { stockMinimo: 10, stockMaximo: 50 });
    assert.equal(mockInsumo.stockMaximo, 50);
  } finally {
    database.sequelize.transaction = origTx;
    Insumo.findByPk = origFindByPk;
    DetalleInsumoPreparadoInsumo.count = origDipiCount;
    InsumoService.getById = origGetById;
  }
});
