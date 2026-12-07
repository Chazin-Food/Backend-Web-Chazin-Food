const { Op } = require('sequelize');
const { Insumo, LoteInsumo } = require('../../persistence/models');
const { getColombiaDateISO } = require('../../infrastructure/utils/colombiaDateUtils');
const { computeInsumoStockBreakdown, groupLotesByInsumo } = require('../../infrastructure/utils/stockFefoUtils');
const { invalidateNamespaces } = require('../../infrastructure/utils/apiCache');
const { ensureInsumoPaqueteSchemaOnce } = require('../../infrastructure/utils/dbUtils');

const ADICION_FULL_ATTRIBUTES = [
  'idInsumo',
  'nombre',
  'descripcion',
  'imagen',
  'precioAdicion',
  'stock',
  'fechaVencimiento',
  'unidadMedida',
  'porcionMinimaCantidad',
  'porcionMinimaUnidad',
  'tamanioPaquete',
  'estado',
  'esAdicion',
  'eliminado'
];

const ADICION_CORE_ATTRIBUTES = [
  'idInsumo',
  'nombre',
  'descripcion',
  'imagen',
  'precioAdicion',
  'stock',
  'fechaVencimiento',
  'unidadMedida',
  'estado',
  'esAdicion',
  'eliminado'
];

async function findAdicionInsumosSafe(whereClause) {
  try {
    return await Insumo.findAll({
      attributes: ADICION_FULL_ATTRIBUTES,
      where: whereClause
    });
  } catch (err) {
    if (/Unknown column/i.test(String(err?.message || ''))) {
      await ensureInsumoPaqueteSchemaOnce().catch(() => {});
      try {
        return await Insumo.findAll({
          attributes: ADICION_FULL_ATTRIBUTES,
          where: whereClause
        });
      } catch (_) {
        return await Insumo.findAll({
          attributes: ADICION_CORE_ATTRIBUTES,
          where: whereClause
        });
      }
    }
    throw err;
  }
}

async function findAdicionByPkSafe(id) {
  try {
    return await Insumo.findByPk(id, { attributes: ADICION_FULL_ATTRIBUTES });
  } catch (err) {
    if (/Unknown column/i.test(String(err?.message || ''))) {
      await ensureInsumoPaqueteSchemaOnce().catch(() => {});
      try {
        return await Insumo.findByPk(id, { attributes: ADICION_FULL_ATTRIBUTES });
      } catch (_) {
        return await Insumo.findByPk(id, { attributes: ADICION_CORE_ATTRIBUTES });
      }
    }
    throw err;
  }
}

function parsePaqueteSize(tamanioPaquete) {
  if (!tamanioPaquete) return 1;
  const str = String(tamanioPaquete).trim();
  const matchX = str.match(/^\d+\s*[xX×]\s*(\d+(?:[.,]\d+)?)$/);
  if (matchX) {
    const val = parseFloat(matchX[1].replace(',', '.'));
    return val > 0 ? val : 1;
  }
  const matchNum = str.match(/(\d+(?:[.,]\d+)?)/);
  if (matchNum) {
    const val = parseFloat(matchNum[1].replace(',', '.'));
    return val > 0 ? val : 1;
  }
  return 1;
}

function convertAdicionUnits(amount, fromUnit, toUnit, insumoObj = null) {
  if (!amount || isNaN(amount)) return 0;
  if (!fromUnit || !toUnit) return Number(amount);

  const from = String(fromUnit).toLowerCase().trim();
  const to = String(toUnit).toLowerCase().trim();
  if (from === to) return Number(amount);

  const isKg = (u) => u.includes('kg') || u.includes('kilo');
  const isGr = (u) => u.includes('gr') || u.includes('gram');
  const isMg = (u) => u.includes('mg') || u.includes('miligram');
  const isLb = (u) => u === 'lb' || u.includes('libra') || u.includes('(lb)');
  const isLt = (u) => u.includes('lt') || u.includes('litro');
  const isMl = (u) => u.includes('ml') || u.includes('mililitro') || u.includes('cc');
  const isPaq = (u) => u.includes('paq');
  const isUnd = (u) => u.includes('und') || u === 'ud' || u.includes('unidad') || u.includes('porc');

  if (isPaq(to) && isUnd(from)) {
    return Number(amount) / parsePaqueteSize(insumoObj?.tamanioPaquete);
  }

  const weightToGr = (u) => {
    if (isKg(u)) return 1000;
    if (isGr(u)) return 1;
    if (isMg(u)) return 0.001;
    if (isLb(u)) return 453.592;
    return null;
  };
  const fromW = weightToGr(from);
  const toW = weightToGr(to);
  if (fromW && toW) return (Number(amount) * fromW) / toW;

  if (isLt(from) && isMl(to)) return Number(amount) * 1000;
  if (isMl(from) && isLt(to)) return Number(amount) / 1000;

  return Number(amount);
}

function resolveCulinaryMaxPorPlato(insumo) {
  const rawName = String(insumo?.nombre || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
  const rawDesc = String(insumo?.descripcion || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

  const isLiquidSauce =
    /\b(salsa|mostaza|mayonesa|mayo|suero|guacamole|tartara|bbq|barbecue|heinz|rosada|aderezo|chimichurri|vinagreta|miel|chipotle|ajo|showy)\b/.test(rawName) ||
    (rawName.includes('queso') && rawName.includes('fundido')) ||
    rawDesc.includes('salsa');

  if (
    !isLiquidSauce &&
    /\b(loncha|tajada|queso|cheddar|mozzarella|parmesano|provolone|sabana|suizo|tocineta|bacon|tocino|jamon)\b/.test(rawName)
  ) {
    return 4;
  }

  return 3;
}

function formatAdicion(insumo, lotes = [], todayCol = getColombiaDateISO()) {
  const breakdown = computeInsumoStockBreakdown(insumo, lotes, todayCol);
  const isExpired = Boolean(breakdown.isExpired);
  const isBlocked = Boolean(breakdown.isInactive || isExpired);
  const rawStockOperativo = !isBlocked
    ? (breakdown.controlarStock ? breakdown.stockVigente : 999)
    : 0;

  const insumoUnit = insumo.unidadMedida || 'und';
  const porcionCant = insumo.porcionMinimaCantidad !== null && insumo.porcionMinimaCantidad !== undefined
    ? parseFloat(insumo.porcionMinimaCantidad)
    : null;
  const porcionUnit = insumo.porcionMinimaUnidad || null;

  let cantPorAdicion = 1;
  if (porcionCant && porcionCant > 0) {
    cantPorAdicion = convertAdicionUnits(porcionCant, porcionUnit || insumoUnit, insumoUnit, insumo);
  }
  if (!(cantPorAdicion > 0)) cantPorAdicion = 1;

  const porcionesDisponibles = isBlocked
    ? 0
    : (!breakdown.controlarStock ? 999 : Math.max(0, Math.floor((rawStockOperativo + 1e-6) / cantPorAdicion)));

  const isAgotado = isBlocked || (breakdown.controlarStock && porcionesDisponibles <= 0);
  const motivoNoDisponible = breakdown.isInactive
    ? 'INACTIVO'
    : isExpired
      ? 'VENCIDO'
      : isAgotado
        ? 'AGOTADO'
        : null;

  return {
    idAdicion: insumo.idInsumo,
    id: insumo.idInsumo,
    idInsumo: insumo.idInsumo,
    nombre: insumo.nombre,
    descripcion: insumo.descripcion || '',
    imagen: insumo.imagen || '',
    precio: parseFloat(insumo.precioAdicion || 0),
    stock: porcionesDisponibles,
    stockInsumo: rawStockOperativo,
    stockEnPorciones: true,
    controlarStock: breakdown.controlarStock,
    stockTotal: breakdown.stockTotal,
    stockVigente: breakdown.stockVigente,
    stockVencido: breakdown.stockVencido,
    vencido: isExpired,
    agotado: isAgotado,
    motivoNoDisponible,
    unidadMedida: insumo.unidadMedida,
    porcionMinimaCantidad: porcionCant,
    porcionMinimaUnidad: porcionUnit,
    tamanioPaquete: insumo.tamanioPaquete || null,
    // Sin límite gastronómico artificial: el único límite es el stock vigente disponible
    maxPorPlato: porcionesDisponibles,
    estado: insumo.estado,
    esAdicion: 1,
    insumo: {
      idInsumo: insumo.idInsumo,
      nombre: insumo.nombre
    }
  };
}

class AdicionService {
  static async getAll() {
    const todayCol = getColombiaDateISO();
    const [insumos, allLotes] = await Promise.all([
      findAdicionInsumosSafe({ esAdicion: 1, estado: 1, eliminado: 0 }),
      LoteInsumo.findAll({
        attributes: ['idLote', 'idInsumo', 'cantidad', 'cantidadDisponible', 'fechaVencimiento', 'estado'],
        where: { estado: { [Op.ne]: 'AGOTADO' } },
        raw: true
      }).catch(() => [])
    ]);
    const lotesByInsumo = groupLotesByInsumo(allLotes);
    return insumos.map(ins => formatAdicion(ins, lotesByInsumo.get(Number(ins.idInsumo)) || [], todayCol));
  }

  static async getById(id) {
    const todayCol = getColombiaDateISO();
    const [insumo, lotes] = await Promise.all([
      findAdicionByPkSafe(id),
      LoteInsumo.findAll({
        attributes: ['idLote', 'idInsumo', 'cantidad', 'cantidadDisponible', 'fechaVencimiento', 'estado'],
        where: { idInsumo: id, estado: { [Op.ne]: 'AGOTADO' } },
        raw: true
      }).catch(() => [])
    ]);
    if (!insumo || !insumo.esAdicion) {
      const error = new Error('Adición no encontrada');
      error.statusCode = 404;
      throw error;
    }
    return formatAdicion(insumo, lotes, todayCol);
  }

  static async create(data) {
    const {
      idInsumo,
      nombre,
      descripcion,
      imagen,
      precio,
      estado,
      porcionMinimaCantidad,
      porcionMinimaUnidad
    } = data;

    const parseOptionalPositive = (val, label) => {
      if (val === undefined || val === null || val === '') return undefined;
      const n = parseFloat(val);
      if (isNaN(n) || n <= 0) {
        const error = new Error(`${label} debe ser mayor a 0`);
        error.statusCode = 400;
        throw error;
      }
      return n;
    };
    const parsedPorcionCant = parseOptionalPositive(porcionMinimaCantidad, 'La cantidad de porción mínima');

    let targetInsumo = null;
    if (idInsumo) {
      targetInsumo = await Insumo.findByPk(idInsumo);
    }

    if (targetInsumo) {
      if (nombre !== undefined && String(nombre).trim()) {
        targetInsumo.nombre = String(nombre).trim();
      }
      targetInsumo.esAdicion = 1;
      if (precio !== undefined) {
        const parsedPrecio = parseFloat(precio);
        if (isNaN(parsedPrecio) || parsedPrecio <= 0) {
          const error = new Error('El precio de la adición / topping debe ser mayor a $0');
          error.statusCode = 400;
          throw error;
        }
        targetInsumo.precioAdicion = parsedPrecio;
      }
      if (imagen !== undefined) targetInsumo.imagen = imagen;
      if (descripcion !== undefined) targetInsumo.descripcion = descripcion;
      if (parsedPorcionCant !== undefined) targetInsumo.porcionMinimaCantidad = parsedPorcionCant;
      if (porcionMinimaUnidad !== undefined && String(porcionMinimaUnidad).trim()) {
        targetInsumo.porcionMinimaUnidad = String(porcionMinimaUnidad).trim();
      }
      if (estado !== undefined) targetInsumo.estado = (estado === 'Activo' || estado === 1 || estado === '1') ? 1 : 0;
      await targetInsumo.save();
    } else {
      if (!nombre || precio === undefined) {
        const error = new Error('Nombre y precio son obligatorios para la adición');
        error.statusCode = 400;
        throw error;
      }
      const parsedPrecio = parseFloat(precio);
      if (isNaN(parsedPrecio) || parsedPrecio <= 0) {
        const error = new Error('El precio de la adición / topping debe ser mayor a $0');
        error.statusCode = 400;
        throw error;
      }
      targetInsumo = await Insumo.create({
        nombre: nombre.trim(),
        descripcion: descripcion || '',
        imagen: imagen || '',
        esAdicion: 1,
        precioAdicion: parsedPrecio,
        precioUnitario: 0,
        stock: 0,
        stockMinimo: 5,
        unidadMedida: porcionMinimaUnidad || 'und',
        porcionMinimaCantidad: parsedPorcionCant ?? null,
        porcionMinimaUnidad: porcionMinimaUnidad || null,
        estado: estado === 'Inactivo' || estado === 0 ? 0 : 1
      });
    }

    const TrazabilidadService = require('./trazabilidadService');
    await TrazabilidadService.create({
      tipo: 'Creado',
      entidadNombre: `Adición: ${targetInsumo.nombre}`,
      detalle: `Se habilitó como adición ${targetInsumo.nombre} por $${targetInsumo.precioAdicion}`,
      idInsumo: targetInsumo.idInsumo,
      motivo: 'Creación/Habilitación de adición',
      skipStockUpdate: true
    }).catch(() => {});

    invalidateNamespaces(['adiciones', 'insumos', 'insumos-preparados', 'productos']);

    const lotesCreated = await LoteInsumo.findAll({
      where: { idInsumo: targetInsumo.idInsumo, estado: { [Op.ne]: 'AGOTADO' } },
      raw: true
    }).catch(() => []);

    return formatAdicion(targetInsumo, lotesCreated);
  }

  static async update(id, data) {
    const insumo = await Insumo.findByPk(id);
    if (!insumo) {
      const error = new Error('Adición no encontrada');
      error.statusCode = 404;
      throw error;
    }

    const {
      nombre,
      descripcion,
      imagen,
      precio,
      estado,
      esAdicion,
      porcionMinimaCantidad,
      porcionMinimaUnidad
    } = data;

    if (nombre !== undefined && !String(nombre).trim()) {
      const error = new Error('El nombre del topping / adición no puede estar vacío');
      error.statusCode = 400;
      throw error;
    }

    if (precio !== undefined) {
      const parsedPrecio = parseFloat(precio);
      if (isNaN(parsedPrecio) || parsedPrecio <= 0) {
        const error = new Error('El precio del topping / adición debe ser mayor a $0');
        error.statusCode = 400;
        throw error;
      }
      insumo.precioAdicion = parsedPrecio;
    }

    if (porcionMinimaCantidad !== undefined) {
      if (porcionMinimaCantidad === null || porcionMinimaCantidad === '') {
        insumo.porcionMinimaCantidad = null;
      } else {
        const parsedPorcion = parseFloat(porcionMinimaCantidad);
        if (isNaN(parsedPorcion) || parsedPorcion <= 0) {
          const error = new Error('La cantidad de porción por adición debe ser mayor a 0');
          error.statusCode = 400;
          throw error;
        }
        insumo.porcionMinimaCantidad = parsedPorcion;
      }
    }
    if (porcionMinimaUnidad !== undefined) {
      insumo.porcionMinimaUnidad = porcionMinimaUnidad ? String(porcionMinimaUnidad).trim() : null;
    }

    if (imagen !== undefined && insumo.imagen && insumo.imagen !== imagen && insumo.imagen.startsWith('http')) {
      const { deleteImage } = require('../../infrastructure/services/cloudinaryService');
      deleteImage(insumo.imagen).catch((err) => console.warn('⚠️ Error al eliminar imagen anterior de adición:', err.message));
    }

    if (nombre !== undefined) insumo.nombre = String(nombre).trim();
    if (descripcion !== undefined) insumo.descripcion = descripcion;
    if (imagen !== undefined) insumo.imagen = imagen;
    if (estado !== undefined) insumo.estado = (estado === 'Activo' || estado === 1 || estado === '1' || estado === true) ? 1 : 0;
    if (esAdicion !== undefined) insumo.esAdicion = (esAdicion === 1 || esAdicion === true || esAdicion === '1') ? 1 : 0;
    else insumo.esAdicion = 1;

    await insumo.save();

    const TrazabilidadService = require('./trazabilidadService');
    await TrazabilidadService.create({
      tipo: 'Editado',
      entidadNombre: `Adición: ${insumo.nombre}`,
      detalle: `Se actualizó el topping/adición ${insumo.nombre} ($${insumo.precioAdicion})`,
      idInsumo: insumo.idInsumo,
      motivo: 'Actualización de adición',
      skipStockUpdate: true
    }).catch(() => {});

    invalidateNamespaces(['adiciones', 'insumos', 'insumos-preparados', 'productos']);

    const lotesUpdated = await LoteInsumo.findAll({
      where: { idInsumo: insumo.idInsumo, estado: { [Op.ne]: 'AGOTADO' } },
      raw: true
    }).catch(() => []);

    return formatAdicion(insumo, lotesUpdated);
  }

  static async softDelete(id) {
    const insumo = await Insumo.findByPk(id);
    if (!insumo) {
      const error = new Error('Adición no encontrada');
      error.statusCode = 404;
      throw error;
    }

    insumo.esAdicion = 0;
    await insumo.save();

    const TrazabilidadService = require('./trazabilidadService');
    await TrazabilidadService.create({
      tipo: 'Eliminado',
      entidadNombre: `Adición: ${insumo.nombre}`,
      detalle: `Se deshabilitó como adición el insumo: ${insumo.nombre}`,
      idInsumo: insumo.idInsumo,
      motivo: 'Deshabilitación de adición',
      skipStockUpdate: true
    }).catch(() => {});

    invalidateNamespaces(['adiciones', 'insumos', 'insumos-preparados', 'productos']);

    return { message: 'Adición deshabilitada correctamente' };
  }
}

module.exports = AdicionService;
