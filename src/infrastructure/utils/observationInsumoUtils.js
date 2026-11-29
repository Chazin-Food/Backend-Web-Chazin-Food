/**
 * Motor dinámico de validación y resolución de insumos en observaciones de cocina.
 *
 * Funciona con TODOS los insumos existentes y cualquier insumo nuevo que se agregue
 * a la base de datos o a las fichas técnicas (sin listas estáticas de ingredientes).
 *
 * - Normaliza mayúsculas, minúsculas, tildes y plurales en español.
 * - Detecta exclusiones naturales ("sin cebolla", "SIN CEBOLLA Y TOMATE", "quitar salsa bbq", etc.).
 * - Impide retirar ingredientes base esenciales (pan, carne en hamburguesa, etc.).
 * - Valida que no se escriban insumos inexistentes ni texto basura ("cualquier cosa").
 */

const STOP_WORDS = new Set([
  'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas',
  'de', 'del', 'al', 'en', 'a', 'con', 'para', 'por',
  'favor', 'porfa', 'porfis', 'porfi', 'gracias', 'pls', 'please',
  'tampoco', 'absolutamente', 'nada', 'muy', 'mas', 'menos',
  'todo', 'toda', 'todos', 'todas', 'esto', 'esta', 'ese', 'esa',
  'plato', 'platos', 'hamburguesa', 'hamburguesas', 'perro', 'perros',
  'salchipapa', 'salchipapas', 'comida', 'pedido', 'orden', 'unidad', 'unidades'
]);

const NON_REMOVAL_MODIFIER_WORDS = new Set([
  'aparte', 'extra', 'extras', 'adicional', 'adicionales', 'mas', 'doble',
  'poco', 'poca', 'poquito', 'poquita', 'bastante', 'mucho', 'mucha',
  'bien', 'termino', 'cocida', 'cocido', 'asada', 'asado', 'dorada', 'dorado', 'tostada', 'tostado',
  'dejar', 'porteria', 'timbre', 'llamar', 'avisar', 'tocar', 'entregar',
  'apartamento', 'apto', 'torre', 'casa', 'calle', 'carrera', 'piso', 'edificio', 'bloque', 'unidad',
  'partir', 'cortar', 'mitad', 'caliente', 'frio', 'fria', 'hielo', 'vaso', 'vasos',
  'pitillo', 'pajilla', 'cubiertos', 'servilleta', 'servilletas', 'bolsa', 'bolsas', 'empaque',
  'regalo', 'llevar', 'mesa', 'recoger', 'domicilio', 'urgente', 'rapido'
]);

/**
 * Expresiones legítimas de servicio, empaque o bebida que empiezan por "sin ..."
 * y NO corresponden necesariamente a un insumo de la ficha técnica.
 * Si el término SÍ existe como insumo real en la receta, siempre prevalece el insumo real.
 */
const ALLOWED_NON_INSUMO_REMOVAL_PHRASES = new Set([
  'sal', 'sal adicional', 'sal extra', 'mucha sal',
  'picante', 'aji', 'chile',
  'hielo', 'azucar', 'gas', 'lactosa', 'gluten',
  'pitillo', 'pitillos', 'pajilla', 'pajillas', 'popote', 'popotes', 'sorbete',
  'cubiertos', 'cubierto', 'tenedor', 'cuchara', 'cuchillo',
  'servilleta', 'servilletas',
  'bolsa', 'bolsas', 'empaque', 'empaque especial', 'caja', 'icopor',
  'factura', 'recibo', 'tirilla',
  'timbre', 'tocar timbre', 'tocar el timbre', 'llamar', 'llamada', 'golpear',
  'observaciones', 'observacion', 'notas', 'nota', 'cambios', 'cambio', 'comentarios', 'comentario',
  'adiciones', 'adicionales', 'extras', 'toppings',
  'iva', 'costo', 'domicilio', 'envio', 'grasa', 'aceite'
]);

const SYNONYM_GROUPS = [
  ['tocineta', 'bacon', 'tocino'],
  ['mayonesa', 'mayo'],
  ['bbq', 'barbecue', 'barbacoa'],
  ['pepinillo', 'pickle'],
  ['champinon', 'hongo'],
  ['maiz', 'choclo', 'maicito'],
  ['ketchup', 'catsup'],
  ['cebolla', 'onion'],
  ['tomate', 'tomato'],
  ['lechuga', 'lettuce'],
  ['queso', 'cheese'],
  ['aguacate', 'avocado']
];

const SYNONYM_MAP = new Map();
for (const group of SYNONYM_GROUPS) {
  for (const w of group) {
    SYNONYM_MAP.set(w, new Set(group));
  }
}

const PHRASE_SYNONYMS = {
  ketchup: 'salsa de tomate',
  catsup: 'salsa de tomate',
  'salsa catsup': 'salsa de tomate',
  'salsa ketchup': 'salsa de tomate'
};

const KEYBOARD_MASH_SUBSTRINGS = [
  'asdf', 'qwer', 'zxcv', 'hjkl', 'uiop', 'fghj', 'vbnm',
  'dfgh', 'xcvb', 'qwerty', 'lkjh', 'mnbv', 'poiu', 'jklm', 'tyui'
];

const SYSTEM_NOTE_PREFIX_RE = /^(?:empaque\s+especial\s+para\s+llevar\s+solicitado|¡?promo\s+2x1!?.*|topping\s+extra\s+evento.*|bebidas?\s+combo\s*:.*|presentaci[oó]n\s*:.*|versi[oó]n\s*:.*|tama[nñ]o\s*:.*|sabor\s*:.*)$/i;

const REMOVAL_TRIGGER_START_RE = /^(?:por\s+favor\s+|porfa\s+)?(?:sin|quitar(?:le|les)?|retirar(?:le|les)?|sacar(?:le|les)?|excluir(?:le|les)?|omitir(?:le|les)?|nada\s+de|no\s+(?:poner(?:le|les)?|echar(?:le|les)?|incluir(?:le|les)?|agregar(?:le|les)?|llevar|traer|quiero|deseo|le\s+pongan|le\s+echen|con))\b\s*(.*)$/i;

const REMOVAL_TRIGGER_INLINE_RE = /\b(?:sin|quitar(?:le|les)?|retirar(?:le|les)?|sacar(?:le|les)?|excluir(?:le|les)?|omitir(?:le|les)?|nada\s+de|no\s+(?:poner(?:le|les)?|echar(?:le|les)?|incluir(?:le|les)?|agregar(?:le|les)?|llevar|traer|quiero|deseo|le\s+pongan|le\s+echen))\b/gi;

const ALLOWED_CHARS_RE = /^[a-zA-Z0-9ñÑáéíóúÁÉÍÓÚüÜ\s.,;:/#°º()\-+'"!?¡¿•&%]+$/;

function normalizeInsumoText(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getTokenForms(token) {
  const clean = normalizeInsumoText(token).replace(/\s+/g, '');
  const forms = new Set();
  if (!clean) return forms;
  forms.add(clean);

  if (clean.length >= 5 && clean.endsWith('ces')) {
    forms.add(`${clean.slice(0, -3)}z`);
  }
  if (clean.length >= 5 && clean.endsWith('es')) {
    forms.add(clean.slice(0, -1));
    const prev = clean[clean.length - 3];
    if ('nrldjsz'.includes(prev)) {
      forms.add(clean.slice(0, -2));
    }
  } else if (clean.length >= 4 && clean.endsWith('s') && !clean.endsWith('ss')) {
    forms.add(clean.slice(0, -1));
  }

  for (const f of Array.from(forms)) {
    const syns = SYNONYM_MAP.get(f);
    if (syns) {
      for (const s of syns) forms.add(s);
    }
  }

  return forms;
}

function getSignificantTokens(text) {
  const norm = normalizeInsumoText(text);
  if (!norm) return [];
  const rawTokens = norm.split(' ').filter(Boolean);
  const filtered = rawTokens.filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
  return filtered.length > 0 ? filtered : rawTokens;
}

function stripLeadingTrailingFillers(rawTerm) {
  let clean = String(rawTerm || '').trim();
  clean = clean
    .replace(/^(?:por\s+favor|porfa|porfis|porfi|gracias|pls|please|nada\s+de|tampoco|absolutamente|el|la|los|las|un|una|unos|unas|de|del)\b\s*/gi, '')
    .replace(/\b(?:por\s+favor|porfa|porfis|porfi|gracias|pls|please|tampoco|en\s+absoluto|para\s+nada|en\s+la\s+hamburguesa|en\s+el\s+perro|en\s+las\s+papas|en\s+el\s+plato|en\s+los\s+platos|en\s+la\s+comida|en\s+todas|en\s+todos)\s*$/gi, '')
    .replace(/^[\s\-:.,;!?¡¿()]+|[\s\-:.,;!?¡¿()]+$/g, '')
    .trim();

  // Segunda pasada por si había artículo después de cortesía (ej. "por favor la cebolla")
  clean = clean
    .replace(/^(?:el|la|los|las|un|una|unos|unas|de|del)\b\s*/i, '')
    .replace(/\b(?:por\s+favor|porfa|gracias)\s*$/i, '')
    .trim();

  return clean;
}

/**
 * Determina si un insumo es esencial/base del producto (no retirable por observaciones).
 * Espejo de Frontend `ingredientUtils.js`.
 */
function isEssentialRecipeInsumo(ingredientName, productContext = null) {
  if (!ingredientName || !productContext) return false;
  const ingName = normalizeInsumoText(ingredientName);
  const prodName = normalizeInsumoText(
    typeof productContext === 'string' ? productContext : (productContext.nombre || productContext.productName || '')
  );
  const catName = normalizeInsumoText(
    typeof productContext === 'object'
      ? (productContext.categoria?.nombre || productContext.categoria || productContext.categoriaNombre || '')
      : ''
  );

  if (!ingName) return false;

  // Ingredientes siempre personalizables / retirables
  if (
    /\b(lechuga|tomate|tocineta|bacon|tocino|queso|cheddar|mozzarella|costeno|cebolla|salsa|tartara|bbq|mayonesa|mostaza|ketchup|pina|ripio|guacamole|aguacate|jalapeno|suero|maiz|champinon|pepinillo|aceituna)\b/.test(ingName)
  ) {
    return false;
  }

  const isBurger = catName.includes('hamburguesa') || prodName.includes('hamburguesa') || prodName.includes('burger');
  if (isBurger) {
    if (
      /\b(pan|panes|brioche|carne|res|beef|patty|pollo|pechuga)\b/.test(ingName)
    ) {
      return true;
    }
  }

  const isHotDog = catName.includes('perro') || prodName.includes('perro') || prodName.includes('hot dog');
  if (isHotDog) {
    if (
      /\b(pan|panes|perro|brioche|salchicha|suiza|americana|chorizo|butifarra|embutido)\b/.test(ingName)
    ) {
      return true;
    }
  }

  const isSalchipapa = catName.includes('salchipapa') || prodName.includes('salchipapa');
  if (isSalchipapa) {
    if (
      /\b(papa|papas|francesa|salchicha|suiza|americana|chorizo|embutido)\b/.test(ingName)
    ) {
      return true;
    }
  }

  const isCombo = catName.includes('combo') || prodName.includes('combo');
  if (isCombo) {
    if (
      /\b(pan|panes|carne|res|salchicha|pollo)\b/.test(ingName)
    ) {
      return true;
    }
  }

  const isPapasPlate =
    (catName.includes('acompa') || catName.includes('guarnic') || catName.includes('papa')) &&
    (prodName.includes('papa') || prodName.includes('francesa'));
  if (isPapasPlate) {
    if (/\b(papa|papas|francesa|casco|espiral)\b/.test(ingName)) {
      return true;
    }
  }

  const isAlitas = catName.includes('alita') || prodName.includes('alita');
  if (isAlitas) {
    if (/\b(alita|alitas|pollo)\b/.test(ingName)) {
      return true;
    }
  }

  return false;
}

/**
 * Comprueba si un término de exclusión (ej. "cebolla", "CEBOLLAS", "salsa bbq", "jalapeño")
 * corresponde dinámicamente a un insumo real (ej. "Cebolla Cabezona Blanca", "Salsa BBQ Ahumada Artesanal").
 * Usa coincidencia por tokens completos y formas singular/plural para evitar falsos positivos
 * (ej. "sal" NO coincide con "salsa" ni con "salchicha").
 */
function doesTermMatchInsumo(rawTerm, insumoName) {
  const normTermRaw = normalizeInsumoText(rawTerm);
  const normInsumo = normalizeInsumoText(insumoName);
  if (!normTermRaw || !normInsumo || normTermRaw.length < 3) return false;

  const candidateTerms = [normTermRaw];
  if (PHRASE_SYNONYMS[normTermRaw]) {
    candidateTerms.push(PHRASE_SYNONYMS[normTermRaw]);
  }

  const insumoTokens = getSignificantTokens(normInsumo);
  if (insumoTokens.length === 0) return false;
  const insumoTokenFormSets = insumoTokens.map((t) => getTokenForms(t));

  const tokensMatch = (tA, formsB) => {
    const formsA = getTokenForms(tA);
    for (const f of formsA) {
      if (formsB.has(f)) return true;
    }
    return false;
  };

  for (const cand of candidateTerms) {
    if (cand === normInsumo) return true;

    const termTokens = getSignificantTokens(cand);
    if (termTokens.length === 0) continue;

    // 1. Todos los tokens significativos del término aparecen como tokens del insumo
    //    Ej: "cebolla" -> "Cebolla Cabezona Blanca" (true)
    //    Ej: "cebolla caramelizada" -> "Cebolla Caramelizada" (true), "Cebolla Blanca" (false)
    //    Ej: "bbq" -> "Salsa BBQ Ahumada Artesanal" (true)
    //    Ej: "sal" -> "Salsa BBQ" (FALSE, porque "sal" !== "salsa")
    const allTermTokensInInsumo = termTokens.every((tt) =>
      insumoTokenFormSets.some((insForms) => tokensMatch(tt, insForms))
    );
    if (allTermTokensInInsumo) return true;

    // 2. Todos los tokens significativos del insumo aparecen dentro del término
    //    Ej: término "cebolla cabezona blanca fresca" -> insumo "Cebolla Cabezona Blanca" (true)
    const hasMeaningfulInsumoToken = insumoTokens.some((t) => t.length >= 3);
    if (hasMeaningfulInsumoToken && termTokens.length >= insumoTokens.length) {
      const termTokenFormSets = termTokens.map((t) => getTokenForms(t));
      const allInsumoTokensInTerm = insumoTokens.every((it) =>
        termTokenFormSets.some((tForms) => tokensMatch(it, tForms))
      );
      if (allInsumoTokensInTerm) return true;
    }
  }

  return false;
}

/**
 * Valida que el texto de observaciones no sea basura aleatoria ("asdfgh", "jjjjj", "@@##", "12345").
 */
function validateObservationGibberish(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return null;

  if (!ALLOWED_CHARS_RE.test(trimmed)) {
    return 'Usa solo letras, números y puntuación básica en las observaciones.';
  }

  const alphaNum = trimmed.replace(/[^a-zA-Z0-9ñÑáéíóúÁÉÍÓÚüÜ]/g, '');
  if (alphaNum.length < 3) {
    return 'Escribe una indicación clara (ej. "Sin cebolla", "Salsas aparte" o "Timbre 201").';
  }

  // Solo dígitos sin contexto
  if (/^\d+$/.test(alphaNum)) {
    return 'Agrega contexto a los números (ej. "Timbre 201" o "Apto 402").';
  }

  // 4+ letras o signos repetidos consecutivamente (ej. "aaaa", "ssss", "....", "????")
  if (/([a-zA-ZñÑáéíóúÁÉÍÓÚüÜ.,!?\-+/])\1{3,}/u.test(trimmed)) {
    return 'La observación contiene caracteres repetidos no válidos. Escribe una indicación clara para cocina.';
  }

  const normalized = normalizeInsumoText(trimmed);

  // Patrones repetitivos de 2 a 4 letras (ej. "asdasd", "qweqwe", "blablabla", "jajaja")
  if (/\b([a-z]{2,4})\1{2,}\b/.test(normalized)) {
    return 'Escribe una observación válida para cocina o entrega (no texto repetitivo).';
  }

  const words = normalized.split(' ').filter(Boolean);
  for (const w of words) {
    // Detectar secuencias de teclado tipo "asdf", "qwerty", "zxcv"
    if (w.length >= 4 && KEYBOARD_MASH_SUBSTRINGS.some((mash) => w.includes(mash))) {
      return `El texto "${w}" no parece una indicación válida para cocina.`;
    }

    // Palabras puramente alfabéticas de 5+ letras sin vocales o con 5+ consonantes seguidas
    if (/^[a-z]+$/.test(w)) {
      if (w.length >= 5 && !/[aeiouy]/.test(w)) {
        return `El texto "${w}" no parece una palabra válida. Escribe una indicación clara.`;
      }
      if (/[bcdfghjklmnpqrstvwxyz]{5,}/.test(w)) {
        return `El texto "${w}" no parece una indicación válida. Revisa la escritura.`;
      }
    }

    // Alternancia aleatoria de letras y dígitos (ej. "a1b2c3d4") — permitir formatos como "3/4", "402b", "2x1", "400ml"
    if (/^[a-z0-9]+$/.test(w) && /[a-z]/.test(w) && /\d/.test(w)) {
      const transitions = (w.match(/[a-z](?=\d)|\d(?=[a-z])/g) || []).length;
      if (transitions >= 3) {
        return `El texto "${w}" no parece una indicación válida para cocina.`;
      }
    }
  }

  return null;
}

function splitCompoundRemovalPhrase(rawBody) {
  if (!rawBody) return [];
  // Separar si se repiten disparadores (ej. "cebolla y sin tomate" o "cebolla sin salsa")
  const cleaned = String(rawBody)
    .replace(/\b(?:y|e|ni)\s+(?:sin|quitar(?:le|les)?|retirar(?:le|les)?|sacar(?:le|les)?|nada\s+de|no\s+(?:poner(?:le|les)?|echar(?:le|les)?|incluir(?:le|les)?))\b/gi, '|')
    .replace(/\b(?:sin|quitar(?:le|les)?|retirar(?:le|les)?|sacar(?:le|les)?|nada\s+de)\b/gi, '|')
    .replace(/\s+(?:y|e|ni)\s+/gi, '|');

  return cleaned
    .split('|')
    .map((part) => stripLeadingTrailingFillers(part))
    .filter(Boolean);
}

function segmentHasNonRemovalModifier(segment) {
  const words = normalizeInsumoText(segment).split(' ').filter(Boolean);
  return words.some((w) => NON_REMOVAL_MODIFIER_WORDS.has(w));
}

function stripSystemSegments(rawText) {
  if (!rawText || typeof rawText !== 'string') return '';
  const parts = rawText.split(/[•|\n]+/);
  const userParts = parts
    .map((p) => p.trim())
    .filter((p) => p && !SYSTEM_NOTE_PREFIX_RE.test(p));
  return userParts.join(' • ');
}

function normalizeInsumoEntries(dishInsumos = []) {
  if (!Array.isArray(dishInsumos)) return [];
  const entries = [];
  for (const item of dishInsumos) {
    if (!item) continue;
    if (typeof item === 'string') {
      const nombre = item.trim();
      if (nombre) {
        entries.push({
          idInsumo: null,
          nombre,
          esencial: false,
          dishName: ''
        });
      }
    } else if (typeof item === 'object') {
      const nombre = String(
        item.nombre || item.nombreInsumo || item.insumo?.nombre || ''
      ).trim();
      if (!nombre) continue;
      const idInsumo = item.idInsumo ?? item.insumo?.idInsumo ?? item.id ?? null;
      const dishName = String(item.dishName || item.productName || '').trim();
      const esencial =
        typeof item.esencial === 'boolean'
          ? item.esencial
          : Boolean(dishName && isEssentialRecipeInsumo(nombre, dishName));
      entries.push({
        idInsumo: idInsumo !== null && idInsumo !== undefined ? Number(idInsumo) || null : null,
        nombre,
        esencial,
        dishName
      });
    }
  }
  return entries;
}

/**
 * Extrae todos los términos de exclusión de un texto de observación libre.
 * Si se proveen `insumoEntries`, también soporta listas con coma después de "sin ..."
 * (ej. "Sin cebolla, tomate y lechuga") y formas cortas ("no cebolla") sin confundirlas
 * con notas de entrega ("no llamar al timbre", "salsas aparte").
 */
function extractRemovalClausesFromText(rawText, insumoEntries = []) {
  const userText = stripSystemSegments(rawText);
  if (!userText) {
    return { terms: [], hasEmptyRemovalTrigger: false, nonRemovalSegments: [] };
  }

  const terms = [];
  const nonRemovalSegments = [];
  let hasEmptyRemovalTrigger = false;

  const majorBlocks = userText
    .split(/[;•|\n.]+/)
    .map((b) => b.trim())
    .filter(Boolean);

  for (const block of majorBlocks) {
    const commaParts = block
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean);

    let afterRemovalClause = false;

    for (const seg of commaParts) {
      const startMatch = seg.match(REMOVAL_TRIGGER_START_RE);
      if (startMatch) {
        const body = String(startMatch[1] || '').trim();
        const extracted = splitCompoundRemovalPhrase(body);
        if (extracted.length === 0) {
          hasEmptyRemovalTrigger = true;
        } else {
          for (const t of extracted) {
            terms.push({ raw: t, normalized: normalizeInsumoText(t) });
          }
        }
        afterRemovalClause = true;
        continue;
      }

      // Trigger en mitad del segmento (ej. "hamburguesa sin cebolla y tomate")
      const inlineMatches = Array.from(seg.matchAll(REMOVAL_TRIGGER_INLINE_RE));
      if (inlineMatches.length > 0) {
        const firstIdx = inlineMatches[0].index;
        const prefix = seg.slice(0, firstIdx).trim();
        if (prefix) nonRemovalSegments.push(prefix);

        const triggerEnd = firstIdx + inlineMatches[0][0].length;
        const body = seg.slice(triggerEnd).trim();
        const extracted = splitCompoundRemovalPhrase(body);
        if (extracted.length === 0) {
          hasEmptyRemovalTrigger = true;
        } else {
          for (const t of extracted) {
            terms.push({ raw: t, normalized: normalizeInsumoText(t) });
          }
        }
        afterRemovalClause = true;
        continue;
      }

      // Forma corta "no <insumo>" (ej. "no cebolla", "NO TOMATE") solo si coincide con un insumo real
      const bareNoMatch = seg.match(/^no\s+(.+)$/i);
      if (bareNoMatch && insumoEntries.length > 0 && !segmentHasNonRemovalModifier(bareNoMatch[1])) {
        const candidateParts = splitCompoundRemovalPhrase(bareNoMatch[1]);
        if (
          candidateParts.length > 0 &&
          candidateParts.every((p) => insumoEntries.some((ins) => doesTermMatchInsumo(p, ins.nombre)))
        ) {
          for (const t of candidateParts) {
            terms.push({ raw: t, normalized: normalizeInsumoText(t) });
          }
          afterRemovalClause = true;
          continue;
        }
      }

      // Continuación tras coma de una cláusula "sin ..." (ej. "Sin cebolla, tomate y lechuga")
      if (afterRemovalClause && insumoEntries.length > 0 && !segmentHasNonRemovalModifier(seg)) {
        const candidateParts = splitCompoundRemovalPhrase(seg);
        if (
          candidateParts.length > 0 &&
          candidateParts.every((p) => insumoEntries.some((ins) => doesTermMatchInsumo(p, ins.nombre)))
        ) {
          for (const t of candidateParts) {
            terms.push({ raw: t, normalized: normalizeInsumoText(t) });
          }
          continue;
        }
      }

      afterRemovalClause = false;
      nonRemovalSegments.push(seg);
    }
  }

  return { terms, hasEmptyRemovalTrigger, nonRemovalSegments };
}

/**
 * Valida y analiza un texto de observación contra la lista dinámica de insumos reales
 * de un plato o de todos los platos del pedido.
 */
function analyzeKitchenObservation(rawText, dishInsumos = [], options = {}) {
  const {
    isDrink = false,
    insumosLoaded = true,
    scope = 'item' // 'item' | 'order'
  } = options;

  const userText = stripSystemSegments(rawText);
  const insumoEntries = normalizeInsumoEntries(dishInsumos);

  if (!userText) {
    return {
      isValid: true,
      hasRemovalTerms: false,
      matchedRemovable: [],
      blockedEssential: [],
      unknownTerms: [],
      allowedServiceTerms: [],
      gibberishError: null,
      emptyRemovalError: null,
      errorMessage: null,
      availableRemovableNames: []
    };
  }

  const gibberishError = validateObservationGibberish(userText);
  const { terms, hasEmptyRemovalTrigger } = extractRemovalClausesFromText(userText, insumoEntries);

  const emptyRemovalError = hasEmptyRemovalTrigger
    ? 'Especifica qué ingrediente deseas retirar (ej. "Sin cebolla").'
    : null;

  const matchedRemovableMap = new Map();
  const blockedEssentialMap = new Map();
  const unknownTerms = [];
  const allowedServiceTerms = [];

  const availableRemovableNames = [];
  const seenRemovablePreview = new Set();
  for (const ins of insumoEntries) {
    if (ins.esencial) continue;
    const key = normalizeInsumoText(ins.nombre);
    if (!key || seenRemovablePreview.has(key)) continue;
    seenRemovablePreview.add(key);
    availableRemovableNames.push(ins.nombre);
  }

  for (const termObj of terms) {
    const rawTerm = termObj.raw;
    const normTerm = termObj.normalized;
    if (!normTerm) continue;

    // 1. Buscar coincidencias dinámicas en TODOS los insumos reales del plato / pedido
    const remMatches = [];
    const essMatches = [];

    for (const ins of insumoEntries) {
      if (doesTermMatchInsumo(normTerm, ins.nombre)) {
        if (ins.esencial) {
          essMatches.push(ins);
        } else {
          remMatches.push(ins);
        }
      }
    }

    if (remMatches.length > 0) {
      for (const m of remMatches) {
        const key = m.idInsumo ? `id:${m.idInsumo}` : `name:${normalizeInsumoText(m.nombre)}`;
        if (!matchedRemovableMap.has(key)) {
          matchedRemovableMap.set(key, {
            idInsumo: m.idInsumo,
            nombre: m.nombre,
            matchedTerms: [rawTerm],
            dishNames: m.dishName ? [m.dishName] : []
          });
        } else {
          const prev = matchedRemovableMap.get(key);
          if (!prev.matchedTerms.includes(rawTerm)) prev.matchedTerms.push(rawTerm);
          if (m.dishName && !prev.dishNames.includes(m.dishName)) prev.dishNames.push(m.dishName);
        }
      }
      continue;
    }

    if (essMatches.length > 0) {
      for (const m of essMatches) {
        const key = m.idInsumo ? `id:${m.idInsumo}` : `name:${normalizeInsumoText(m.nombre)}`;
        if (!blockedEssentialMap.has(key)) {
          blockedEssentialMap.set(key, {
            idInsumo: m.idInsumo,
            nombre: m.nombre,
            term: rawTerm,
            dishNames: m.dishName ? [m.dishName] : []
          });
        }
      }
      continue;
    }

    // 2. Verificar si es una indicación válida de servicio / bebida (ej. "sin hielo", "sin pitillo", "sin servilletas")
    const isAllowedService =
      ALLOWED_NON_INSUMO_REMOVAL_PHRASES.has(normTerm) ||
      (isDrink && ['limon', 'vaso', 'vasos', 'tapa', 'escarchado'].includes(normTerm));

    if (isAllowedService) {
      allowedServiceTerms.push(rawTerm);
      continue;
    }

    // 3. Si los insumos ya cargaron, marcar como insumo no encontrado en la receta
    if (insumosLoaded) {
      unknownTerms.push({ raw: rawTerm, normalized: normTerm });
    }
  }

  const matchedRemovable = Array.from(matchedRemovableMap.values());
  const blockedEssential = Array.from(blockedEssentialMap.values());

  let errorMessage = null;
  if (gibberishError) {
    errorMessage = gibberishError;
  } else if (emptyRemovalError) {
    errorMessage = emptyRemovalError;
  } else if (blockedEssential.length > 0) {
    const firstEss = blockedEssential[0];
    errorMessage = `"${firstEss.nombre}" es un ingrediente base esencial y no se puede retirar desde observaciones.`;
  } else if (unknownTerms.length > 0) {
    const missingLabel = unknownTerms.map((u) => `"${u.raw}"`).join(', ');
    if (availableRemovableNames.length > 0) {
      const previewList = availableRemovableNames.slice(0, 6).join(', ');
      const moreSuffix = availableRemovableNames.length > 6 ? '…' : '';
      errorMessage =
        scope === 'order'
          ? `El insumo ${missingLabel} no hace parte de los productos de tu pedido. Ingredientes que puedes retirar: ${previewList}${moreSuffix}.`
          : `El insumo ${missingLabel} no hace parte de este plato. Ingredientes que puedes retirar: ${previewList}${moreSuffix}.`;
    } else {
      errorMessage =
        scope === 'order'
          ? `Los productos de tu pedido no tienen un ingrediente retirable llamado ${missingLabel}.`
          : `Este producto no tiene un ingrediente retirable llamado ${missingLabel}.`;
    }
  }

  return {
    isValid: !errorMessage,
    hasRemovalTerms: terms.length > 0,
    matchedRemovable,
    blockedEssential,
    unknownTerms,
    allowedServiceTerms,
    gibberishError,
    emptyRemovalError,
    errorMessage,
    availableRemovableNames
  };
}

/**
 * Extrae nombres e IDs de ingredientes removidos combinando ítem, producto en observaciones
 * y especificaciones globales de la orden (Checkout).
 */
function extractRemovedIngredientSignals({ detailItem = null, obsProdItem = null, orderObsObj = null, dishInsumos = [] } = {}) {
  const removedNames = new Set();
  const removedIds = new Set();
  const insumoEntries = normalizeInsumoEntries(dishInsumos);

  const collectFromList = (list) => {
    if (!Array.isArray(list)) return;
    for (const entry of list) {
      if (entry === null || entry === undefined) continue;
      if (typeof entry === 'number' || (typeof entry === 'string' && /^\d+$/.test(entry.trim()))) {
        removedIds.add(Number(entry));
      } else if (typeof entry === 'string') {
        const cleaned = stripLeadingTrailingFillers(entry.replace(/^sin\s+/i, ''));
        const norm = normalizeInsumoText(cleaned);
        if (norm) removedNames.add(norm);
      } else if (typeof entry === 'object') {
        const idCandidate = entry.idInsumo ?? entry.insumoId ?? entry.id;
        if (idCandidate !== undefined && idCandidate !== null && /^\d+$/.test(String(idCandidate))) {
          removedIds.add(Number(idCandidate));
        }
        const nameCandidate = entry.nombre || entry.name || entry.insumoNombre;
        if (nameCandidate) {
          const cleaned = stripLeadingTrailingFillers(String(nameCandidate).replace(/^sin\s+/i, ''));
          const norm = normalizeInsumoText(cleaned);
          if (norm) removedNames.add(norm);
        }
      }
    }
  };

  const collectFromPersonalizaciones = (persObj) => {
    if (!persObj) return;
    if (Array.isArray(persObj)) {
      for (const entry of persObj) {
        if (typeof entry === 'string' && /^sin\s+/i.test(entry.trim())) {
          const cleaned = stripLeadingTrailingFillers(entry.trim().replace(/^sin\s+/i, ''));
          const norm = normalizeInsumoText(cleaned);
          if (norm) removedNames.add(norm);
        }
      }
      return;
    }
    if (typeof persObj === 'object') {
      for (const [k, val] of Object.entries(persObj)) {
        if (val === false || val === 0 || val === 'false') {
          if (/^\d+$/.test(String(k).trim())) {
            removedIds.add(Number(k));
          } else {
            const cleaned = stripLeadingTrailingFillers(String(k).replace(/^sin\s+/i, ''));
            const norm = normalizeInsumoText(cleaned);
            if (norm) removedNames.add(norm);
          }
        }
      }
    }
  };

  const parseRawText = (rawText) => {
    if (!rawText || typeof rawText !== 'string') return;
    let textToParse = rawText;
    if (rawText.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(rawText);
        collectFromList(parsed.ingredientesRemovidos || parsed.removedIngredients || parsed.sinIngredientes);
        collectFromPersonalizaciones(parsed.personalizaciones);
        textToParse = [parsed.observaciones, parsed.observacion, parsed.nota, parsed.especificaciones]
          .filter(Boolean)
          .join(' | ');
      } catch (_) {
        // continuar como texto plano
      }
    }

    const { terms } = extractRemovalClausesFromText(textToParse, insumoEntries);
    for (const t of terms) {
      if (t.normalized) removedNames.add(t.normalized);
    }
  };

  for (const src of [detailItem, obsProdItem]) {
    if (!src || typeof src !== 'object') continue;
    collectFromList(src.ingredientesRemovidos || src.removedIngredients || src.sinIngredientes);
    collectFromPersonalizaciones(src.personalizaciones);
    parseRawText(src.observaciones);
    parseRawText(src.observacion);
    parseRawText(src.nota);
    parseRawText(src.especificaciones);
  }

  if (orderObsObj && typeof orderObsObj === 'object') {
    parseRawText(orderObsObj.especificaciones);
    parseRawText(orderObsObj.nota);
    parseRawText(orderObsObj.observacion);
  } else if (typeof orderObsObj === 'string') {
    parseRawText(orderObsObj);
  }

  return {
    removedNames: Array.from(removedNames),
    removedIds
  };
}

/**
 * Determina si un insumo de una receta fue omitido por el cliente ("Sin ..."),
 * considerando:
 *  - Lista estructurada `ingredientesRemovidos`
 *  - Observaciones/notas del producto
 *  - Especificaciones generales del pedido (Checkout)
 *  - Protección de ingredientes base esenciales
 */
function isInsumoRemovedByObservations(insumo, { detailItem = null, obsProdItem = null, orderObsObj = null, productContext = null, dishInsumos = [] } = {}) {
  if (!insumo) return false;
  const insumoName = typeof insumo === 'string' ? insumo : (insumo.nombre || insumo.nombreInsumo || '');
  const insumoId = typeof insumo === 'object' ? Number(insumo.idInsumo || insumo.id || 0) : 0;

  if (!insumoName && !insumoId) return false;

  // Nunca omitir ingredientes base esenciales (ej. carne o pan en hamburguesa)
  if (productContext && insumoName && isEssentialRecipeInsumo(insumoName, productContext)) {
    return false;
  }

  const effectiveDishInsumos =
    Array.isArray(dishInsumos) && dishInsumos.length > 0
      ? dishInsumos
      : [{ idInsumo: insumoId || null, nombre: insumoName }];

  const { removedNames, removedIds } = extractRemovedIngredientSignals({
    detailItem,
    obsProdItem,
    orderObsObj,
    dishInsumos: effectiveDishInsumos
  });

  if (insumoId && removedIds.has(insumoId)) {
    return true;
  }

  if (!insumoName || removedNames.length === 0) return false;

  return removedNames.some((term) => doesTermMatchInsumo(term, insumoName));
}

/**
 * Resuelve todos los nombres canónicos de insumos de un plato que fueron omitidos
 * por el cliente (combinando `ingredientesRemovidos`, notas del ítem y notas del pedido).
 */
function resolveRemovedInsumosForDish(dishInsumos = [], { detailItem = null, obsProdItem = null, orderObsObj = null, productContext = null } = {}) {
  const entries = normalizeInsumoEntries(dishInsumos);
  const resolved = [];
  const seen = new Set();

  for (const ins of entries) {
    const matched = isInsumoRemovedByObservations(ins, {
      detailItem,
      obsProdItem,
      orderObsObj,
      productContext,
      dishInsumos: entries
    });
    if (matched) {
      const key = normalizeInsumoText(ins.nombre);
      if (!seen.has(key)) {
        seen.add(key);
        resolved.push(ins);
      }
    }
  }

  return resolved;
}

module.exports = {
  normalizeInsumoText,
  getTokenForms,
  getSignificantTokens,
  isEssentialRecipeInsumo,
  doesTermMatchInsumo,
  validateObservationGibberish,
  extractRemovalClausesFromText,
  analyzeKitchenObservation,
  extractRemovedIngredientSignals,
  isInsumoRemovedByObservations,
  resolveRemovedInsumosForDish
};
