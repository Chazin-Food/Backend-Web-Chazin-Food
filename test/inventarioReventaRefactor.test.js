const test = require('node:test');
const assert = require('node:assert/strict');

const {
  normalizeUnit,
  parsePackageSize,
  convertUnits,
  isCommercialBottledDrinkName,
  resolveInventoryItemType
} = require('../src/infrastructure/utils/unitUtils');
const models = require('../src/persistence/models');
const InsumoService = require('../src/application/services/insumoService');
const ProductService = require('../src/application/services/productService');
const FichaTecnicaService = require('../src/application/services/fichaTecnicaService');
const CompraService = require('../src/application/services/compraService');
const DashboardService = require('../src/application/services/dashboardService');

test('unitUtils: normaliza variantes dispares a códigos canónicos y convierte peso/volumen/empaques', () => {
  assert.equal(normalizeUnit('Unidad'), 'und');
  assert.equal(normalizeUnit('und — unidad'), 'und');
  assert.equal(normalizeUnit('Kg'), 'kg');
  assert.equal(normalizeUnit('g'), 'gr');
  assert.equal(normalizeUnit('Gr'), 'gr');
  assert.equal(normalizeUnit('Paquete'), 'paq');
  assert.equal(normalizeUnit('porcion'), 'porción');
  assert.equal(normalizeUnit('L'), 'lt');
  assert.equal(normalizeUnit('Ml'), 'ml');

  assert.equal(parsePackageSize('1x12'), 12);
  assert.equal(parsePackageSize('24 und'), 24);
  assert.equal(convertUnits(500, 'g', 'kg'), 0.5);
  assert.equal(convertUnits(1, 'lb', 'gr'), 453.592);
  assert.equal(convertUnits(12, 'und', 'paq', { tamanioPaquete: '1x12' }), 1);
  assert.equal(convertUnits(2, 'paq', 'und', { tamanioPaquete: '1x6' }), 12);

  assert.equal(isCommercialBottledDrinkName('Gaseosa Naranja Postobón 400ml'), true);
  assert.equal(isCommercialBottledDrinkName('Agua Cristal sin Gas 600ml'), true);
  assert.equal(isCommercialBottledDrinkName('Salsa BBQ Ahumada'), false);
  assert.equal(isCommercialBottledDrinkName('Aguacate Hass'), false);

  assert.equal(resolveInventoryItemType({ esProducto: 1 }), 'PRODUCTO_REVENTA');
  assert.equal(resolveInventoryItemType({ esProducto: 0 }), 'INSUMO_COCINA');
});

test('InsumoService.getAll filtra por tipoItem (INSUMO_COCINA vs PRODUCTO_REVENTA vs TODOS) incluso en bebidas históricas con esProducto=0', async () => {
  const { Insumo } = models;
  const origFindAll = Insumo.findAll;
  const origGetComprasMap = InsumoService.getComprasMap;
  const origGetPreparadoSet = InsumoService.getPreparadoSet;
  const origCheckVenc = InsumoService.checkVencimientos;

  try {
    InsumoService.checkVencimientos = async () => [];
    InsumoService.getComprasMap = async () => new Map();
    InsumoService.getPreparadoSet = async () => new Set();
    Insumo.findAll = async () => [
      { idInsumo: 1, nombre: 'Carne Res', unidadMedida: 'Kg', esProducto: 0, stock: 10, stockMinimo: 2, stockMaximo: 50, estado: 1, lotes: [] },
      { idInsumo: 29, nombre: 'Coca-Cola Original 400ml', unidadMedida: 'und', esProducto: 0, stock: 50, stockMinimo: 10, stockMaximo: 100, precioVenta: 4500, estado: 1, categoria: { nombre: 'Bebidas Embotelladas' }, lotes: [] },
      { idInsumo: 48, nombre: 'Gaseosa Naranja Postobón 400ml', unidadMedida: 'Unidad', esProducto: 0, stock: 30, stockMinimo: 10, stockMaximo: 80, precioVenta: 4500, estado: 1, categoria: { nombre: 'Salsas y Aderezos' }, lotes: [] }
    ];

    const soloCocina = await InsumoService.getAll({ tipoItem: 'INSUMO_COCINA' });
    assert.equal(soloCocina.length, 1);
    assert.equal(soloCocina[0].idInsumo, 1);
    assert.equal(soloCocina[0].tipoItem, 'INSUMO_COCINA');
    assert.equal(soloCocina[0].unidadMedida, 'kg');

    const soloReventa = await InsumoService.getAll({ tipoItem: 'PRODUCTO_REVENTA' });
    assert.equal(soloReventa.length, 2);
    assert.ok(soloReventa.every((r) => r.tipoItem === 'PRODUCTO_REVENTA' && r.esProducto === 1));
    assert.equal(soloReventa[1].unidadMedida, 'und');

    const todos = await InsumoService.getAll({ tipoItem: 'TODOS' });
    assert.equal(todos.length, 3);
  } finally {
    Insumo.findAll = origFindAll;
    InsumoService.getComprasMap = origGetComprasMap;
    InsumoService.getPreparadoSet = origGetPreparadoSet;
    InsumoService.checkVencimientos = origCheckVenc;
  }
});

test('ProductService._syncResaleInventoryInsumo crea y vincula SKU de inventario para Producto de Reventa sin receta culinaria', async () => {
  const { Insumo, CategoriaInsumo } = models;
  const origCatFindAll = CategoriaInsumo.findAll;
  const origInsFindByPk = Insumo.findByPk;
  const origInsFindOne = Insumo.findOne;
  const origInsCreate = Insumo.create;

  let createdInsumoPayload = null;
  let productSaved = false;
  const mockProduct = {
    idProducto: 99,
    idCategoriaProducto: 4,
    categoria: 'Bebidas',
    nombre: 'Gaseosa Ginger 400ml',
    precio: 4500,
    descripcion: 'Bebida embotellada',
    estado: 1,
    idInsumoInventario: null,
    async save() {
      productSaved = true;
      return this;
    }
  };

  try {
    CategoriaInsumo.findAll = async () => [
      { idCategoriaInsumo: 4, nombre: 'Salsas y Aderezos' },
      { idCategoriaInsumo: 5, nombre: 'Bebidas Embotelladas' }
    ];
    Insumo.findByPk = async () => null;
    Insumo.findOne = async () => null;
    Insumo.create = async (payload) => {
      createdInsumoPayload = payload;
      return { idInsumo: 501, ...payload };
    };

    const synced = await ProductService._syncResaleInventoryInsumo(mockProduct, {
      precioCompra: 2400,
      unidadMedida: 'Unidad',
      stockMinimo: 10,
      stockMaximo: 60,
      controlarStock: true,
      idProveedor: 3
    });

    assert.equal(synced.idInsumo, 501);
    assert.equal(createdInsumoPayload.esProducto, 1);
    assert.equal(createdInsumoPayload.idCategoriaInsumo, 5); // Bebidas Embotelladas, NUNCA Salsas (4)
    assert.equal(createdInsumoPayload.unidadMedida, 'und');
    assert.equal(createdInsumoPayload.precioUnitario, 2400);
    assert.equal(createdInsumoPayload.precioVenta, 4500);
    assert.equal(createdInsumoPayload.stockMinimo, 10);
    assert.equal(createdInsumoPayload.stockMaximo, 60);
    assert.equal(mockProduct.idInsumoInventario, 501);
    assert.equal(productSaved, true);
  } finally {
    CategoriaInsumo.findAll = origCatFindAll;
    Insumo.findByPk = origInsFindByPk;
    Insumo.findOne = origInsFindOne;
    Insumo.create = origInsCreate;
  }
});

test('FichaTecnicaService rechaza ingredientes de tipo PRODUCTO_REVENTA (esProducto=1) en recetas de cocina', async () => {
  const { Product, FichaTecnica, Insumo, DetalleFichaInsumo } = models;
  const origProdFindByPk = Product.findByPk;
  const origFichaFindOne = FichaTecnica.findOne;
  const origInsFindAll = Insumo.findAll;
  const origDetDestroy = DetalleFichaInsumo.destroy;

  let destroyCalled = false;
  try {
    Product.findByPk = async () => ({
      idProducto: 1,
      nombre: 'Hamburguesa Clásica',
      categoria: 'Hamburguesas',
      tipoProducto: 'ELABORADO',
      configuracionCombo: null
    });
    FichaTecnica.findOne = async () => ({
      idFichaTecnica: 10,
      idVariante: 0,
      estado: 1,
      detalles: [],
      async update() { return this; }
    });
    Insumo.findAll = async () => [
      { idInsumo: 29, nombre: 'Coca-Cola Original 400ml', esProducto: 1 }
    ];
    DetalleFichaInsumo.destroy = async () => {
      destroyCalled = true;
    };

    await assert.rejects(
      () => FichaTecnicaService.saveForProducto(1, {
        procedimiento: 'Cocinar carne',
        detalles: [{ idInsumo: 29, cantidad: 1, unidadMedida: 'und' }]
      }),
      (err) => err.statusCode === 400 && /reventa/i.test(err.message)
    );
    assert.equal(destroyCalled, false);
  } finally {
    Product.findByPk = origProdFindByPk;
    FichaTecnica.findOne = origFichaFindOne;
    Insumo.findAll = origInsFindAll;
    DetalleFichaInsumo.destroy = origDetDestroy;
  }
});

test('CompraService.getAll clasifica compras en INSUMOS, REVENTA y MIXTA y soporta filtro tipoCompra', async () => {
  const { Compra } = models;
  const origFindAll = Compra.findAll;

  try {
    Compra.findAll = async () => [
      {
        idCompra: 101,
        idProveedor: 1,
        numeroFactura: 'FAC-101',
        total: 50000,
        estado: 'RECIBIDA',
        proveedor: { idProveedor: 1, nombre: 'Carnes Medellín' },
        detalles: [{ idDetalleCompra: 1, idInsumo: 14, cantidad: 2, precioUnitario: 25000, subtotal: 50000, insumo: { idInsumo: 14, nombre: 'Carne Molida', unidadMedida: 'Kg', esProducto: 0, stock: 10, stockMinimo: 2, stockMaximo: 40 } }]
      },
      {
        idCompra: 102,
        idProveedor: 2,
        numeroFactura: 'FAC-102',
        total: 42000,
        estado: 'RECIBIDA',
        proveedor: { idProveedor: 2, nombre: 'Postobón S.A.' },
        detalles: [{ idDetalleCompra: 2, idInsumo: 48, cantidad: 20, precioUnitario: 2100, subtotal: 42000, insumo: { idInsumo: 48, nombre: 'Gaseosa Naranja 400ml', unidadMedida: 'Unidad', esProducto: 1, precioVenta: 4500, stock: 20, stockMinimo: 10, stockMaximo: 80 } }]
      },
      {
        idCompra: 103,
        idProveedor: 3,
        numeroFactura: 'FAC-103',
        total: 70000,
        estado: 'RECIBIDA',
        proveedor: { idProveedor: 3, nombre: 'Distribuidora Mixta' },
        detalles: [
          { idDetalleCompra: 3, idInsumo: 14, cantidad: 1, precioUnitario: 28000, subtotal: 28000, insumo: { idInsumo: 14, nombre: 'Carne Molida', unidadMedida: 'kg', esProducto: 0, stock: 10, stockMinimo: 2, stockMaximo: 40 } },
          { idDetalleCompra: 4, idInsumo: 48, cantidad: 20, precioUnitario: 2100, subtotal: 42000, insumo: { idInsumo: 48, nombre: 'Gaseosa Naranja 400ml', unidadMedida: 'und', esProducto: 1, precioVenta: 4500, stock: 20, stockMinimo: 10, stockMaximo: 80 } }
        ]
      }
    ];

    const all = await CompraService.getAll({});
    assert.equal(all[0].tipoCompra, 'INSUMOS');
    assert.equal(all[0].detalles[0].insumo.unidadMedida, 'kg');
    assert.equal(all[1].tipoCompra, 'REVENTA');
    assert.equal(all[1].detalles[0].insumo.unidadMedida, 'und');
    assert.equal(all[2].tipoCompra, 'MIXTA');
    assert.equal(all[2].resumenTipos.totalInsumosCocina, 1);
    assert.equal(all[2].resumenTipos.totalProductosReventa, 1);

    const soloReventa = await CompraService.getAll({ tipoCompra: 'REVENTA' });
    assert.equal(soloReventa.length, 1);
    assert.equal(soloReventa[0].idCompra, 102);

    const soloMixtas = await CompraService.getAll({ tipoCompra: 'MIXTA' });
    assert.equal(soloMixtas.length, 1);
    assert.equal(soloMixtas[0].idCompra, 103);
  } finally {
    Compra.findAll = origFindAll;
  }
});

test('DashboardService._getInsumosStockCritico consulta columnas reales de LoteInsumo y separa alertas de Insumos Cocina vs Productos Reventa', async () => {
  const { Insumo } = models;
  const origFindAll = Insumo.findAll;
  let capturedIncludeAttrs = null;

  try {
    Insumo.findAll = async (opts) => {
      const lotesInclude = (opts.include || []).find((inc) => inc.as === 'lotes');
      capturedIncludeAttrs = lotesInclude?.attributes || [];
      return [
        {
          idInsumo: 14,
          nombre: 'Carne Molida',
          stock: 2,
          stockMinimo: 5,
          stockMaximo: 50,
          unidadMedida: 'Kg',
          esProducto: 0,
          descripcion: '',
          lotes: [{ idLote: 1, idInsumo: 14, cantidad: 2, cantidadDisponible: 2, fechaVencimiento: '2099-12-31', estado: 'ACTIVO' }]
        },
        {
          idInsumo: 48,
          nombre: 'Gaseosa Naranja 400ml',
          stock: 4,
          stockMinimo: 10,
          stockMaximo: 80,
          unidadMedida: 'Unidad',
          esProducto: 0,
          descripcion: '',
          lotes: [{ idLote: 2, idInsumo: 48, cantidad: 4, cantidadDisponible: 4, fechaVencimiento: '2099-12-31', estado: 'ACTIVO' }]
        },
        {
          idInsumo: 12,
          nombre: 'Sal de Cocina',
          stock: 0,
          stockMinimo: 5,
          stockMaximo: 50,
          unidadMedida: 'kg',
          esProducto: 0,
          descripcion: '[SIN_CONTROL_STOCK] Insumo libre',
          lotes: []
        }
      ];
    };

    const criticos = await DashboardService._getInsumosStockCritico('2026-12-07');
    assert.ok(capturedIncludeAttrs.includes('cantidad'));
    assert.ok(capturedIncludeAttrs.includes('cantidadDisponible'));
    assert.equal(capturedIncludeAttrs.includes('cantidadActual'), false);

    assert.equal(criticos.length, 2);
    const cocina = criticos.find((c) => c.idInsumo === 14);
    const reventa = criticos.find((c) => c.idInsumo === 48);
    assert.equal(cocina.tipoItem, 'INSUMO_COCINA');
    assert.equal(cocina.unidadMedida, 'kg');
    assert.equal(reventa.tipoItem, 'PRODUCTO_REVENTA');
    assert.equal(reventa.unidadMedida, 'und');
  } finally {
    Insumo.findAll = origFindAll;
  }
});

test('ProductService valida reglas de asociación e inventario en productos REVENTA (homólogo a Insumo)', async () => {
  const { Product, Insumo, LoteInsumo, DetalleVentaProducto, DetalleCompraInsumo, ComboProducto, Variante } = models;
  const origProdFindByPk = Product.findByPk;
  const origInsFindByPk = Insumo.findByPk;
  const origVarFindAll = Variante.findAll;
  const origDetVentaCount = DetalleVentaProducto.count;
  const origDetCompraCount = DetalleCompraInsumo.count;
  const origLoteCount = LoteInsumo.count;
  const origComboCount = ComboProducto.count;

  try {
    const mockProduct = {
      idProducto: 88,
      idCategoriaProducto: 7,
      categoria: 'snacks',
      nombre: 'Papitas Lays',
      precio: 2500,
      estado: 1,
      tipoProducto: 'REVENTA',
      idInsumoInventario: 601,
      async save() { return this; }
    };
    const mockInsumo = {
      idInsumo: 601,
      nombre: 'Papitas Lays',
      stock: 25,
      stockMinimo: 5,
      stockMaximo: 50,
      unidadMedida: 'und',
      descripcion: '',
      esProducto: 1
    };

    Product.findByPk = async () => mockProduct;
    Insumo.findByPk = async () => mockInsumo;
    Variante.findAll = async () => [];
    DetalleVentaProducto.count = async () => 0;
    DetalleCompraInsumo.count = async () => 1;
    LoteInsumo.count = async () => 1;
    ComboProducto.count = async () => 0;

    await assert.rejects(
      () => ProductService.updateProduct(88, { nombre: 'Papitas Otro Nombre' }),
      (err) => err.statusCode === 400 && /nombre/i.test(err.message)
    );

    await assert.rejects(
      () => ProductService.updateProduct(88, { unidadMedida: 'paq' }),
      (err) => err.statusCode === 400 && /unidad de medida/i.test(err.message)
    );

    await assert.rejects(
      () => ProductService.updateProduct(88, { estado: 0 }),
      (err) => err.statusCode === 400 && /desactivar/i.test(err.message)
    );

    await assert.rejects(
      () => ProductService.updateProduct(88, { stockMaximo: 10 }),
      (err) => err.statusCode === 400 && /stock máximo/i.test(err.message)
    );

    await assert.rejects(
      () => ProductService.updateProduct(88, { precioCompra: -100 }),
      (err) => err.statusCode === 400 && /costo de compra/i.test(err.message)
    );
  } finally {
    Product.findByPk = origProdFindByPk;
    Insumo.findByPk = origInsFindByPk;
    Variante.findAll = origVarFindAll;
    DetalleVentaProducto.count = origDetVentaCount;
    DetalleCompraInsumo.count = origDetCompraCount;
    LoteInsumo.count = origLoteCount;
    ComboProducto.count = origComboCount;
  }
});
