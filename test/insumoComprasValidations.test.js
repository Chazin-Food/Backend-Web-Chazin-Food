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
