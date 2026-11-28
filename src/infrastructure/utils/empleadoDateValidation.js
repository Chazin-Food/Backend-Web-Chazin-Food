const {
  getColombiaDateISO,
  extractDateOnlyISO,
  addDaysColombiaISO,
  getDaysInMonth
} = require('./colombiaDateUtils');

const MIN_CONTRATACION_ISO = '2015-01-01';
const MAX_DIAS_ANTICIPACION_INICIO = 30;

const normalizeTipoContrato = (val) =>
  String(val || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

const CONTRACT_RULES = {
  'termino indefinido': {
    label: 'Término Indefinido',
    fechaFinMode: 'disabled',
    maxYears: null,
    hint: 'En contratos a Término Indefinido no aplica fecha de finalización.'
  },
  'termino fijo': {
    label: 'Término Fijo',
    fechaFinMode: 'required',
    maxYears: 3,
    requiredMessage: 'La fecha de finalización es obligatoria para contratos a Término Fijo',
    hint: 'Contrato a Término Fijo: duración máxima de 3 años (Art. 46 CST).'
  },
  'aprendizaje sena': {
    label: 'Aprendizaje SENA',
    fechaFinMode: 'required',
    maxYears: 2,
    requiredMessage: 'La fecha de finalización es obligatoria para contratos de Aprendizaje SENA',
    hint: 'Contrato de Aprendizaje SENA: duración máxima de 2 años (Ley 789 de 2002).'
  },
  'prestacion de servicios': {
    label: 'Prestación de Servicios',
    fechaFinMode: 'required',
    maxYears: 3,
    requiredMessage: 'La fecha de finalización es obligatoria para contratos de Prestación de Servicios',
    hint: 'Prestación de Servicios: fecha de cierre obligatoria (límite 3 años por periodo).'
  },
  'por obra o labor': {
    label: 'Por Obra o Labor',
    fechaFinMode: 'optional',
    maxYears: 3,
    hint: 'Por Obra o Labor: fecha estimada opcional (límite máximo 3 años).'
  }
};

function getContractRule(tipoContrato) {
  const norm = normalizeTipoContrato(tipoContrato || 'Término Fijo');
  return CONTRACT_RULES[norm] || {
    label: String(tipoContrato || 'Término Fijo').trim() || 'Término Fijo',
    fechaFinMode: 'optional',
    maxYears: 3,
    hint: 'Duración máxima de 3 años desde la fecha de inicio.'
  };
}

function isTerminoIndefinido(val) {
  return getContractRule(val).fechaFinMode === 'disabled';
}

function isTerminoFijo(val) {
  return normalizeTipoContrato(val) === 'termino fijo';
}

function addYearsColombiaISO(isoStr, years) {
  const clean = extractDateOnlyISO(isoStr);
  if (!clean || !Number.isFinite(Number(years))) return null;
  const [y, m, d] = clean.split('-').map(Number);
  const targetYear = y + Number(years);
  const maxDayInMonth = getDaysInMonth(targetYear, m);
  const safeDay = Math.min(d, maxDayInMonth);
  return `${targetYear}-${String(m).padStart(2, '0')}-${String(safeDay).padStart(2, '0')}`;
}

function getNextDayColombiaISO(isoStr) {
  return addDaysColombiaISO(isoStr, 1);
}

/**
 * Valida y normaliza fechaInicio, fechaFin y tipoContrato según normas laborales Colombia.
 * Retorna { isValid, error, fInicio, fFin, todayStr, minInicio, maxInicio, maxFin, rule }.
 */
function validateEmpleadoContractDates({
  tipoContrato = 'Término Fijo',
  fechaInicio,
  fechaFin,
  isEditing = false,
  existingFechaInicio = null,
  todayISO = null
} = {}) {
  const todayStr = todayISO || getColombiaDateISO();
  const rule = getContractRule(tipoContrato);
  const minInicio = MIN_CONTRATACION_ISO;
  const defaultMaxInicio = addDaysColombiaISO(todayStr, MAX_DIAS_ANTICIPACION_INICIO);

  const fInicio = extractDateOnlyISO(fechaInicio);
  const existingInicioISO = extractDateOnlyISO(existingFechaInicio);
  const isUnchangedExistingInicio = Boolean(isEditing && existingInicioISO && fInicio === existingInicioISO);

  const maxInicio = isUnchangedExistingInicio && existingInicioISO > defaultMaxInicio
    ? existingInicioISO
    : defaultMaxInicio;

  if (!fInicio) {
    return {
      isValid: false,
      field: 'fechaInicio',
      error: 'La fecha de inicio de contratación es obligatoria y debe tener un formato válido.',
      fInicio: null,
      fFin: null,
      todayStr,
      minInicio,
      maxInicio,
      maxFin: null,
      rule
    };
  }

  if (fInicio < minInicio) {
    return {
      isValid: false,
      field: 'fechaInicio',
      error: `La fecha de inicio no puede ser anterior al ${minInicio}.`,
      fInicio,
      fFin: null,
      todayStr,
      minInicio,
      maxInicio,
      maxFin: null,
      rule
    };
  }

  if (!isUnchangedExistingInicio && fInicio > defaultMaxInicio) {
    return {
      isValid: false,
      field: 'fechaInicio',
      error: `La fecha de inicio no puede superar ${MAX_DIAS_ANTICIPACION_INICIO} días a partir de hoy (máximo ${defaultMaxInicio}).`,
      fInicio,
      fFin: null,
      todayStr,
      minInicio,
      maxInicio,
      maxFin: null,
      rule
    };
  }

  if (rule.fechaFinMode === 'disabled') {
    return {
      isValid: true,
      field: null,
      error: null,
      fInicio,
      fFin: null,
      todayStr,
      minInicio,
      maxInicio,
      maxFin: null,
      rule
    };
  }

  const fFin = fechaFin ? extractDateOnlyISO(fechaFin) : null;
  const maxFin = rule.maxYears ? addYearsColombiaISO(fInicio, rule.maxYears) : null;

  if (fechaFin && !fFin) {
    return {
      isValid: false,
      field: 'fechaFin',
      error: 'La fecha de finalización no tiene un formato válido.',
      fInicio,
      fFin: null,
      todayStr,
      minInicio,
      maxInicio,
      maxFin,
      rule
    };
  }

  if (rule.fechaFinMode === 'required' && !fFin) {
    return {
      isValid: false,
      field: 'fechaFin',
      error: rule.requiredMessage || `La fecha de finalización es obligatoria para contratos de ${rule.label}.`,
      fInicio,
      fFin: null,
      todayStr,
      minInicio,
      maxInicio,
      maxFin,
      rule
    };
  }

  if (fFin && fFin <= fInicio) {
    return {
      isValid: false,
      field: 'fechaFin',
      error: 'La fecha de finalización debe ser posterior a la fecha de inicio de contratación.',
      fInicio,
      fFin,
      todayStr,
      minInicio,
      maxInicio,
      maxFin,
      rule
    };
  }

  if (fFin && maxFin && fFin > maxFin) {
    return {
      isValid: false,
      field: 'fechaFin',
      error: `La fecha de finalización para "${rule.label}" no puede superar ${rule.maxYears} años desde el inicio (máximo ${maxFin}).`,
      fInicio,
      fFin,
      todayStr,
      minInicio,
      maxInicio,
      maxFin,
      rule
    };
  }

  return {
    isValid: true,
    field: null,
    error: null,
    fInicio,
    fFin,
    todayStr,
    minInicio,
    maxInicio,
    maxFin,
    rule
  };
}

module.exports = {
  MIN_CONTRATACION_ISO,
  MAX_DIAS_ANTICIPACION_INICIO,
  normalizeTipoContrato,
  CONTRACT_RULES,
  getContractRule,
  isTerminoIndefinido,
  isTerminoFijo,
  addYearsColombiaISO,
  getNextDayColombiaISO,
  validateEmpleadoContractDates
};
