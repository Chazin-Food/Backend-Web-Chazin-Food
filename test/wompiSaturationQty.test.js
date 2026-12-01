const test = require('node:test');
const assert = require('node:assert/strict');

const models = require('../src/persistence/models');
const WompiService = require('../src/application/services/wompiService');

test('SAT-04: WompiService.calcularSubtotalServidor soporta cantidades de saturación (>100 y <=1000) en consulta batch sin N+1', async () => {
  const origEventoFindAll = models.Evento.findAll;
  const origVarianteFindAll = models.Variante.findAll;
  const origProductFindAll = models.Product.findAll;
  const origInsumoFindAll = models.Insumo.findAll;

  let productFindAllCalls = 0;
  try {
    models.Evento.findAll = async () => [];
    models.Variante.findAll = async () => [];
    models.Insumo.findAll = async () => [];
    models.Product.findAll = async () => {
      productFindAllCalls += 1;
      return [
        { idProducto: 8, precio: 4500 },
        { idProducto: 10, precio: 3500 }
      ];
    };

    const subtotal = await WompiService.calcularSubtotalServidor({
      detalles: [
        { idProducto: 8, esVarianteBase: true, cantidad: 180 },
        { idProducto: 10, esVarianteBase: true, cantidad: 360 }
      ]
    });

    assert.equal(subtotal, 180 * 4500 + 360 * 3500);
    assert.equal(productFindAllCalls, 1, 'Debe resolver todos los productos en 1 sola consulta batch (sin N+1)');

    // Sigue bloqueando cantidades inválidas (>1000 o <=0)
    const tooHigh = await WompiService.calcularSubtotalServidor({
      detalles: [{ idProducto: 8, esVarianteBase: true, cantidad: 1001 }]
    });
    assert.equal(tooHigh, null);

    const zeroQty = await WompiService.calcularSubtotalServidor({
      detalles: [{ idProducto: 8, esVarianteBase: true, cantidad: 0 }]
    });
    assert.equal(zeroQty, null);
  } finally {
    models.Evento.findAll = origEventoFindAll;
    models.Variante.findAll = origVarianteFindAll;
    models.Product.findAll = origProductFindAll;
    models.Insumo.findAll = origInsumoFindAll;
  }
});
