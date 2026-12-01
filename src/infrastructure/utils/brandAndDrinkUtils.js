const BASE_400ML_DRINK_INSUMO_IDS = new Set([29, 30, 31, 32, 33, 34, 35, 36, 37, 47, 48]);
const BASE_DRINK_PRODUCT_IDS = new Set([8, 9, 10, 11, 12, 13, 14, 16, 38, 39]);

const DRINK_NAME_RE =
  /\b(gaseosa|coca[- ]?cola|pepsi|sprite|quatro|cuatro|postob[oó]n|agua\s+cristal|bebida|refresco)\b/i;

function sanitizeChazinBrandName(rawName) {
  if (typeof rawName !== 'string' || !rawName) return rawName || '';
  return rawName
    .replace(/\bPapas\s+Corral\b/gi, 'Papas Chazin')
    .replace(/\bEl\s+Corral\b/gi, 'Chazin Food')
    .replace(/\bCorral\b/gi, 'Chazin');
}

function sanitizeComboConfigNames(cfgCombo) {
  if (!cfgCombo || typeof cfgCombo !== 'object') return cfgCombo;
  const clone = { ...cfgCombo };
  if (Array.isArray(clone.productosAsociados)) {
    clone.productosAsociados = clone.productosAsociados.map((item) =>
      item && typeof item === 'object' && typeof item.nombre === 'string'
        ? { ...item, nombre: sanitizeChazinBrandName(item.nombre) }
        : item
    );
  }
  if (Array.isArray(clone.itemsCombo)) {
    clone.itemsCombo = clone.itemsCombo.map((item) =>
      item && typeof item === 'object' && typeof item.nombre === 'string'
        ? { ...item, nombre: sanitizeChazinBrandName(item.nombre) }
        : item
    );
  }
  return clone;
}

function detectDrinkSizeBucket(text = '') {
  const s = String(text || '').toLowerCase();
  if (/(?:2[\.,]5\s*l|2[\.,]5\s*litro|mega\s+botella|2500\s*ml)/i.test(s)) return '2.5l';
  if (/(?:1[\.,]5\s*l|1[\.,]5\s*litro|1500\s*ml)/i.test(s)) return '1.5l';
  return '400ml';
}

function isDrinkInsumoOrProduct({ idInsumo = null, idProducto = null, nombre = '', categoria = '' } = {}) {
  if (idInsumo !== null && idInsumo !== undefined && BASE_400ML_DRINK_INSUMO_IDS.has(Number(idInsumo))) {
    return true;
  }
  if (idProducto !== null && idProducto !== undefined && BASE_DRINK_PRODUCT_IDS.has(Number(idProducto))) {
    return true;
  }
  const cat = String(categoria || '').toLowerCase();
  if (/bebida|gaseos|refresco/.test(cat)) return true;
  return DRINK_NAME_RE.test(String(nombre || ''));
}

function resolveBase400mlDrinkInsumoId(variantName = '', prodName = '', prodId = 0) {
  const vn = String(variantName || '').toLowerCase();
  const pn = String(prodName || '').toLowerCase();
  const combined = `${vn} ${pn}`;
  const pid = Number(prodId || 0);

  if (vn.includes('coca') || pid === 8 || pid === 16 || pn.includes('coca')) {
    if (/con az[uú]car|\boriginal\b|\bcl[aá]sic/.test(vn)) return 29;
    if (/sin az[uú]car|\blight\b|\bzero\b/.test(vn)) return 32;
    if (pid === 16 || /sin az[uú]car|\blight\b|\bzero\b/.test(pn)) return 32;
    return 29;
  }

  if (vn.includes('pepsi') || pid === 11 || pn.includes('pepsi')) {
    if (/sin az[uú]car|\blight\b|\bzero\b|\bblack\b/.test(vn)) return 34;
    if (/regular|\boriginal\b/.test(vn)) return 33;
    return /sin az[uú]car|\blight\b|\bzero\b|\bblack\b/.test(pn) ? 34 : 33;
  }

  if (vn.includes('uva')) return 47;
  if (vn.includes('naranja')) return 48;
  if (vn.includes('manzana')) return 30;
  if (vn.includes('colombiana')) return 35;
  if (vn.includes('sprite')) return 36;
  if (vn.includes('quatro') || vn.includes('cuatro') || vn.includes('toronja')) return 37;
  if (vn.includes('agua')) return 31;

  if (pid === 38 || pn.includes('uva')) return 47;
  if (pid === 39 || pn.includes('naranja')) return 48;
  if (pid === 9 || pn.includes('manzana')) return 30;
  if (pid === 12 || pn.includes('colombiana')) return 35;
  if (pid === 13 || pn.includes('sprite')) return 36;
  if (pid === 14 || pn.includes('quatro') || pn.includes('cuatro') || pn.includes('toronja')) return 37;
  if (pid === 10 || pn.includes('agua') || combined.includes('cristal')) return 31;

  return null;
}

const DRINK_FLAVOR_MATCHERS_BY_BASE_INSUMO = {
  29: (n) => /coca/i.test(n) && !/sin\s*az[uú]car|light|zero/i.test(n),
  32: (n) => /coca/i.test(n) && /sin\s*az[uú]car|light|zero/i.test(n),
  30: (n) => /manzana/i.test(n),
  33: (n) => /pepsi/i.test(n) && !/sin\s*az[uú]car|light|zero|black/i.test(n),
  34: (n) => /pepsi/i.test(n) && /sin\s*az[uú]car|light|zero|black/i.test(n),
  35: (n) => /colombiana/i.test(n),
  36: (n) => /sprite/i.test(n),
  37: (n) => /quatro|cuatro|toronja/i.test(n),
  47: (n) => /\buva\b/i.test(n),
  48: (n) => /naranja/i.test(n),
  31: (n) => /agua/i.test(n)
};

function resolveDrinkInsumoWithSize(variantName = '', prodName = '', prodId = 0, allInsumos = []) {
  const baseId = resolveBase400mlDrinkInsumoId(variantName, prodName, prodId);
  if (!baseId) return null;

  const sizeBucket = detectDrinkSizeBucket(`${variantName || ''} ${prodName || ''}`);
  if ((sizeBucket === '1.5l' || sizeBucket === '2.5l') && Array.isArray(allInsumos) && allInsumos.length > 0) {
    const flavorMatcher = DRINK_FLAVOR_MATCHERS_BY_BASE_INSUMO[baseId];
    if (flavorMatcher) {
      const matchedLarge = allInsumos.find((ins) => {
        if (!ins || Number(ins.eliminado || 0) === 1) return false;
        const insName = String(ins.nombre || '');
        return detectDrinkSizeBucket(insName) === sizeBucket && flavorMatcher(insName);
      });
      if (matchedLarge && matchedLarge.idInsumo) {
        return Number(matchedLarge.idInsumo);
      }
    }
  }

  return baseId;
}

module.exports = {
  BASE_400ML_DRINK_INSUMO_IDS,
  BASE_DRINK_PRODUCT_IDS,
  sanitizeChazinBrandName,
  sanitizeComboConfigNames,
  detectDrinkSizeBucket,
  isDrinkInsumoOrProduct,
  resolveBase400mlDrinkInsumoId,
  resolveDrinkInsumoWithSize
};
