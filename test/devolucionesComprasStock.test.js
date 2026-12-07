const test = require('node:test');
const assert = require('node:assert/strict');

const models = require('../src/persistence/models');
const DevolucionService = require('../src/application/services/devolucionService');
const InsumoService = require('../src/application/services/insumoService');
const CompraService = require('../src/application/services/compraService');
const VentaService = require('../src/application/services/ventaService');
const WompiService = require('../src/application/services/wompiService');
const TrazabilidadService = require('../src/application/services/trazabilidadService');
const database = require('../src/persistence/config/db');

const ADMIN_USER = { idUsuario: 1, idRol: 1, rol: 'Administrador' };

function stubbed(target, key, fn, restores) {
  const orig = target[key];
  target[key] = fn;
  restores.push(() => {
    target[key] = orig;
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// MÓDULO 1: GESTIÓN DE DEVOLUCIONES (Individual, Reemplazo Libre, Solo Reembolso, Trazabilidad)
// ═══════════════════════════════════════════════════════════════════════════

test('M1: checkVentaElegibilidad soporta devolución parcial por producto individual y bloquea cuando se agotan unidades', async () => {
  const restores = [];
  const ahora = new Date();
  const baseVenta = {
    idVenta: 500,
    fechaVenta: ahora,
    estadoEntrega: 'ENTREGADO',
    estadoAprobacion: 'APROBADO',
    subtotal: 40000,
    total: 36000, // 10% descuento fidelidad
    observaciones: JSON.stringify({ tipoEntrega: 'Domicilio', aceptaPoliticaDevoluciones: true }),
    cliente: { idCliente: 10, nombre: 'Laura', apellidos: 'Gómez', documento: '101010', telefono: '3001234567' },
    detalles: [
      {
        idDetalleVenta: 901,
        idVariante: 11,
        cantidad: 2,
        precioUnitario: 15000,
        subtotal: 30000,
        variante: { idVariante: 11, idProducto: 1, nombre: 'Clásica', producto: { idProducto: 1, nombre: 'Hamburguesa Chazin' } },
        adiciones: [{ idAdicion: 19, cantidad: 2, precio: 2500, subtotal: 5000, adicion: { idInsumo: 19, nombre: 'Queso Cheddar', precioAdicion: 2500 } }]
      },
      {
        idDetalleVenta: 902,
        idVariante: 12,
        cantidad: 1,
        precioUnitario: 10000,
        subtotal: 10000,
        variante: { idVariante: 12, idProducto: 2, nombre: 'Regular', producto: { idProducto: 2, nombre: 'Papas Chazin' } },
        adiciones: []
      }
    ],
    devoluciones: [
      {
        idDevolucion: 70,
        estado: 'APROBADA',
        productosDevueltos: JSON.stringify([{ idDetalleVenta: 901, cantidad: 1 }])
      }
    ],
    get() { return this; }
  };

  try {
    stubbed(models.Venta, 'findByPk', async () => baseVenta, restores);
    const resParcial = await DevolucionService.checkVentaElegibilidad(500, ADMIN_USER);
    assert.equal(resParcial.elegible, true, 'Debe seguir elegible si aún quedan unidades sin devolver');
    const prod1 = resParcial.productos.find((p) => p.idDetalleVenta === 901);
    const prod2 = resParcial.productos.find((p) => p.idDetalleVenta === 902);
    assert.equal(prod1.cantidadYaDevuelta, 1);
    assert.equal(prod1.cantidadDisponibleDevolver, 1);
    assert.equal(prod1.precioUnitarioConAdiciones, 17500);
    assert.equal(prod2.cantidadDisponibleDevolver, 1);

    // Si todas las unidades ya fueron devueltas, queda no elegible
    baseVenta.devoluciones = [
      {
        idDevolucion: 70,
        estado: 'COMPLETADA',
        productosDevueltos: JSON.stringify([
          { idDetalleVenta: 901, cantidad: 2 },
          { idDetalleVenta: 902, cantidad: 1 }
        ])
      }
    ];
    const resAgotada = await DevolucionService.checkVentaElegibilidad(500, ADMIN_USER);
    assert.equal(resAgotada.elegible, false);
    assert.equal(resAgotada.tieneDevolucionActiva, true);
  } finally {
    restores.reverse().forEach((r) => r());
  }
});

test('M1: Solo reembolso de dinero oculta/limpia reemplazo, acepta Reversión Wompi y calcula monto exacto pagado', async () => {
  const restores = [];
  let createdPayload = null;
  const ventaOrig = {
    idVenta: 501,
    idCliente: 10,
    fechaVenta: new Date(),
    estadoEntrega: 'ENTREGADO',
    estadoAprobacion: 'APROBADO',
    subtotal: 20000,
    total: 18000, // 10% descuento
    observaciones: JSON.stringify({ tipoEntrega: 'Domicilio', aceptaPoliticaDevoluciones: true }),
    cliente: { idCliente: 10, nombre: 'Laura', apellidos: 'Gómez', documento: '101010', telefono: '3001234567' },
    detalles: [
      {
        idDetalleVenta: 910,
        idVariante: 21,
        cantidad: 1,
        precioUnitario: 17500,
        subtotal: 17500,
        variante: { idVariante: 21, idProducto: 1, nombre: 'Clásica', producto: { idProducto: 1, nombre: 'Hamburguesa Chazin' } },
        adiciones: [{ idAdicion: 19, cantidad: 1, precio: 2500, subtotal: 2500, adicion: { idInsumo: 19, nombre: 'Queso Cheddar', precioAdicion: 2500 } }]
      }
    ],
    devoluciones: [],
    get() { return this; }
  };

  try {
    stubbed(models.Venta, 'findByPk', async () => ventaOrig, restores);
    stubbed(models.Devolucion, 'create', async (payload) => {
      createdPayload = payload;
      return { idDevolucion: 88, ...payload };
    }, restores);
    stubbed(DevolucionService, 'getById', async () => ({ idDevolucion: 88, ...createdPayload }), restores);
    stubbed(TrazabilidadService, 'create', async () => ({}), restores);

    await DevolucionService.create({
      idVenta: 501,
      motivo: 'Pedido incorrecto',
      tipoResolucion: 'Devolución de dinero',
      productosDevueltos: [
        {
          idDetalleVenta: 910,
          cantidad: 1,
          productoEntregado: 'Esto debe ignorarse en solo reembolso',
          especificacionesReemplazo: 'Esto también debe ignorarse'
        }
      ],
      productosReemplazo: [{ idProducto: 2, cantidad: 1 }], // Debe ignorarse/limpiarse en solo reembolso
      datosReembolso: {
        banco: 'Reversión Tarjeta / Wompi',
        titularNombre: 'Laura Gómez',
        titularTipoDocumento: 'CC',
        titularDocumento: '101010'
      },
      descripcion: 'Llegó frío el pedido'
    }, ADMIN_USER);

    assert.equal(createdPayload.valorDevuelto, 18000);
    assert.equal(createdPayload.productosReemplazo, null);
    assert.equal(createdPayload.ajusteValor, null);
    const parsedDev = JSON.parse(createdPayload.productosDevueltos);
    assert.equal(parsedDev[0].productoEntregado, null);
    assert.equal(parsedDev[0].especificacionesReemplazo, null);
    const parsedReemb = JSON.parse(createdPayload.datosReembolso);
    assert.equal(parsedReemb.tipoCuenta, 'Reversión al medio original');
  } finally {
    restores.reverse().forEach((r) => r());
  }
});

test('M1: Cambio + Reembolso valida producto de reemplazo libre con adiciones, calcula ajusteValor y bloquea si reemplazo >= devuelto', async () => {
  const restores = [];
  let createdPayload = null;
  const ventaOrig = {
    idVenta: 502,
    idCliente: 10,
    fechaVenta: new Date(),
    estadoEntrega: 'ENTREGADO',
    estadoAprobacion: 'APROBADO',
    subtotal: 25000,
    total: 25000,
    observaciones: JSON.stringify({ tipoEntrega: 'Domicilio', aceptaPoliticaDevoluciones: true }),
    cliente: { idCliente: 10, nombre: 'Laura', apellidos: 'Gómez', documento: '101010', telefono: '3001234567' },
    detalles: [
      {
        idDetalleVenta: 920,
        idVariante: 31,
        cantidad: 1,
        precioUnitario: 25000,
        subtotal: 25000,
        variante: { idVariante: 31, idProducto: 5, nombre: 'Doble', producto: { idProducto: 5, nombre: 'Hamburguesa Doble' } },
        adiciones: []
      }
    ],
    devoluciones: [],
    get() { return this; }
  };

  try {
    stubbed(models.Venta, 'findByPk', async () => ventaOrig, restores);
    stubbed(TrazabilidadService, 'create', async () => ({}), restores);
    stubbed(models.Product, 'findByPk', async (id) => ({
      idProducto: Number(id),
      nombre: Number(id) === 2 ? 'Perro Caliente Chazin' : 'Combo Gigante',
      precio: Number(id) === 2 ? 14000 : 30000,
      estado: 1,
      eliminado: 0
    }), restores);
    stubbed(models.Insumo, 'findByPk', async () => ({
      idInsumo: 19,
      nombre: 'Queso Cheddar',
      precioAdicion: 2500,
      esAdicion: 1,
      estado: 1,
      eliminado: 0,
      stock: 20,
      descripcion: ''
    }), restores);
    stubbed(models.LoteInsumo, 'findAll', async () => [], restores);
    stubbed(models.Devolucion, 'create', async (payload) => {
      createdPayload = payload;
      return { idDevolucion: 89, ...payload };
    }, restores);
    stubbed(DevolucionService, 'getById', async () => ({ idDevolucion: 89, ...createdPayload }), restores);

    // 1. Reemplazo más caro en "Cambio + Reembolso" debe ser rechazado (400)
    await assert.rejects(
      () =>
        DevolucionService.create({
          idVenta: 502,
          motivo: 'Pedido incorrecto',
          tipoResolucion: 'Cambio de producto y devolución de dinero',
          productosDevueltos: [{ idDetalleVenta: 920, cantidad: 1 }],
          productosReemplazo: [{ idProducto: 99, cantidad: 1 }],
          datosReembolso: {
            banco: 'Nequi',
            numeroCuenta: '3001234567',
            titularNombre: 'Laura Gómez',
            titularDocumento: '101010'
          }
        }, ADMIN_USER),
      (err) => err.statusCode === 400
    );

    // 2. Reemplazo más económico ($14.000 + $2.500 queso = $16.500 vs $25.000 devuelto -> saldo a favor $8.500)
    await DevolucionService.create({
      idVenta: 502,
      motivo: 'Pedido incorrecto',
      tipoResolucion: 'Cambio de producto y devolución de dinero',
      productosDevueltos: [{ idDetalleVenta: 920, cantidad: 1 }],
      productosReemplazo: [
        {
          idProducto: 2,
          cantidad: 1,
          adiciones: [{ idInsumo: 19, cantidad: 1 }],
          ingredientesRemovidos: ['Cebolla'],
          notas: 'Salsas aparte'
        }
      ],
      datosReembolso: {
        banco: 'Nequi',
        numeroCuenta: '3001234567',
        titularNombre: 'Laura Gómez',
        titularDocumento: '101010'
      }
    }, ADMIN_USER);

    assert.equal(createdPayload.valorDevuelto, 8500);
    const rep = JSON.parse(createdPayload.productosReemplazo);
    assert.equal(rep.length, 1);
    assert.equal(rep[0].precioUnitario, 16500);
    assert.deepEqual(rep[0].ingredientesRemovidos, ['Cebolla']);
    assert.equal(rep[0].observaciones, 'Salsas aparte');
    const ajuste = JSON.parse(createdPayload.ajusteValor);
    assert.equal(ajuste.tipoAjuste, 'SALDO_A_FAVOR_CLIENTE');
    assert.equal(ajuste.montoReembolsoPorDiferencia, 8500);
  } finally {
    restores.reverse().forEach((r) => r());
  }
});

test('M1: _crearOrdenReemplazoParaDevolucion usa productosReemplazo y preserva la venta original intacta', async () => {
  const restores = [];
  let capturedVentaPayload = null;
  const fakeOriginal = {
    idVenta: 503,
    idCliente: 10,
    total: 25000,
    observaciones: JSON.stringify({ tipoEntrega: 'Domicilio', direccion: 'Cra 1 # 2-3', telefono: '3001112222' }),
    cliente: { idCliente: 10, nombre: 'Laura', apellidos: 'Gómez', telefono: '3001112222' },
    get() { return this; }
  };

  try {
    stubbed(models.Venta, 'findByPk', async () => fakeOriginal, restores);
    stubbed(VentaService, 'create', async (payload) => {
      capturedVentaPayload = payload;
      return { idVenta: 999, numeroVenta: 'VEN-0999' };
    }, restores);

    const dev = {
      idDevolucion: 77,
      idVenta: 503,
      idCliente: 10,
      motivo: 'Pedido incorrecto',
      tipoResolucion: 'Cambio de producto',
      productosDevueltos: JSON.stringify([{ idProducto: 5, nombre: 'Hamburguesa Doble', cantidad: 1, precioUnitario: 25000 }]),
      productosReemplazo: JSON.stringify([
        {
          idProducto: 2,
          idVariante: 44,
          nombre: 'Perro Caliente Chazin (Especial)',
          cantidad: 1,
          precioUnitario: 16500,
          adiciones: [{ idInsumo: 19, nombre: 'Queso Cheddar', cantidad: 1, precioUnitario: 2500 }],
          ingredientesRemovidos: ['Cebolla'],
          notas: 'Bien caliente'
        }
      ]),
      ajusteValor: JSON.stringify({ tipoAjuste: 'SALDO_A_FAVOR_CLIENTE', montoReembolsoPorDiferencia: 8500, diferenciaValor: -8500 })
    };

    const res = await DevolucionService._crearOrdenReemplazoParaDevolucion(dev, { idUsuario: 1 }, '');
    assert.equal(res.ordenReemplazo.idVenta, 999);
    assert.equal(capturedVentaPayload.esDevolucion, true);
    assert.equal(capturedVentaPayload.total, 0);
    assert.equal(capturedVentaPayload.idVentaOriginal, 503);
    assert.equal(capturedVentaPayload.detalles.length, 1);
    assert.equal(capturedVentaPayload.detalles[0].idProducto, 2);
    assert.equal(capturedVentaPayload.detalles[0].idVariante, 44);
    assert.equal(capturedVentaPayload.detalles[0].adiciones[0].idAdicion, 19);
    assert.deepEqual(capturedVentaPayload.detalles[0].ingredientesRemovidos, ['Cebolla']);
    assert.equal(capturedVentaPayload.productosReemplazoResumen.length, 1);
    assert.equal(capturedVentaPayload.productosDevueltosResumen.length, 1);
    assert.equal(fakeOriginal.total, 25000, 'La venta original nunca se edita ni sobrescribe');
  } finally {
    restores.reverse().forEach((r) => r());
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// MÓDULO 2: COMPRAS, INSUMOS (precioVenta / esProducto)
// ═══════════════════════════════════════════════════════════════════════════

test('M2: InsumoService.create y update validan y persisten precioVenta y esProducto ("También es producto")', async () => {
  const restores = [];
  let createdRow = null;

  try {
    stubbed(models.Insumo, 'findOne', async () => null, restores);
    stubbed(models.InsumoPreparado, 'findOne', async () => null, restores);
    stubbed(models.CategoriaInsumo, 'findByPk', async () => ({ idCategoriaInsumo: 1, nombre: 'Bebidas', estado: 1 }), restores);
    stubbed(database.sequelize, 'transaction', async () => ({
      commit: async () => {},
      rollback: async () => {}
    }), restores);
    stubbed(models.Insumo, 'create', async (row) => {
      createdRow = { idInsumo: 300, ...row };
      return createdRow;
    }, restores);
    const TrazabilidadService = require('../src/application/services/trazabilidadService');
    stubbed(TrazabilidadService, 'create', async () => ({}), restores);
    stubbed(InsumoService, 'getById', async () => createdRow, restores);

    // 1. Debe rechazar esProducto=true sin precioVenta > 0
    await assert.rejects(
      () =>
        InsumoService.create({
          nombre: 'Papitas de Limón 45g',
          idCategoriaInsumo: 1,
          unidadMedida: 'Unidad',
          precioUnitario: 1800,
          precio_venta: 0,
          es_producto: true,
          stockMinimo: 5,
          stockMaximo: 50
        }),
      (err) => err.statusCode === 400 && /También es producto/i.test(err.message)
    );

    // 2. Debe persistir correctamente precio_venta y es_producto
    const saved = await InsumoService.create({
      nombre: 'Papitas de Limón 45g',
      idCategoriaInsumo: 1,
      unidadMedida: 'Unidad',
      precioUnitario: 1800,
      precio_venta: 3500,
      es_producto: true,
      stockMinimo: 5,
      stockMaximo: 50
    });
    assert.equal(saved.precioUnitario, 1800);
    assert.equal(saved.precioVenta, 3500);
    assert.equal(saved.esProducto, 1);
  } finally {
    restores.reverse().forEach((r) => r());
  }
});

test('M2: CompraService.getById expone tanto precioUnitario (compra) como precioVenta y esProducto del insumo', async () => {
  const restores = [];
  try {
    stubbed(models.Compra, 'findByPk', async () => ({
      idCompra: 40,
      idProveedor: 1,
      numeroFactura: 'FAC-4040',
      fechaCompra: new Date(),
      subtotal: 18000,
      iva: 0,
      total: 18000,
      estado: 'RECIBIDA',
      proveedor: { idProveedor: 1, nombre: 'Snacks Colombia' },
      lotes: [],
      detalles: [
        {
          idDetalleCompra: 1,
          idInsumo: 300,
          cantidad: 10,
          precioUnitario: 1800,
          subtotal: 18000,
          insumo: {
            idInsumo: 300,
            nombre: 'Papitas de Limón 45g',
            unidadMedida: 'Unidad',
            precioUnitario: 1800,
            precioVenta: 3500,
            esProducto: 1,
            stock: 10,
            stockMinimo: 5,
            stockMaximo: 50,
            descripcion: ''
          }
        }
      ]
    }), restores);

    const compra = await CompraService.getById(40);
    assert.equal(compra.detalles[0].precioUnitario, 1800);
    assert.equal(compra.detalles[0].insumo.precioUnitario, 1800);
    assert.equal(compra.detalles[0].insumo.precioVenta, 3500);
    assert.equal(compra.detalles[0].insumo.esProducto, 1);
  } finally {
    restores.reverse().forEach((r) => r());
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// MÓDULO 3: BLOQUEO DE STOCK AGOTADO O LOTES VENCIDOS EN VENTAS Y ADICIONES
// ═══════════════════════════════════════════════════════════════════════════

test('M3: WompiService.calcularSubtotalServidor bloquea productos inactivos y adiciones agotadas/no habilitadas (esAdicion=0)', async () => {
  const restores = [];
  try {
    stubbed(models.Evento, 'findAll', async () => [], restores);
    stubbed(models.Variante, 'findAll', async () => [], restores);
    stubbed(models.Product, 'findAll', async () => [
      { idProducto: 1, nombre: 'Hamburguesa Chazin', precio: 18000, estado: 1, eliminado: 0 }
    ], restores);
    stubbed(models.Insumo, 'findAll', async () => [
      { idInsumo: 55, nombre: 'Insumo Interno Sin Adición', precioAdicion: 2000, esAdicion: 0, estado: 1, eliminado: 0 }
    ], restores);

    await assert.rejects(
      () =>
        WompiService.calcularSubtotalServidor({
          detalles: [
            { idProducto: 1, cantidad: 1, adiciones: [{ idAdicion: 55, cantidad: 1 }] }
          ]
        }),
      (err) => err.statusCode === 409 && err.code === 'INSUFFICIENT_STOCK'
    );
  } finally {
    restores.reverse().forEach((r) => r());
  }
});

test('M3: VentaService.agregarProductos rechaza con 409 LOTES_VENCIDOS cuando todos los lotes del insumo están vencidos', async () => {
  const restores = [];
  const fakeVenta = {
    idVenta: 90,
    subtotal: 20000,
    descuentoAplicado: 0,
    total: 20000,
    estadoEntrega: 'PENDIENTE',
    estadoCocina: 'EN_COLA',
    observaciones: JSON.stringify({ estadoCocina: 'EN_COLA', productos: [] })
  };

  try {
    stubbed(models.Venta, 'findByPk', async () => fakeVenta, restores);
    stubbed(models.Evento, 'findAll', async () => [], restores);
    stubbed(models.Product, 'findByPk', async () => ({
      idProducto: 1,
      nombre: 'Hamburguesa Chazin',
      precio: 18000,
      estado: 1,
      eliminado: 0
    }), restores);
    stubbed(models.Insumo, 'findAll', async () => [
      {
        idInsumo: 7,
        nombre: 'Carne de Res',
        unidadMedida: 'und',
        stock: 10,
        estado: 1,
        eliminado: 0,
        descripcion: ''
      }
    ], restores);
    stubbed(models.LoteInsumo, 'findAll', async () => [
      {
        idLote: 1,
        idInsumo: 7,
        cantidad: 10,
        cantidadDisponible: 10,
        fechaVencimiento: '2020-01-01', // Lote vencido
        estado: 'ACTIVO'
      }
    ], restores);
    stubbed(models.sequelize, 'transaction', async (cb) => cb({ LOCK: { UPDATE: 'UPDATE' } }), restores);
    stubbed(models.sequelize, 'query', async () => [[{ idVariante: 101, idProducto: 1 }]], restores);
    stubbed(VentaService, 'resolveRecipeOrInsumoForDetail', async () => ({ directInsumoId: 7 }), restores);

    await assert.rejects(
      () =>
        VentaService.agregarProductos(
          90,
          { productos: [{ idProducto: 1, esVarianteBase: true, cantidad: 1 }] },
          { idUsuario: 2, nombre: 'Carlos' }
        ),
      (err) =>
        err.statusCode === 409 &&
        err.code === 'INSUFFICIENT_STOCK' &&
        Array.isArray(err.productosAgotados) &&
        err.productosAgotados[0].motivo === 'LOTES_VENCIDOS'
    );
  } finally {
    restores.reverse().forEach((r) => r());
  }
});
