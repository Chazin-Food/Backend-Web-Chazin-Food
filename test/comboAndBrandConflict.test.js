const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  sanitizeChazinBrandName,
  sanitizeComboConfigNames,
  detectDrinkSizeBucket,
  isDrinkInsumoOrProduct,
  resolveDrinkInsumoWithSize
} = require('../src/infrastructure/utils/brandAndDrinkUtils');
const {
  DRINK_LARGE_SIZE_INSUMOS,
  DRINK_PRODUCT_VARIANTS
} = require('../src/infrastructure/utils/catalogVariantsSync');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  PASS: ${name}`);
  } catch (err) {
    console.error(`  FAIL: ${name}\n   -> ${err.message}`);
    process.exitCode = 1;
  }
}

console.log('=== Pruebas Unitarias: Combos sin doble descuento, Bebidas 1.5L/2.5L y Sanitización de Marca ===');

test('sanitizeChazinBrandName reemplaza Papas Corral y El Corral por marca Chazin', () => {
  assert.equal(sanitizeChazinBrandName('Papas Corral Grandes'), 'Papas Chazin Grandes');
  assert.equal(sanitizeChazinBrandName('Papas Corral Medianas'), 'Papas Chazin Medianas');
  assert.equal(sanitizeChazinBrandName('Hamburguesa El Corral Clásica'), 'Hamburguesa Chazin Food Clásica');
});

test('sanitizeComboConfigNames limpia nombres heredados dentro de configuracionCombo', () => {
  const raw = {
    esCombo: true,
    cantidadBebidas: 4,
    productosAsociados: [
      { idProducto: 17, nombre: 'Papas Corral Grandes', cantidad: 2 },
      { idProducto: 8, nombre: 'Gaseosa Coca-Cola 400ml', cantidad: 4 }
    ],
    itemsCombo: [
      { idProducto: 18, nombre: 'Papas Corral Medianas', cantidad: 1 }
    ]
  };
  const clean = sanitizeComboConfigNames(raw);
  assert.equal(clean.productosAsociados[0].nombre, 'Papas Chazin Grandes');
  assert.equal(clean.itemsCombo[0].nombre, 'Papas Chazin Medianas');
});

test('detectDrinkSizeBucket separa 400ml, 1.5L y 2.5L con precisión', () => {
  assert.equal(detectDrinkSizeBucket('Botella 1.5 Litros'), '1.5l');
  assert.equal(detectDrinkSizeBucket('Mega Botella 2.5 Litros'), '2.5l');
  assert.equal(detectDrinkSizeBucket('Gaseosa Pepsi 400ml'), '400ml');
});

test('resolveDrinkInsumoWithSize usa insumo dedicado 1.5L / 2.5L cuando existe en BD y 400ml como fallback', () => {
  const mockInsumos = [
    { idInsumo: 33, nombre: 'Pepsi Regular 400ml', eliminado: 0 },
    { idInsumo: 133, nombre: 'Pepsi Regular 1.5L', eliminado: 0 },
    { idInsumo: 233, nombre: 'Pepsi Regular 2.5L', eliminado: 0 },
    { idInsumo: 48, nombre: 'Gaseosa Naranja Postobón 400ml', eliminado: 0 }
  ];
  assert.equal(resolveDrinkInsumoWithSize('Botella 400ml', 'Gaseosa Pepsi 400ml', 11, mockInsumos), 33);
  assert.equal(resolveDrinkInsumoWithSize('Botella 1.5 Litros', 'Gaseosa Pepsi 400ml', 11, mockInsumos), 133);
  assert.equal(resolveDrinkInsumoWithSize('Mega Botella 2.5 Litros', 'Gaseosa Pepsi 400ml', 11, mockInsumos), 233);
  // Sin insumo 1.5L para Naranja en mockInsumos, cae al insumo base 48
  assert.equal(resolveDrinkInsumoWithSize('Botella 1.5 Litros', 'Gaseosa Naranja Postobón 400ml', 39, mockInsumos), 48);
});

test('DRINK_LARGE_SIZE_INSUMOS define 18 insumos separados y todas las variantes 1.5L/2.5L los referencian', () => {
  assert.equal(DRINK_LARGE_SIZE_INSUMOS.length, 18);
  const keys = new Set(DRINK_LARGE_SIZE_INSUMOS.map((i) => i.key));
  assert.equal(keys.size, 18);

  let checkedLargeVariants = 0;
  for (const spec of DRINK_PRODUCT_VARIANTS) {
    for (const v of spec.variants) {
      const bucket = detectDrinkSizeBucket(v.nombre);
      if (bucket === '1.5l' || bucket === '2.5l') {
        checkedLargeVariants += 1;
        assert.ok(v.largeInsumoKey && keys.has(v.largeInsumoKey), `Falta largeInsumoKey válido para prod ${spec.idProducto} - ${v.nombre}`);
      }
    }
  }
  assert.equal(checkedLargeVariants, 18);
});

test('isDrinkInsumoOrProduct identifica bebidas plantilla para omitir doble descuento en combos', () => {
  assert.equal(isDrinkInsumoOrProduct({ idInsumo: 29 }), true);
  assert.equal(isDrinkInsumoOrProduct({ idProducto: 8 }), true);
  assert.equal(isDrinkInsumoOrProduct({ nombre: 'Gaseosa Coca-Cola 400ml' }), true);
  assert.equal(isDrinkInsumoOrProduct({ idInsumo: 12, nombre: 'Pan Brioche Artesanal' }), false);
  assert.equal(isDrinkInsumoOrProduct({ idProducto: 1, nombre: 'Hamburguesa Clásica Chazin' }), false);
});

test('ventaService.js sanitiza prodDisplayName y omite bebida plantilla cuando bebidasDelCombo está presente', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'application', 'services', 'ventaService.js'),
    'utf8'
  );
  assert.match(src, /sanitizeChazinBrandName\(/, 'ventaService.js debe usar sanitizeChazinBrandName');
  assert.match(src, /hasExplicitComboDrinks\s*&&\s*isDrinkInsumoOrProduct/, 'ventaService.js debe evitar doble descuento de bebida plantilla cuando hay bebidasDelCombo');
});

if (!process.exitCode) {
  console.log(`\nOK: ${passed}/7 pruebas de combos, bebidas 1.5L/2.5L y marca pasaron.`);
}
