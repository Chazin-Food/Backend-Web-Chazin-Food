/**
 * Fuente única de verdad para unidades de medida en el Backend de Chazin Food.
 * Unifica normalización, etiquetas, validación y conversión entre peso, volumen y empaques.
 */

const CANONICAL_UNITS = Object.freeze([
  { value: 'und', label: 'Unidad (und)', shortLabel: 'und', group: 'conteo' },
  { value: 'paq', label: 'Paquete (paq)', shortLabel: 'paq', group: 'conteo' },
  { value: 'porción', label: 'Porción', shortLabel: 'porción', group: 'conteo' },
  { value: 'gr', label: 'Gramo (gr)', shortLabel: 'gr', group: 'peso' },
  { value: 'kg', label: 'Kilogramo (kg)', shortLabel: 'kg', group: 'peso' },
  { value: 'lb', label: 'Libra (lb)', shortLabel: 'lb', group: 'peso' },
  { value: 'mg', label: 'Miligramo (mg)', shortLabel: 'mg', group: 'peso' },
  { value: 'ml', label: 'Mililitro (ml)', shortLabel: 'ml', group: 'volumen' },
  { value: 'lt', label: 'Litro (lt)', shortLabel: 'lt', group: 'volumen' }
]);

const CANONICAL_UNIT_SET = new Set(CANONICAL_UNITS.map((u) => u.value));

const WEIGHT_TO_GR = Object.freeze({
  kg: 1000,
  gr: 1,
  mg: 0.001,
  lb: 453.592
});

const VOL_TO_ML = Object.freeze({
  lt: 1000,
  ml: 1
});

const ALLOWED_PREPARADO_UNITS = new Set(['und', 'porción', 'ml', 'gr', 'kg', 'lt']);

/**
 * Normaliza cualquier variante de unidad ("Unidad", "Kg", "g", "Paquete", "und — unidad", "porcion", "L", etc.)
 * a su código canónico en minúsculas.
 */
function normalizeUnit(raw, fallback = 'und') {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return fallback;
  }
  const s = String(raw)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

  if (!s) return fallback;

  // Evaluar compuestos primero para evitar falsos positivos (kilogramo vs gramo, mililitro vs litro)
  if (s === 'kg' || s === 'k' || s.includes('(kg)') || s.startsWith('kilo') || s === 'kgs') return 'kg';
  if (s === 'mg' || s.includes('(mg)') || s.startsWith('miligram')) return 'mg';
  if (s === 'gr' || s === 'g' || s === 'g.' || s === 'grs' || s.includes('(gr)') || s.includes('(g)') || s.startsWith('gram')) return 'gr';
  if (s === 'lb' || s === 'lbs' || s.includes('(lb)') || s.startsWith('libra')) return 'lb';

  if (s === 'ml' || s === 'cc' || s.includes('(ml)') || s.startsWith('mililit') || s.startsWith('mili')) return 'ml';
  if (s === 'lt' || s === 'l' || s === 'l.' || s === 'lts' || s.includes('(lt)') || s.includes('(l)') || s.startsWith('litr')) return 'lt';

  if (s === 'paq' || s === 'pkt' || s === 'pack' || s.includes('(paq)') || s.startsWith('paquet') || s === 'bolsa' || s === 'caja') return 'paq';
  if (s === 'porcion' || s === 'porc' || s.startsWith('porci')) return 'porción';

  if (
    s === 'und' ||
    s === 'u' ||
    s === 'ud' ||
    s === 'uds' ||
    s === 'unds' ||
    s.startsWith('und') ||
    s.startsWith('unidad') ||
    s === 'botella' ||
    s === 'lata' ||
    s === 'pieza' ||
    s === 'pz'
  ) {
    return 'und';
  }

  return CANONICAL_UNIT_SET.has(s) ? s : fallback;
}

/**
 * Extrae el multiplicador numérico de tamanioPaquete (ej: "12 und", "2x6", "24").
 */
function parsePackageSize(tamanioPaquete) {
  if (!tamanioPaquete) return 1;
  if (typeof tamanioPaquete === 'number') {
    return Number.isFinite(tamanioPaquete) && tamanioPaquete > 0 ? tamanioPaquete : 1;
  }
  const str = String(tamanioPaquete).trim();
  const matchX = str.match(/^\d+\s*[xX×]\s*(\d+(?:[.,]\d+)?)$/);
  if (matchX) {
    const val = parseFloat(matchX[1].replace(',', '.'));
    return Number.isFinite(val) && val > 0 ? val : 1;
  }
  const matchNum = str.match(/(\d+(?:[.,]\d+)?)/);
  if (matchNum) {
    const val = parseFloat(matchNum[1].replace(',', '.'));
    return Number.isFinite(val) && val > 0 ? val : 1;
  }
  return 1;
}

/**
 * Convierte una cantidad entre unidades compatibles (peso, volumen, o paquete <-> unidad).
 * @param {number} amount
 * @param {string} fromUnit
 * @param {string} toUnit
 * @param {object|number|string|null} insumoOrPackageSize - Objeto insumo con tamanioPaquete, o valor tamanioPaquete directo
 * @param {object} [opts] - { roundDecimals: number|null }
 */
function convertUnits(amount, fromUnit, toUnit, insumoOrPackageSize = null, opts = {}) {
  const num = Number(amount);
  if (!Number.isFinite(num) || num === 0) return 0;
  if (!fromUnit || !toUnit) return num;

  const from = normalizeUnit(fromUnit, '');
  const to = normalizeUnit(toUnit, '');
  if (!from || !to || from === to) return num;

  const pkgRaw =
    insumoOrPackageSize && typeof insumoOrPackageSize === 'object'
      ? insumoOrPackageSize.tamanioPaquete
      : insumoOrPackageSize;

  let result = num;
  if (to === 'paq' && (from === 'und' || from === 'porción')) {
    result = num / parsePackageSize(pkgRaw);
  } else if ((to === 'und' || to === 'porción') && from === 'paq') {
    result = num * parsePackageSize(pkgRaw);
  } else if (WEIGHT_TO_GR[from] && WEIGHT_TO_GR[to]) {
    result = (num * WEIGHT_TO_GR[from]) / WEIGHT_TO_GR[to];
  } else if (VOL_TO_ML[from] && VOL_TO_ML[to]) {
    result = (num * VOL_TO_ML[from]) / VOL_TO_ML[to];
  } else {
    return num;
  }

  if (typeof opts?.roundDecimals === 'number' && opts.roundDecimals >= 0) {
    const factor = 10 ** opts.roundDecimals;
    return Math.round(result * factor) / factor;
  }
  return result;
}

/**
 * Clasifica si un nombre corresponde a bebida embotellada comercial (para saneamiento/backfill y clasificación en tiempo real).
 */
function isCommercialBottledDrinkName(rawName) {
  const s = String(rawName || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
  if (!s) return false;
  // Excluir ingredientes de cocina y bebidas artesanales preparadas en cocina
  if (/\b(aguacate|salsa|queso|carne|pollo|pan|papa|tocineta|salchicha|cebolla|tomate|lechuga|jalapeno|chili|guacamole|suero|mayonesa|mostaza|zanahoria|harina|aceite|mantequilla|azucar|sal\b|batido|smoothie|malteada|limonada|frappe|shake|coctel|artesanal)\b/.test(s)) {
    return false;
  }
  return /\b(gaseosa|coca[\s-]?cola|pepsi|postobon|manzana\s+postobon|colombiana|sprite|quatro|cuatro\s+toronja|gaseosa\s+cuatro|agua\s+cristal|agua\s+sin\s+gas|agua\s+con\s+gas|agua\s+\d+\s*ml|agua\s+botella|uva\s+postobon|naranja\s+postobon|jugo\s+hit|hit\b|cerveza|pony\s+malta|bretana|soda|7up|fanta|kola\s+roman|premio|mr\s*tea|fuze\s*tea|hatsu)\b/.test(s);
}

/**
 * Determina si una categoría corresponde a productos de reventa (ej. Bebidas Embotelladas).
 */
function isResaleCategoryName(rawCategory) {
  const s = String(rawCategory || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
  if (!s) return false;
  return (
    s === 'bebidas' ||
    s.includes('bebidas embotelladas') ||
    s.includes('bebida embotellada') ||
    s.includes('bebidas comerciales') ||
    s.includes('gaseosa') ||
    s.includes('reventa')
  );
}

/**
 * Determina el tipo de ítem de inventario de forma estandarizada.
 * Funciona tanto con filas migradas (esProducto=1) como con registros históricos sin migrar aún.
 */
function resolveInventoryItemType(insumoLike) {
  if (!insumoLike) return 'INSUMO_COCINA';
  if (
    Number(insumoLike.esProducto || 0) === 1 ||
    insumoLike.esProducto === true ||
    String(insumoLike.tipoItem || '').toUpperCase() === 'PRODUCTO_REVENTA'
  ) {
    return 'PRODUCTO_REVENTA';
  }
  const catName =
    typeof insumoLike.categoria === 'object' && insumoLike.categoria
      ? insumoLike.categoria.nombre
      : (insumoLike.categoriaNombre || insumoLike.categoria || '');
  if (isCommercialBottledDrinkName(insumoLike.nombre) || isResaleCategoryName(catName)) {
    return 'PRODUCTO_REVENTA';
  }
  return 'INSUMO_COCINA';
}

module.exports = {
  CANONICAL_UNITS,
  CANONICAL_UNIT_SET,
  ALLOWED_PREPARADO_UNITS,
  WEIGHT_TO_GR,
  VOL_TO_ML,
  normalizeUnit,
  parsePackageSize,
  convertUnits,
  isCommercialBottledDrinkName,
  isResaleCategoryName,
  resolveInventoryItemType
};
