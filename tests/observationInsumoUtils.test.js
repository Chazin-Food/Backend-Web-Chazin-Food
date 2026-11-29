const assert = require('node:assert/strict');
const {
  normalizeInsumoText,
  doesTermMatchInsumo,
  isEssentialRecipeInsumo,
  analyzeKitchenObservation,
  isInsumoRemovedByObservations,
  resolveRemovedInsumosForDish
} = require('../src/infrastructure/utils/observationInsumoUtils');

const BURGER_INSUMOS = [
  { idInsumo: 1, nombre: 'Pan Brioche Artesanal', dishName: 'Hamburguesa BBQ Bacon Chazin' },
  { idInsumo: 2, nombre: 'Carne de Res 150g', dishName: 'Hamburguesa BBQ Bacon Chazin' },
  { idInsumo: 3, nombre: 'Cebolla Cabezona Blanca', dishName: 'Hamburguesa BBQ Bacon Chazin' },
  { idInsumo: 4, nombre: 'Tomate Chonto Fresco', dishName: 'Hamburguesa BBQ Bacon Chazin' },
  { idInsumo: 5, nombre: 'Lechuga Batavia', dishName: 'Hamburguesa BBQ Bacon Chazin' },
  { idInsumo: 6, nombre: 'Salsa BBQ Ahumada Artesanal', dishName: 'Hamburguesa BBQ Bacon Chazin' },
  { idInsumo: 7, nombre: 'Queso Cheddar en Lonchas', dishName: 'Hamburguesa BBQ Bacon Chazin' },
  { idInsumo: 8, nombre: 'Tocineta Ahumada en Tiras', dishName: 'Hamburguesa BBQ Bacon Chazin' },
  { idInsumo: 9, nombre: 'Jalapeño Encurtido', dishName: 'Hamburguesa BBQ Bacon Chazin' },
  // Insumos nuevos agregados a futuro dinámicamente desde el módulo de Insumos:
  { idInsumo: 99, nombre: 'Rúgula Orgánica Fresca', dishName: 'Hamburguesa BBQ Bacon Chazin' },
  { idInsumo: 100, nombre: 'Pepinillo Artesanal en Rodajas', dishName: 'Hamburguesa BBQ Bacon Chazin' },
  { idInsumo: 101, nombre: 'Salsa Chipotle Miel', dishName: 'Hamburguesa BBQ Bacon Chazin' }
];

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`✅ ${name}`);
  } catch (err) {
    console.error(`❌ ${name}`);
    throw err;
  }
}

test('Reconoce mayúsculas, minúsculas, mezcla y tildes ("sin cebolla", "SIN CEBOLLA", "Sin Jalapeño")', () => {
  for (const input of ['sin cebolla', 'SIN CEBOLLA', 'Sin Cebolla', 'sIn CeBoLlAs por favor', 'Quitar la cebolla']) {
    const res = analyzeKitchenObservation(input, BURGER_INSUMOS);
    assert.equal(res.isValid, true, `Debe aceptar "${input}": ${res.errorMessage}`);
    assert.deepEqual(
      res.matchedRemovable.map((m) => m.nombre),
      ['Cebolla Cabezona Blanca']
    );
  }

  const jalapenoRes = analyzeKitchenObservation('SIN JALAPENO', BURGER_INSUMOS);
  assert.equal(jalapenoRes.isValid, true);
  assert.deepEqual(jalapenoRes.matchedRemovable.map((m) => m.nombre), ['Jalapeño Encurtido']);
});

test('Valida dinámicamente insumos nuevos futuros sin listas fijas (rúgula, pepinillo artesanal, chipotle)', () => {
  const res = analyzeKitchenObservation('SIN RUGULA, pepinillos y chipotle', BURGER_INSUMOS);
  assert.equal(res.isValid, true, res.errorMessage || '');
  const names = res.matchedRemovable.map((m) => m.nombre).sort();
  assert.deepEqual(names, [
    'Pepinillo Artesanal en Rodajas',
    'Rúgula Orgánica Fresca',
    'Salsa Chipotle Miel'
  ]);
  assert.equal(isEssentialRecipeInsumo('Pepinillo Artesanal en Rodajas', 'Hamburguesa BBQ Bacon Chazin'), false);
});

test('Cláusulas compuestas y notas de cocina/entrega combinadas ("Sin cebolla y tomate, salsas aparte, dejar en portería timbre 201")', () => {
  const res = analyzeKitchenObservation(
    'Sin cebolla y tomate, salsas aparte, dejar en portería timbre 201',
    BURGER_INSUMOS,
    { scope: 'order' }
  );
  assert.equal(res.isValid, true, res.errorMessage || '');
  const names = res.matchedRemovable.map((m) => m.nombre).sort();
  assert.deepEqual(names, ['Cebolla Cabezona Blanca', 'Tomate Chonto Fresco']);
});

test('Coincidencia por token completo: "sin sal" NO elimina "Salsa BBQ Ahumada Artesanal"', () => {
  assert.equal(doesTermMatchInsumo('sal', 'Salsa BBQ Ahumada Artesanal'), false);
  assert.equal(doesTermMatchInsumo('sal', 'Salchicha Suiza'), false);
  const res = analyzeKitchenObservation('Sin sal adicional', BURGER_INSUMOS);
  assert.equal(res.isValid, true);
  assert.equal(res.matchedRemovable.length, 0);
});

test('Rechaza insumos inexistentes ("sin cualquiercosa", "SIN AGUACAte" cuando no está en receta)', () => {
  const res1 = analyzeKitchenObservation('sin cualquiercosa', BURGER_INSUMOS);
  assert.equal(res1.isValid, false);
  assert.match(res1.errorMessage, /cualquiercosa/i);

  const res2 = analyzeKitchenObservation('SIN AGUACATE', BURGER_INSUMOS);
  assert.equal(res2.isValid, false);
  assert.match(res2.errorMessage, /AGUACATE/i);
});

test('Bloquea retiro de ingredientes base esenciales (carne y pan en hamburguesa) tanto en validación como en FEFO', () => {
  const resCarne = analyzeKitchenObservation('SIN CARNE', BURGER_INSUMOS);
  assert.equal(resCarne.isValid, false);
  assert.equal(resCarne.blockedEssential.length, 1);

  const resPan = analyzeKitchenObservation('sin pan', BURGER_INSUMOS);
  assert.equal(resPan.isValid, false);
  assert.equal(resPan.blockedEssential.length, 1);

  // Defensa en profundidad FEFO: jamás omitir carne ni pan de inventario aunque llegue en texto libre
  assert.equal(
    isInsumoRemovedByObservations(
      { idInsumo: 2, nombre: 'Carne de Res 150g' },
      {
        detailItem: { observaciones: 'SIN CARNE Y SIN CEBOLLA' },
        productContext: 'Hamburguesa BBQ Bacon Chazin'
      }
    ),
    false
  );
  assert.equal(
    isInsumoRemovedByObservations(
      { idInsumo: 3, nombre: 'Cebolla Cabezona Blanca' },
      {
        detailItem: { observaciones: 'SIN CARNE Y SIN CEBOLLA' },
        productContext: 'Hamburguesa BBQ Bacon Chazin'
      }
    ),
    true
  );
});

test('Rechaza texto basura / aleatorio ("asdfghjkl", "zzzzzz", "@@##$$", "123456", "sin ")', () => {
  for (const garbage of ['asdfghjkl', 'zzzzzz', '@@##$$', '123456', 'sin ', 'blablabla', 'xkptz']) {
    const res = analyzeKitchenObservation(garbage, BURGER_INSUMOS);
    assert.equal(res.isValid, false, `Debe rechazar basura "${garbage}"`);
  }
});

test('Exclusión FEFO y resolución de comanda funcionan desde especificaciones globales del Checkout (orderObsObj)', () => {
  const orderObs = { especificaciones: 'EMPAQUE ESPECIAL PARA LLEVAR SOLICITADO | SIN CEBOLLA Y SIN BBQ, dejar en portería' };
  const removed = resolveRemovedInsumosForDish(BURGER_INSUMOS, {
    detailItem: { observaciones: 'Hamburguesa BBQ Bacon Chazin' },
    obsProdItem: { ingredientesRemovidos: [] },
    orderObsObj: orderObs,
    productContext: 'Hamburguesa BBQ Bacon Chazin'
  });

  assert.deepEqual(
    removed.map((r) => r.nombre).sort(),
    ['Cebolla Cabezona Blanca', 'Salsa BBQ Ahumada Artesanal']
  );

  // Tomate NO se omitió -> debe seguir descontándose del inventario
  assert.equal(
    isInsumoRemovedByObservations(
      { idInsumo: 4, nombre: 'Tomate Chonto Fresco' },
      {
        detailItem: { observaciones: '' },
        orderObsObj: orderObs,
        productContext: 'Hamburguesa BBQ Bacon Chazin'
      }
    ),
    false
  );
});

test('Sinónimos comunes (bacon -> tocineta) funcionan en mayúsculas y minúsculas', () => {
  const res = analyzeKitchenObservation('SIN BACON', BURGER_INSUMOS);
  assert.equal(res.isValid, true);
  assert.deepEqual(res.matchedRemovable.map((m) => m.nombre), ['Tocineta Ahumada en Tiras']);
  assert.equal(normalizeInsumoText('  TÁRTARA  '), 'tartara');
});

console.log(`\n🎉 Todas las pruebas backend de observaciones (${passed}) pasaron correctamente.`);
