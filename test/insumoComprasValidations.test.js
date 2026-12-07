const test = require('node:test');
const assert = require('node:assert/strict');

const models = require('../src/persistence/models');
const database = require('../src/persistence/config/db');
const InsumoService = require('../src/application/services/insumoService');
const InsumoPreparadoService = require('../src/application/services/insumoPreparadoService');
const CompraService = require('../src/application/services/compraService');
const ProveedorService = require('../src/application/services/proveedorService');
const TrazabilidadService = require('../src/application/services/trazabilidadService');
const { getColombiaDateISO } = require('../src/infrastructure/utils/colombiaDateUtils');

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

test('ProveedorService._mapProveedor preserva Distribuidor, Proveedor, Fabricante y Mayorista sin colapsar etiquetas', () => {
  const dist = ProveedorService._mapProveedor({
    idProveedor: 1,
    nombre: 'Distri Norte',
    idTipoProveedor: 2,
    clasificacion: JSON.stringify(['Distribuidor']),
    tipoProveedor: { idTipoProveedor: 2, nombre: 'Distribuidor' },
    estado: 1
  });
  assert.equal(dist.tipoProveedor, 'Distribuidor');
  assert.equal(dist.esDistribuidor, true);
  assert.equal(dist.esProveedor, false);

  const prov = ProveedorService._mapProveedor({
    idProveedor: 2,
    nombre: 'Prov Sur',
    idTipoProveedor: 2,
    clasificacion: JSON.stringify(['Proveedor']),
    tipoProveedor: { idTipoProveedor: 2, nombre: 'Distribuidor' },
    estado: 1
  });
  assert.equal(prov.tipoProveedor, 'Proveedor');
  assert.equal(prov.esProveedor, true);
  assert.equal(prov.esDistribuidor, false);

  const fab = ProveedorService._mapProveedor({
    idProveedor: 3,
    nombre: 'Fab Central',
    idTipoProveedor: 3,
    clasificacion: 'Fabricante, Mayorista',
    estado: 1
  });
  assert.equal(fab.esFabricante, true);
  assert.equal(fab.esMayorista, true);
  assert.equal(fab.tipoProveedor, 'Fabricante, Mayorista');
});

test('CompraService.cancelar valida fecha de hoy en Colombia, calcula IVA proporcional y maneja EN_ESPERA + CAMBIO_PRODUCTO + confirmarRecepcionDevolucion + confirmarReembolsoDevolucion', async () => {
  const { Compra, Insumo, LoteInsumo } = models;
  const origCompraFindByPk = Compra.findByPk;
  const origInsumoFindByPk = Insumo.findByPk;
  const origInsumoUpdate = Insumo.update;
  const origLoteFindAll = LoteInsumo.findAll;
  const origLoteUpdate = LoteInsumo.update;
  const origLoteCreate = LoteInsumo.create;
  const origTx = database.sequelize.transaction;
  const origTzCreate = TrazabilidadService.create;
  const origCompraGetById = CompraService.getById;

  const hoyCol = getColombiaDateISO();
  const insumoOrigen = { idInsumo: 10, nombre: 'Plátano', unidadMedida: 'Kg', stock: 20, stockMaximo: 100, estado: 1, eliminado: 0 };
  const insumoReemplazo = { idInsumo: 20, nombre: 'Pan bolita', unidadMedida: 'Paquete', stock: 5, stockMaximo: 100, estado: 1, eliminado: 0 };
  const compraMock = {
    idCompra: 901,
    numeroFactura: 'FAC-901',
    estado: 'RECIBIDA',
    motivoCancelacion: null,
    detallesCancelacion: null,
    fechaCancelacion: null,
    usuarioCancelacionId: null,
    proveedor: { idProveedor: 1, nombre: 'Carnes y Panes' },
    detalles: [
      { idInsumo: 10, cantidad: 10, precioUnitario: 2000, subtotal: 20000, iva: 3800, incluyeIva: 1, porcentajeIva: 19, insumo: insumoOrigen }
    ],
    lotes: [],
    async save() {
      return this;
    }
  };

  const createdLotes = [];
  try {
    database.sequelize.transaction = async () => ({
      LOCK: { UPDATE: 'UPDATE' },
      commit: async () => {},
      rollback: async () => {}
    });
    TrazabilidadService.create = async () => ({});
    LoteInsumo.findAll = async () => [];
    LoteInsumo.update = async () => [1];
    LoteInsumo.create = async (payload) => {
      createdLotes.push(payload);
      return payload;
    };
    Compra.findByPk = async () => compraMock;
    Insumo.findByPk = async (id) => (Number(id) === 10 ? insumoOrigen : Number(id) === 20 ? insumoReemplazo : null);
    Insumo.update = async (values, opts) => {
      const idIns = Number(opts?.where?.idInsumo);
      if (idIns === 10 && values.stock !== undefined) insumoOrigen.stock = values.stock;
      if (idIns === 20 && values.stock !== undefined) insumoReemplazo.stock = values.stock;
      return [1];
    };
    CompraService.getById = async () => ({
      idCompra: compraMock.idCompra,
      estado: compraMock.estado,
      detallesCancelacion: compraMock.detallesCancelacion
    });

    // Fecha pasada debe fallar
    await assert.rejects(
      () => CompraService.cancelar(901, {
        motivo: 'Cambio',
        detallesCancelacion: JSON.stringify({
          fecha: '2020-01-01',
          tipoOperacion: 'CAMBIO_PRODUCTO',
          estadoMercancia: 'EN_PROCESO',
          estadoDinero: 'PENDIENTE',
          items: [{ idInsumo: 10, cantidadCancelada: 5, tipoAccion: 'CAMBIO', insumoReemplazoId: 20, cantidadReemplazo: 8 }]
        })
      }),
      (err) => err.statusCode === 400 && /día de hoy/i.test(err.message)
    );

    // Registro EN_PROCESO -> compra pasa a EN_ESPERA sin mutar stock todavía, pero guarda IVA proporcional (3800 * 5/10 = 1900)
    const resEspera = await CompraService.cancelar(901, {
      motivo: 'Cambio a pan bolita',
      usuarioId: 1,
      detallesCancelacion: JSON.stringify({
        fecha: hoyCol,
        tipoOperacion: 'CAMBIO_PRODUCTO',
        estadoMercancia: 'EN_PROCESO',
        estadoDinero: 'PENDIENTE',
        items: [{ idInsumo: 10, cantidadCancelada: 5, tipoAccion: 'CAMBIO', insumoReemplazoId: 20, cantidadReemplazo: 8 }]
      })
    });
    assert.equal(resEspera.estado, 'EN_ESPERA');
    assert.equal(insumoOrigen.stock, 20);
    assert.equal(insumoReemplazo.stock, 5);
    const savedDet = JSON.parse(compraMock.detallesCancelacion);
    assert.equal(savedDet.subtotalRevertido, 10000);
    assert.equal(savedDet.ivaRevertido, 1900);
    assert.equal(savedDet.totalRevertidoConIva, 11900);

    // Confirmar recepción -> descuenta Plátano (20 - 5 = 15), suma Pan bolita (5 + 8 = 13), crea lote y pasa a DEVUELTA_PARCIAL
    const resRecepcion = await CompraService.confirmarRecepcionDevolucion(901, { usuarioId: 1 });
    assert.equal(resRecepcion.estado, 'DEVUELTA_PARCIAL');
    assert.equal(insumoOrigen.stock, 15);
    assert.equal(insumoReemplazo.stock, 13);
    assert.equal(resRecepcion.stockMovimientos.salidas.length, 1);
    assert.equal(resRecepcion.stockMovimientos.entradas.length, 1);
    assert.equal(resRecepcion.stockMovimientos.entradas[0].nombre, 'Pan bolita');
    assert.equal(createdLotes.length, 1);
    assert.equal(createdLotes[0].idInsumo, 20);

    // Confirmar reembolso de dinero -> cierra ciclo de dinero
    await CompraService.confirmarReembolsoDevolucion(901, { metodoReembolso: 'Transferencia', referencia: 'REF-123' });
    const detFinal = JSON.parse(compraMock.detallesCancelacion);
    assert.equal(detFinal.estadoDinero, 'REEMBOLSADO');
    assert.equal(detFinal.cicloDineroCerrado, true);
    assert.equal(detFinal.referenciaReembolso, 'REF-123');
  } finally {
    Compra.findByPk = origCompraFindByPk;
    Insumo.findByPk = origInsumoFindByPk;
    Insumo.update = origInsumoUpdate;
    LoteInsumo.findAll = origLoteFindAll;
    LoteInsumo.update = origLoteUpdate;
    LoteInsumo.create = origLoteCreate;
    database.sequelize.transaction = origTx;
    TrazabilidadService.create = origTzCreate;
    CompraService.getById = origCompraGetById;
  }
});

test('CompraService._validarReemplazosAntesDeAplicar bloquea si el insumo de reemplazo tiene stock lleno o excede stockMaximo', async () => {
  const { Insumo } = models;
  const origInsumoFindByPk = Insumo.findByPk;

  try {
    Insumo.findByPk = async (id) => {
      if (Number(id) === 50) {
        return {
          idInsumo: 50,
          nombre: 'Queso Mozzarella',
          unidadMedida: 'Kg',
          stock: 40,
          stockMaximo: 40,
          descripcion: '',
          eliminado: 0
        };
      }
      if (Number(id) === 51) {
        return {
          idInsumo: 51,
          nombre: 'Tocineta',
          unidadMedida: 'Kg',
          stock: 15,
          stockMaximo: 20,
          descripcion: '',
          eliminado: 0
        };
      }
      return null;
    };

    // Caso 1: Stock lleno (40 / 40) -> mensaje indica no tiene stock disponible y editar stock máximo o cambiar insumo
    await assert.rejects(
      () =>
        CompraService._validarReemplazosAntesDeAplicar([
          {
            idInsumo: 10,
            cantidadCancelada: 2,
            tipoCompensacion: 'CAMBIO_PRODUCTO',
            insumoReemplazoId: 50,
            cantidadReemplazo: 2
          }
        ]),
      (err) =>
        err.statusCode === 400 &&
        /no tiene stock disponible/i.test(err.message) &&
        /Edita el stock m[aá]ximo.*cambia de insumo/i.test(err.message)
    );

    // Caso 2: Varios ítems hacia el mismo reemplazo superan el espacio disponible (15 + 3 + 4 = 22 > 20)
    await assert.rejects(
      () =>
        CompraService._validarReemplazosAntesDeAplicar([
          {
            idInsumo: 10,
            cantidadCancelada: 3,
            tipoCompensacion: 'CAMBIO_PRODUCTO',
            insumoReemplazoId: 51,
            cantidadReemplazo: 3
          },
          {
            idInsumo: 11,
            cantidadCancelada: 4,
            tipoCompensacion: 'CAMBIO_PRODUCTO',
            insumoReemplazoId: 51,
            cantidadReemplazo: 4
          }
        ]),
      (err) =>
        err.statusCode === 400 &&
        /excede su stock m[aá]ximo/i.test(err.message) &&
        /espacio disponible: 5/i.test(err.message)
    );

    // Caso 3: Dentro del cupo disponible (15 + 5 = 20) -> permitido
    await CompraService._validarReemplazosAntesDeAplicar([
      {
        idInsumo: 10,
        cantidadCancelada: 5,
        tipoCompensacion: 'CAMBIO_PRODUCTO',
        insumoReemplazoId: 51,
        cantidadReemplazo: 5
      }
    ]);
  } finally {
    Insumo.findByPk = origInsumoFindByPk;
  }
});

test('CompraService.cancelar ejecuta cambio inmediato (RECIBIDO + NO_APLICA) actualizando stock, lotes, inversión neta y bloqueando reembolso inválido', async () => {
  const { Compra, Insumo, LoteInsumo } = models;
  const origCompraFindByPk = Compra.findByPk;
  const origInsumoFindByPk = Insumo.findByPk;
  const origInsumoUpdate = Insumo.update;
  const origLoteFindAll = LoteInsumo.findAll;
  const origLoteUpdate = LoteInsumo.update;
  const origLoteCreate = LoteInsumo.create;
  const origTx = database.sequelize.transaction;
  const origTzCreate = TrazabilidadService.create;
  const origCompraGetById = CompraService.getById;

  const hoyCol = getColombiaDateISO();
  const platanos = { idInsumo: 301, nombre: 'platanos', unidadMedida: 'Kg', stock: 10, stockMaximo: 50, estado: 1, eliminado: 0 };
  const zanahoria = { idInsumo: 302, nombre: 'Zanahoria Fresca', unidadMedida: 'Kg', stock: 4, stockMaximo: 25, estado: 1, eliminado: 0 };
  const loteOrigen = { idLote: 801, idCompra: 921, idInsumo: 301, cantidadDisponible: 10, estado: 'ACTIVO' };
  const compraMock = {
    idCompra: 921,
    numeroFactura: 'fac-0921',
    total: 10000,
    estado: 'RECIBIDA',
    motivoCancelacion: null,
    detallesCancelacion: null,
    fechaCancelacion: null,
    usuarioCancelacionId: null,
    proveedor: { idProveedor: 2, nombre: 'Distribuidora Avícola San Jerónimo' },
    detalles: [
      { idInsumo: 301, cantidad: 10, precioUnitario: 1000, subtotal: 10000, iva: 0, incluyeIva: 0, porcentajeIva: 0, insumo: platanos }
    ],
    lotes: [loteOrigen],
    async save() {
      return this;
    }
  };

  let commits = 0;
  let rollbacks = 0;
  const createdLotes = [];
  const tzEvents = [];

  try {
    database.sequelize.transaction = async () => ({
      LOCK: { UPDATE: 'UPDATE' },
      finished: false,
      async commit() { this.finished = true; commits += 1; },
      async rollback() { this.finished = true; rollbacks += 1; }
    });
    TrazabilidadService.create = async (p) => { tzEvents.push(p); return {}; };
    LoteInsumo.findAll = async () => [loteOrigen];
    LoteInsumo.update = async (values) => {
      Object.assign(loteOrigen, values);
      return [1];
    };
    LoteInsumo.create = async (payload) => {
      createdLotes.push(payload);
      return payload;
    };
    Compra.findByPk = async () => compraMock;
    Insumo.findByPk = async (id) => (Number(id) === 301 ? platanos : Number(id) === 302 ? zanahoria : null);
    Insumo.update = async (values, opts) => {
      const idIns = Number(opts?.where?.idInsumo);
      if (idIns === 301 && values.stock !== undefined) platanos.stock = values.stock;
      if (idIns === 302 && values.stock !== undefined) zanahoria.stock = values.stock;
      return [1];
    };
    CompraService.getById = async () => ({
      idCompra: compraMock.idCompra,
      estado: compraMock.estado,
      total: compraMock.total,
      detallesCancelacion: JSON.parse(compraMock.detallesCancelacion)
    });

    const res = await CompraService.cancelar(921, {
      motivo: 'Cambio de producto acordado',
      usuarioId: 1,
      tipoCompensacion: 'CAMBIO_PRODUCTO',
      detallesCancelacion: {
        tipoOperacion: 'CAMBIO_PRODUCTO',
        fecha: hoyCol,
        estadoMercancia: 'RECIBIDO',
        estadoDinero: 'NO_APLICA',
        montoReembolsado: 0,
        items: [
          {
            idInsumo: 301,
            nombre: 'platanos',
            cantidadCancelada: 10,
            tipoAccion: 'CAMBIO',
            tipoCompensacion: 'CAMBIO_PRODUCTO',
            insumoReemplazoId: 302,
            cantidadReemplazo: 10
          }
        ]
      }
    });

    assert.equal(commits, 1);
    assert.equal(rollbacks, 0);
    assert.equal(res.estado, 'CANCELADA');
    assert.equal(platanos.stock, 0);
    assert.equal(loteOrigen.cantidadDisponible, 0);
    assert.equal(loteOrigen.estado, 'AGOTADO');
    assert.equal(zanahoria.stock, 14);
    assert.equal(createdLotes.length, 1);
    assert.equal(createdLotes[0].idInsumo, 302);
    assert.equal(createdLotes[0].cantidad, 10);
    assert.equal(res.stockMovimientos.salidas.length, 1);
    assert.equal(res.stockMovimientos.entradas.length, 1);
    assert.equal(tzEvents.length, 2);

    // Coherencia contable: cambio de producto sin reembolso conserva inversión neta = 10000
    assert.equal(
      CompraService.calcularInversionNetaCompra(res.estado, res.total, res.detallesCancelacion),
      10000
    );
    assert.equal(
      CompraService.calcularInversionNetaCompra('CANCELADA', 10000, { estadoDinero: 'REEMBOLSADO', montoReembolsado: 10000 }),
      0
    );
    assert.equal(
      CompraService.calcularInversionNetaCompra('DEVUELTA_PARCIAL', 10000, { estadoDinero: 'REEMBOLSADO', montoReembolsado: 4000 }),
      6000
    );
    assert.equal(
      CompraService.calcularInversionNetaCompra('CANCELADA', 10000, null),
      0
    );

    // No debe permitir marcar dinero recibido cuando estadoDinero es NO_APLICA
    await assert.rejects(
      () => CompraService.confirmarReembolsoDevolucion(921),
      (err) => err.statusCode === 400 && /sin reembolso monetario/i.test(err.message)
    );
  } finally {
    Compra.findByPk = origCompraFindByPk;
    Insumo.findByPk = origInsumoFindByPk;
    Insumo.update = origInsumoUpdate;
    LoteInsumo.findAll = origLoteFindAll;
    LoteInsumo.update = origLoteUpdate;
    LoteInsumo.create = origLoteCreate;
    database.sequelize.transaction = origTx;
    TrazabilidadService.create = origTzCreate;
    CompraService.getById = origCompraGetById;
  }
});

test('CompraService.cancelar rechaza cantidades excesivas, reembolsos mayores al total, reemplazos inactivos y hace rollback si falla inventario', async () => {
  const { Compra, Insumo, LoteInsumo } = models;
  const origCompraFindByPk = Compra.findByPk;
  const origInsumoFindByPk = Insumo.findByPk;
  const origInsumoUpdate = Insumo.update;
  const origLoteFindAll = LoteInsumo.findAll;
  const origTx = database.sequelize.transaction;

  const hoyCol = getColombiaDateISO();
  let rollbacks = 0;

  const makeCompraMock = () => ({
    idCompra: 922,
    numeroFactura: 'fac-0922',
    total: 10000,
    estado: 'RECIBIDA',
    detallesCancelacion: null,
    proveedor: { idProveedor: 1, nombre: 'Proveedor Test' },
    detalles: [
      { idInsumo: 301, cantidad: 5, precioUnitario: 2000, subtotal: 10000, iva: 0, insumo: { idInsumo: 301, nombre: 'Plátano' } }
    ],
    lotes: [],
    async save() { return this; }
  });

  try {
    database.sequelize.transaction = async () => ({
      LOCK: { UPDATE: 'UPDATE' },
      finished: false,
      async commit() { this.finished = true; },
      async rollback() { this.finished = true; rollbacks += 1; }
    });
    Compra.findByPk = async () => makeCompraMock();
    LoteInsumo.findAll = async () => [];

    // 1. Cantidad cancelada > comprada
    await assert.rejects(
      () => CompraService.cancelar(922, {
        motivo: 'Exceso',
        detallesCancelacion: {
          fecha: hoyCol,
          estadoMercancia: 'RECIBIDO',
          estadoDinero: 'REEMBOLSADO',
          items: [{ idInsumo: 301, cantidadCancelada: 9, tipoAccion: 'REEMBOLSO' }]
        }
      }),
      (err) => err.statusCode === 400 && /supera la cantidad comprada/i.test(err.message)
    );

    // 2. Reembolso mayor al total de compra
    await assert.rejects(
      () => CompraService.cancelar(922, {
        motivo: 'Reembolso inflado',
        detallesCancelacion: {
          fecha: hoyCol,
          estadoMercancia: 'RECIBIDO',
          estadoDinero: 'REEMBOLSADO',
          montoReembolsado: 25000,
          items: [{ idInsumo: 301, cantidadCancelada: 5, tipoAccion: 'REEMBOLSO' }]
        }
      }),
      (err) => err.statusCode === 400 && /no puede superar el total/i.test(err.message)
    );

    // 3. Reemplazo inactivo
    Insumo.findByPk = async (id) => (Number(id) === 399
      ? { idInsumo: 399, nombre: 'Insumo Inactivo', estado: 0, eliminado: 0, stock: 0, stockMaximo: 50 }
      : { idInsumo: 301, nombre: 'Plátano', estado: 1, eliminado: 0, stock: 5, stockMaximo: 50 });

    await assert.rejects(
      () => CompraService.cancelar(922, {
        motivo: 'Cambio inválido',
        detallesCancelacion: {
          fecha: hoyCol,
          estadoMercancia: 'RECIBIDO',
          estadoDinero: 'NO_APLICA',
          items: [{ idInsumo: 301, cantidadCancelada: 5, tipoAccion: 'CAMBIO', insumoReemplazoId: 399, cantidadReemplazo: 5 }]
        }
      }),
      (err) => err.statusCode === 400 && /inactivo/i.test(err.message)
    );

    // 4. Error de BD al actualizar stock debe propagar y hacer rollback (no tragar el error)
    Insumo.update = async () => { throw new Error('DB_WRITE_FAILED'); };
    const rollbacksBeforeDbErr = rollbacks;
    await assert.rejects(
      () => CompraService.cancelar(922, {
        motivo: 'Error stock',
        detallesCancelacion: {
          fecha: hoyCol,
          estadoMercancia: 'RECIBIDO',
          estadoDinero: 'REEMBOLSADO',
          montoReembolsado: 10000,
          items: [{ idInsumo: 301, cantidadCancelada: 5, tipoAccion: 'REEMBOLSO' }]
        }
      }),
      /DB_WRITE_FAILED/
    );
    assert.ok(rollbacks > rollbacksBeforeDbErr);

    // 5. Confirmar reembolso en compra sin devolución previa debe fallar con 400
    await assert.rejects(
      () => CompraService.confirmarReembolsoDevolucion(922),
      (err) => err.statusCode === 400 && /no tiene una devolución/i.test(err.message)
    );
  } finally {
    Compra.findByPk = origCompraFindByPk;
    Insumo.findByPk = origInsumoFindByPk;
    Insumo.update = origInsumoUpdate;
    LoteInsumo.findAll = origLoteFindAll;
    database.sequelize.transaction = origTx;
  }
});
