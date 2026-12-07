const { Sequelize, Op } = require('sequelize');
const { FichaTecnica, DetalleFichaInsumo, DetalleInsumoPreparadoInsumo, Insumo, Product, Variante, InsumoPreparado } = require('../../persistence/models');
const {
  resequenceTableIds,
  ensureInsumoVentaProductoSchemaOnce,
  ensureProductInventoryDomainSchemaOnce
} = require('../../infrastructure/utils/dbUtils');
const { normalizeUnit, resolveInventoryItemType } = require('../../infrastructure/utils/unitUtils');

async function assertKitchenIngredientsOnly(inputDetalles = [], transaction = undefined) {
  if (!Array.isArray(inputDetalles) || inputDetalles.length === 0 || typeof Insumo.findAll !== 'function') return;
  const ids = [...new Set(inputDetalles.map((d) => Number(d.idInsumo || d.id)).filter((n) => Number.isFinite(n) && n > 0))];
  if (ids.length === 0) return;
  const rows = await Insumo.findAll({
    where: { idInsumo: ids },
    attributes: ['idInsumo', 'nombre', 'esProducto'],
    raw: true,
    ...(transaction ? { transaction } : {})
  }).catch(() => []);
  const resaleRows = (rows || []).filter(
    (r) => ids.includes(Number(r.idInsumo)) && resolveInventoryItemType(r) === 'PRODUCTO_REVENTA'
  );
  if (resaleRows.length > 0) {
    const nombres = resaleRows.map((r) => `"${r.nombre || `#${r.idInsumo}`}"`).join(', ');
    const error = new Error(`Los productos de reventa (${nombres}) no pueden agregarse como ingredientes de cocina en una ficha técnica.`);
    error.statusCode = 400;
    throw error;
  }
}

const VERSION_TAG_REGEX = /\n?<!--CHAZIN_FT_VERSIONS:([\s\S]*?)-->/;

function extractEmbeddedVersionMeta(rawObservaciones) {
  if (!rawObservaciones || typeof rawObservaciones !== 'string') {
    return { cleanObservaciones: rawObservaciones || '', meta: null };
  }
  const match = rawObservaciones.match(VERSION_TAG_REGEX);
  if (!match) {
    return { cleanObservaciones: rawObservaciones, meta: null };
  }
  const cleanObservaciones = rawObservaciones.replace(VERSION_TAG_REGEX, '').trim();
  try {
    const parsed = JSON.parse(match[1]);
    return { cleanObservaciones, meta: parsed };
  } catch (_) {
    return { cleanObservaciones, meta: null };
  }
}

function parseVersionesList(rawVal) {
  if (!rawVal) return [];
  if (Array.isArray(rawVal)) return rawVal;
  if (typeof rawVal === 'string') {
    try {
      const parsed = JSON.parse(rawVal);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }
  return [];
}

class FichaTecnicaService {
  static formatFicha(f) {
    if (!f) return null;

    let tipoStr = f.tipo;
    if (!tipoStr) {
      if (f.idProducto && f.idProducto !== 'No Aplica' && f.idProducto !== '0') tipoStr = 'PRODUCTO';
      else if (f.insumoPreparado || (f.idInsumo && f.idInsumo !== 'No Aplica' && f.idInsumo !== '0')) tipoStr = 'INSUMO_PREPARADO';
      else tipoStr = 'PRODUCTO';
    }

    // Resolucion inteligente de Peso y Calorias
    let resolvedPeso = f.peso;
    if (!resolvedPeso) {
      const prodName = String(f.producto?.nombre || '').toLowerCase();
      const rendText = String(f.rendimiento || '');
      const rendMatch = rendText.match(/\((\d+(?:\.\d+)?\s*(?:g|kg|ml|oz|l))/i);
      
      if (rendMatch) {
        resolvedPeso = rendMatch[1].trim();
      } else if (prodName.includes('chili')) {
        resolvedPeso = prodName.includes('bebida') ? '720g (combo)' : '320g';
      } else if (prodName.includes('tocineta') && prodName.includes('papa')) {
        resolvedPeso = prodName.includes('bebida') ? '700g (combo)' : '300g';
      } else if (prodName.includes('agua')) {
        resolvedPeso = prodName.includes('600ml') ? '600ml' : '500ml';
      } else if (prodName.includes('gaseosa') || prodName.includes('coca') || prodName.includes('pepsi') || prodName.includes('postob') || prodName.includes('sprite') || prodName.includes('quatro')) {
        resolvedPeso = '400ml';
      } else if (prodName.includes('doble')) {
        resolvedPeso = '540g';
      } else if (prodName.includes('trufada') || prodName.includes('fest')) {
        resolvedPeso = '430g';
      } else if (prodName.includes('pollo')) {
        resolvedPeso = '380g';
      } else if (prodName.includes('salchipapa')) {
        resolvedPeso = '560g';
      } else if (prodName.includes('perro suizo')) {
        resolvedPeso = '340g';
      } else if (prodName.includes('perro')) {
        resolvedPeso = '290g';
      } else if (prodName.includes('combo')) {
        resolvedPeso = '1.6 kg';
      } else if (prodName.includes('espiral')) {
        resolvedPeso = '200g';
      } else if (prodName.includes('casco') || prodName.includes('papas chazin') || prodName.includes('corral')) {
        resolvedPeso = prodName.includes('grande') ? '240g' : '160g';
      } else if (prodName.includes('francesa')) {
        resolvedPeso = '150g';
      } else {
        const textSources = [f.rendimiento, f.especificaciones, f.producto?.nombre].filter(Boolean).join(' ');
        const pesoMatch = textSources.match(/\b(\d+(?:\.\d+)?\s*(?:ml|kg|g))\b/i);
        resolvedPeso = pesoMatch ? pesoMatch[1].trim() : '360g';
      }
    }

    let resolvedCalorias = f.calorias;
    if (!resolvedCalorias) {
      const nutText = String(f.informacionNutricional || '');
      const calMatch = nutText.match(/(?:calorías|calorias|cal)\s*[:~]?\s*([~]?\s*\d+\s*(?:kcal|cal)?)/i);
      if (calMatch) {
        let val = calMatch[1].trim();
        if (!val.toLowerCase().includes('kcal')) val += ' kcal';
        resolvedCalorias = val;
      } else {
        const prodName = String(f.producto?.nombre || '').toLowerCase();
        if (prodName.includes('agua') || prodName.includes('sin azúcar') || prodName.includes('light') || prodName.includes('zero')) {
          resolvedCalorias = '0 kcal';
        } else if (prodName.includes('gaseosa') || prodName.includes('coca') || prodName.includes('pepsi') || prodName.includes('postob')) {
          resolvedCalorias = '165 kcal';
        } else if (prodName.includes('doble')) {
          resolvedCalorias = '~980 kcal';
        } else if (prodName.includes('trufada') || prodName.includes('fest')) {
          resolvedCalorias = '~790 kcal';
        } else if (prodName.includes('combo')) {
          resolvedCalorias = '~1800 kcal';
        } else if (prodName.includes('salchipapa')) {
          resolvedCalorias = '~890 kcal';
        } else if (prodName.includes('pollo')) {
          resolvedCalorias = '~720 kcal';
        } else if (prodName.includes('perro suizo')) {
          resolvedCalorias = '~680 kcal';
        } else if (prodName.includes('perro')) {
          resolvedCalorias = '~540 kcal';
        } else if (prodName.includes('chili')) {
          resolvedCalorias = prodName.includes('bebida') ? '820 kcal' : '680 kcal';
        } else if (prodName.includes('tocineta') && prodName.includes('papa')) {
          resolvedCalorias = prodName.includes('bebida') ? '830 kcal' : '690 kcal';
        } else if (prodName.includes('papas chazin') || prodName.includes('corral') || prodName.includes('casco')) {
          resolvedCalorias = prodName.includes('grande') ? '430 kcal' : '300 kcal';
        } else if (prodName.includes('francesa')) {
          resolvedCalorias = '380 kcal';
        } else {
          resolvedCalorias = '~650 kcal';
        }
      }
    }

    const { meta: embeddedMeta } = extractEmbeddedVersionMeta(f.observaciones);
    const nativeVersiones = parseVersionesList(f.versionesAnteriores);
    const embeddedVersiones = parseVersionesList(embeddedMeta?.versionesAnteriores);
    const resolvedVersiones =
      nativeVersiones.length >= embeddedVersiones.length ? nativeVersiones : embeddedVersiones;
    const resolvedVersionActual =
      Number(embeddedMeta?.versionActual) ||
      Number(f.versionActual) ||
      resolvedVersiones.length + 1;
    const resolvedFechaInicioVigencia =
      embeddedMeta?.fechaInicioVigencia || f.fechaInicioVigencia || f.fechaCreacion;

    return {
      id: f.idFichaTecnica,
      idFichaTecnica: f.idFichaTecnica,
      idProducto: f.idProducto,
      idInsumo: f.idInsumo,
      idInsumoPreparado: f.idInsumo,
      idVariante: f.idVariante,
      varianteNombre: f.variante?.nombre || 'No aplica',
      tipo: tipoStr,
      procedimiento: f.procedimiento || f.descripcion || '',
      tiempoPreparacion: f.tiempoPreparacion || 0,
      rendimiento: f.rendimiento || '',
      peso: resolvedPeso,
      calorias: resolvedCalorias,
      especificaciones: f.especificaciones || '',
      caracteristicas: f.caracteristicas || '',
      informacionNutricional: f.informacionNutricional || '',
      condicionesAlmacenamiento: f.condicionesAlmacenamiento || '',
      vidaUtil: f.vidaUtil || '',
      observaciones: f.observaciones || '',
      versionActual: resolvedVersionActual,
      fechaInicioVigencia: resolvedFechaInicioVigencia,
      versionesAnteriores: resolvedVersiones,
      fechaCreacion: f.fechaCreacion,
      producto: f.producto || null,
      insumoInfo: f.insumoInfo || null,
      insumoPreparado: f.insumoPreparado || null,
      variante: f.variante || null,
      detalles: (f.detalles || []).map((d) => ({
        idDetalleFicha: d.idDetalleFicha,
        idInsumo: d.idInsumo,
        cantidad: Number(d.cantidad || 0),
        unidadMedida: normalizeUnit(d.unidadMedida || d.insumo?.unidadMedida, 'und'),
        precioUnitario: Number(d.insumo?.precioUnitario || 0),
        precioVenta: Number(d.insumo?.precioVenta || 0),
        esProducto: d.insumo?.esProducto ? 1 : 0,
        insumo: d.insumo ? {
          idInsumo: d.insumo.idInsumo,
          nombre: d.insumo.nombre,
          unidadMedida: normalizeUnit(d.insumo.unidadMedida, 'und'),
          tamanioPaquete: d.insumo.tamanioPaquete || null,
          precioUnitario: Number(d.insumo.precioUnitario || 0),
          precioVenta: Number(d.insumo.precioVenta || 0),
          esProducto: d.insumo.esProducto ? 1 : 0
        } : null
      }))
    };
  }

  static async getAll() {
    await Promise.all([ensureInsumoVentaProductoSchemaOnce(), ensureProductInventoryDomainSchemaOnce()]);
    const fichas = await FichaTecnica.findAll({
      where: { estado: 1 },
      include: [
        {
          model: DetalleFichaInsumo,
          as: 'detalles',
          separate: true,
          include: [{ model: Insumo, as: 'insumo', attributes: ['idInsumo', 'nombre', 'unidadMedida', 'precioUnitario', 'precioVenta', 'esProducto', 'estado'] }]
        },
        { model: Product, as: 'producto', attributes: ['idProducto', 'nombre', 'estado', 'eliminado', 'categoria', 'tipoProducto'] },
        { model: Insumo, as: 'insumoInfo', attributes: ['idInsumo', 'nombre', 'estado'] },
        { model: InsumoPreparado, as: 'insumoPreparado', attributes: ['id', 'nombre', 'estado', 'unidadMedida', 'descripcion'] },
        { model: Variante, as: 'variante', attributes: ['idVariante', 'nombre', 'precio'] }
      ],
      order: [['idFichaTecnica', 'ASC']]
    });

    const filtered = fichas.filter((f) => {
      const insumoActivo = !f.insumoInfo || f.insumoInfo.eliminado !== 1;
      const insumoPrepActivo = !f.insumoPreparado || f.insumoPreparado.eliminado !== 1;
      const productoActivo = !f.producto || (Number(f.producto.eliminado || 0) !== 1 && (f.producto.estado === null || f.producto.estado === undefined || f.producto.estado === 1));

      const prodName = String(f.producto?.nombre || '').toLowerCase();
      const catName = String(f.producto?.categoria || '').toLowerCase();
      const tipoProd = String(f.producto?.tipoProducto || '').toUpperCase().trim();
      const isCombo = tipoProd === 'COMBO' || /combo/i.test(catName) || /combo/i.test(prodName);
      const isSpecialDrink = /batido|smoothie|malteada|jugo natural|frapp|limonada|shake|artesanal|preparad|coctel|cóctel|capuchino|café|cafe/i.test(prodName);
      const isResale = tipoProd === 'REVENTA';
      const isCommonDrink = !isSpecialDrink && /gaseosa|agua\b|pepsi|coca|sprite|quatro|colombiana|postob|hit\b|cerveza/i.test(prodName);

      return insumoActivo && insumoPrepActivo && productoActivo && !isCombo && ((!isResale && !isCommonDrink) || f.tipo === 'VARIANTE');
    });

    return filtered.map((f) => this.formatFicha(f));
  }

  static async getById(id) {
    await Promise.all([ensureInsumoVentaProductoSchemaOnce(), ensureProductInventoryDomainSchemaOnce()]);
    const f = await FichaTecnica.findOne({
      where: { idFichaTecnica: id, estado: 1 },
      include: [
        {
          model: DetalleFichaInsumo,
          as: 'detalles',
          include: [{ model: Insumo, as: 'insumo', attributes: ['idInsumo', 'nombre', 'unidadMedida', 'precioUnitario', 'precioVenta', 'esProducto', 'tamanioPaquete'] }]
        },
        { model: Product, as: 'producto' },
        { model: Insumo, as: 'insumoInfo' },
        { model: InsumoPreparado, as: 'insumoPreparado' },
        { model: Variante, as: 'variante' }
      ]
    });

    if (!f) return null;
    return this.formatFicha(f);
  }

  static async getByProductoId(idProducto) {
    await Promise.all([ensureInsumoVentaProductoSchemaOnce(), ensureProductInventoryDomainSchemaOnce()]);
    const { Product } = require('../../persistence/models');
    const prod = await Product.findByPk(idProducto);
    if (prod) {
      if (Number(prod.eliminado || 0) === 1) return null;
      const prodName = String(prod.nombre || '').toLowerCase();
      const catName = String(prod.categoria || '').toLowerCase();
      const tipoProd = String(prod.tipoProducto || '').toUpperCase().trim();
      const isCombo = tipoProd === 'COMBO' || /combo/i.test(catName) || /combo/i.test(prodName);
      const isSpecialDrink = /batido|smoothie|malteada|jugo natural|frapp|limonada|shake|artesanal|preparad|coctel|cóctel|capuchino|café|cafe/i.test(prodName);
      const isResale = tipoProd === 'REVENTA';
      const isCommonDrink = !isSpecialDrink && /gaseosa|agua\b|pepsi|coca|sprite|quatro|colombiana|postob|hit\b|cerveza/i.test(prodName);
      if (isCombo || isResale || isCommonDrink) return null;
    }

    const f = await FichaTecnica.findOne({
      where: {
        idProducto,
        estado: 1,
        [Op.or]: [{ tipo: 'PRODUCTO' }, { tipo: null }]
      },
      include: [
        {
          model: DetalleFichaInsumo,
          as: 'detalles',
          include: [{ model: Insumo, as: 'insumo', attributes: ['idInsumo', 'nombre', 'unidadMedida', 'precioUnitario', 'precioVenta', 'esProducto', 'tamanioPaquete'] }]
        },
        { model: Variante, as: 'variante' },
        { model: Product, as: 'producto', attributes: ['idProducto', 'nombre', 'estado', 'eliminado'] }
      ],
      order: [['idFichaTecnica', 'ASC']]
    });

    if (f && f.producto && (Number(f.producto.eliminado || 0) === 1 || (f.producto.estado !== null && f.producto.estado !== undefined && f.producto.estado !== 1))) {
      return null;
    }

    return f ? this.formatFicha(f) : null;
  }

  static async getByVarianteId(idVariante) {
    if (!idVariante) return null;
    const f = await FichaTecnica.findOne({
      where: { idVariante, tipo: 'VARIANTE', estado: 1 },
      include: [
        {
          model: DetalleFichaInsumo,
          as: 'detalles',
          include: [{ model: Insumo, as: 'insumo', attributes: ['idInsumo', 'nombre', 'unidadMedida', 'precioUnitario', 'precioVenta', 'esProducto', 'tamanioPaquete'] }]
        },
        { model: Variante, as: 'variante' },
        { model: Product, as: 'producto', attributes: ['idProducto', 'nombre', 'estado'] }
      ]
    });

    return f ? this.formatFicha(f) : null;
  }

  static async getByInsumoPreparadoId(idPreparado) {
    const f = await FichaTecnica.findOne({
      where: { idInsumo: String(idPreparado), estado: 1 },
      include: [
        {
          model: DetalleFichaInsumo,
          as: 'detalles',
          include: [{ model: Insumo, as: 'insumo', attributes: ['idInsumo', 'nombre', 'unidadMedida', 'precioUnitario', 'precioVenta', 'esProducto', 'tamanioPaquete'] }]
        },
        { model: Variante, as: 'variante' },
        { model: InsumoPreparado, as: 'insumoPreparado', attributes: ['id', 'nombre', 'estado', 'eliminado', 'unidadMedida', 'descripcion'] },
        { model: Insumo, as: 'insumoInfo', attributes: ['idInsumo', 'nombre', 'estado', 'eliminado'] }
      ]
    });

    if (f && f.insumoPreparado && f.insumoPreparado.eliminado === 1) {
      return null;
    }

    return f ? this.formatFicha(f) : null;
  }

  static async getByInsumoId(idInsumo) {
    // Check both InsumoPreparado and Insumo for full compatibility
    return this.getByInsumoPreparadoId(idInsumo);
  }

  static async resolveVarianteId(idProducto, idInsumo, inputVarianteId) {
    if (inputVarianteId !== undefined && inputVarianteId !== null) {
      return parseInt(inputVarianteId, 10);
    }

    if (idProducto) {
      const v = await Variante.findOne({ where: { idProducto } });
      if (v) return v.idVariante;
      return 1;
    }

    if (idInsumo) return 0;
    return null;
  }

  static resolveVersionFieldsOnWrite(existingFicha, data, existingDetalles = []) {
    const nowIso = new Date().toISOString();
    const { cleanObservaciones: incomingCleanObs, meta: incomingMeta } = extractEmbeddedVersionMeta(data.observaciones);
    const incomingVersiones = parseVersionesList(data.versionesAnteriores || incomingMeta?.versionesAnteriores);

    if (!existingFicha) {
      return {
        versionActual: Number(data.versionActual || incomingMeta?.versionActual || 1),
        fechaInicioVigencia: data.fechaInicioVigencia || incomingMeta?.fechaInicioVigencia || nowIso,
        versionesAnteriores: JSON.stringify(incomingVersiones)
      };
    }

    const { cleanObservaciones: prevCleanObs, meta: prevMeta } = extractEmbeddedVersionMeta(existingFicha.observaciones);
    const prevVersiones = parseVersionesList(existingFicha.versionesAnteriores || prevMeta?.versionesAnteriores);
    const prevVersionNum =
      Number(prevMeta?.versionActual) ||
      Number(existingFicha.versionActual) ||
      prevVersiones.length + 1;
    const prevFechaInicio =
      prevMeta?.fechaInicioVigencia ||
      existingFicha.fechaInicioVigencia ||
      existingFicha.fechaCreacion ||
      nowIso;

    // Si el frontend ya calculó y envió el historial de versiones actualizado (nueva versión o restauración de versión anterior), respetarlo
    if (incomingVersiones.length > 0 || Number(data.versionActual || incomingMeta?.versionActual || 0) > 0) {
      return {
        versionActual:
          Number(data.versionActual || incomingMeta?.versionActual || 0) ||
          incomingVersiones.length + 1,
        fechaInicioVigencia: data.fechaInicioVigencia || incomingMeta?.fechaInicioVigencia || nowIso,
        versionesAnteriores: JSON.stringify(incomingVersiones)
      };
    }

    // Si se actualizó directamente contra el API sin que el cliente enviara versionesAnteriores, crear snapshot automático
    const archivedSnapshot = {
      version: prevVersionNum,
      fechaInicio: prevFechaInicio,
      fechaFin: nowIso,
      procedimiento: existingFicha.procedimiento || existingFicha.descripcion || '',
      tiempoPreparacion: Number(existingFicha.tiempoPreparacion || 0),
      rendimiento: existingFicha.rendimiento || '',
      especificaciones: existingFicha.especificaciones || '',
      caracteristicas: existingFicha.caracteristicas || '',
      informacionNutricional: existingFicha.informacionNutricional || '',
      condicionesAlmacenamiento: existingFicha.condicionesAlmacenamiento || '',
      vidaUtil: existingFicha.vidaUtil || '',
      observaciones: prevCleanObs || '',
      detalles: (existingDetalles || []).map((d) => ({
        idInsumo: d.idInsumo,
        nombreInsumo: d.insumo?.nombre || `Insumo #${d.idInsumo}`,
        cantidad: Number(d.cantidad || 0),
        unidadMedida: d.unidadMedida || d.insumo?.unidadMedida || 'und',
        precioUnitario: Number(d.insumo?.precioUnitario || 0)
      }))
    };

    const nextHistory = [archivedSnapshot, ...prevVersiones];
    return {
      versionActual: prevVersionNum + 1,
      fechaInicioVigencia: nowIso,
      versionesAnteriores: JSON.stringify(nextHistory)
    };
  }

  static async saveForProducto(idProducto, data) {
    if (!idProducto || !data) return null;

    // Los combos y las bebidas comerciales (aguas, gaseosas, refrescos) no llevan ficha técnica culinaria
    const { Product } = require('../../persistence/models');
    const prod = await Product.findByPk(idProducto);
    if (prod) {
      let isCombo = false;
      if (prod.configuracionCombo) {
        try {
          const cfg = typeof prod.configuracionCombo === 'object' ? prod.configuracionCombo : JSON.parse(prod.configuracionCombo);
          if (cfg && cfg.esCombo) isCombo = true;
        } catch (_) {}
      }
      if (!isCombo && prod.categoria && String(prod.categoria).toLowerCase().includes('combo')) {
        isCombo = true;
      }

      const prodName = String(prod.nombre || '').toLowerCase();
      const tipoProd = String(prod.tipoProducto || '').toUpperCase().trim();
      const isSpecialDrink = /batido|smoothie|malteada|jugo natural|frapp|limonada|shake|artesanal|preparad|coctel|cóctel|capuchino|café|cafe/i.test(prodName) ||
        /batido|smoothie|malteada/i.test(String(prod.descripcion || ''));
      const isResale = tipoProd === 'REVENTA';
      const isCommonDrink = !isSpecialDrink && /gaseosa|agua\b|pepsi|coca|sprite|quatro|colombiana|postob|hit\b|cerveza/i.test(prodName);

      if (isCombo || isResale || isCommonDrink) {
        return null;
      }
    }

    const inputDetalles = data.detalles || data.insumos || [];
    await assertKitchenIngredientsOnly(inputDetalles);

    let f = await FichaTecnica.findOne({
      where: {
        idProducto: String(idProducto),
        [Op.or]: [{ tipo: 'PRODUCTO' }, { tipo: null }]
      },
      include: [
        {
          model: DetalleFichaInsumo,
          as: 'detalles',
          include: [{ model: Insumo, as: 'insumo', attributes: ['idInsumo', 'nombre', 'unidadMedida', 'precioUnitario', 'precioVenta', 'esProducto', 'tamanioPaquete'] }]
        }
      ],
      order: [['idFichaTecnica', 'ASC']]
    });
    const resolvedVarianteId = await this.resolveVarianteId(idProducto, null, data.idVariante);
    const versionFields = this.resolveVersionFieldsOnWrite(f, data, f?.detalles || []);

    if (!f) {
      f = await FichaTecnica.create({
        idProducto: idProducto,
        idInsumo: null,
        idVariante: resolvedVarianteId,
        tipo: 'PRODUCTO',
        descripcion: data.descripcion || data.caracteristicas || '',
        procedimiento: data.procedimiento || '',
        tiempoPreparacion: Number(data.tiempoPreparacion) || 0,
        rendimiento: data.rendimiento || '',
        especificaciones: data.especificaciones || '',
        caracteristicas: data.caracteristicas || '',
        informacionNutricional: data.informacionNutricional || '',
        condicionesAlmacenamiento: data.condicionesAlmacenamiento || '',
        vidaUtil: data.vidaUtil || '',
        observaciones: data.observaciones || '',
        versionActual: versionFields.versionActual,
        fechaInicioVigencia: versionFields.fechaInicioVigencia,
        versionesAnteriores: versionFields.versionesAnteriores,
        fechaCreacion: new Date()
      });
    } else {
      const updatePayload = {
        idProducto: idProducto,
        idInsumo: null,
        idVariante: resolvedVarianteId !== null ? resolvedVarianteId : f.idVariante,
        descripcion: data.descripcion !== undefined ? data.descripcion : (data.caracteristicas !== undefined ? data.caracteristicas : f.descripcion),
        procedimiento: data.procedimiento !== undefined ? data.procedimiento : f.procedimiento,
        tiempoPreparacion: data.tiempoPreparacion !== undefined ? Number(data.tiempoPreparacion) : f.tiempoPreparacion,
        rendimiento: data.rendimiento !== undefined ? data.rendimiento : f.rendimiento,
        especificaciones: data.especificaciones !== undefined ? data.especificaciones : f.especificaciones,
        caracteristicas: data.caracteristicas !== undefined ? data.caracteristicas : f.caracteristicas,
        informacionNutricional: data.informacionNutricional !== undefined ? data.informacionNutricional : f.informacionNutricional,
        condicionesAlmacenamiento: data.condicionesAlmacenamiento !== undefined ? data.condicionesAlmacenamiento : f.condicionesAlmacenamiento,
        vidaUtil: data.vidaUtil !== undefined ? data.vidaUtil : f.vidaUtil,
        observaciones: data.observaciones !== undefined ? data.observaciones : f.observaciones,
        versionActual: versionFields.versionActual,
        fechaInicioVigencia: versionFields.fechaInicioVigencia,
        versionesAnteriores: versionFields.versionesAnteriores,
        estado: data.estado !== undefined ? data.estado : 1
      };
      if (f.estado === 0) {
        updatePayload.fechaCreacion = new Date();
      }
      await f.update(updatePayload);
    }

    await DetalleFichaInsumo.destroy({ where: { idFichaTecnica: f.idFichaTecnica } });

    if (inputDetalles.length > 0) {
      const payload = inputDetalles.map((d) => ({
        idFichaTecnica: f.idFichaTecnica,
        idInsumo: d.idInsumo || d.id,
        cantidad: Number(d.cantidad || 1),
        unidadMedida: normalizeUnit(d.unidadMedida, 'und')
      }));
      await DetalleFichaInsumo.bulkCreate(payload);
    }

    await resequenceTableIds('fichatecnica', 'idFichaTecnica', [
      { table: 'detallefichainsumo', column: 'idFichaTecnica' }
    ]);

    return this.getById(f.idFichaTecnica);
  }

  static async saveForVariante(idProducto, idVariante, data) {
    if (!idVariante || !data) return null;

    const inputDetalles = Array.isArray(data.detalles) ? data.detalles : (Array.isArray(data.insumos) ? data.insumos : []);
    await assertKitchenIngredientsOnly(inputDetalles);

    let f = await FichaTecnica.findOne({
      where: {
        idVariante: Number(idVariante),
        tipo: 'VARIANTE'
      },
      include: [
        {
          model: DetalleFichaInsumo,
          as: 'detalles',
          include: [{ model: Insumo, as: 'insumo', attributes: ['idInsumo', 'nombre', 'unidadMedida', 'precioUnitario', 'precioVenta', 'esProducto', 'tamanioPaquete'] }]
        }
      ]
    });

    const versionFields = this.resolveVersionFieldsOnWrite(f, data, f?.detalles || []);
    const varTitle = data.varianteNombre ? `Variante: ${data.varianteNombre}` : '';
    const resolvedDesc = data.descripcion !== undefined && data.descripcion !== null && String(data.descripcion).trim() !== ''
      ? String(data.descripcion).trim()
      : (varTitle || f?.descripcion || '');

    if (!f) {
      f = await FichaTecnica.create({
        idProducto: idProducto ? Number(idProducto) : null,
        idInsumo: null,
        idVariante: Number(idVariante),
        tipo: 'VARIANTE',
        descripcion: resolvedDesc,
        procedimiento: data.procedimiento || '',
        tiempoPreparacion: Number(data.tiempoPreparacion) || 0,
        rendimiento: data.rendimiento || '',
        especificaciones: data.especificaciones || '',
        caracteristicas: data.caracteristicas || varTitle || '',
        informacionNutricional: data.informacionNutricional || '',
        condicionesAlmacenamiento: data.condicionesAlmacenamiento || '',
        vidaUtil: data.vidaUtil || '',
        observaciones: data.observaciones || '',
        versionActual: versionFields.versionActual,
        fechaInicioVigencia: versionFields.fechaInicioVigencia,
        versionesAnteriores: versionFields.versionesAnteriores,
        fechaCreacion: new Date(),
        estado: 1
      });
    } else {
      await f.update({
        idProducto: idProducto ? Number(idProducto) : f.idProducto,
        idVariante: Number(idVariante),
        tipo: 'VARIANTE',
        descripcion: resolvedDesc,
        procedimiento: data.procedimiento !== undefined ? data.procedimiento : f.procedimiento,
        tiempoPreparacion: data.tiempoPreparacion !== undefined ? Number(data.tiempoPreparacion) : f.tiempoPreparacion,
        rendimiento: data.rendimiento !== undefined ? data.rendimiento : f.rendimiento,
        especificaciones: data.especificaciones !== undefined ? data.especificaciones : f.especificaciones,
        caracteristicas: data.caracteristicas !== undefined ? data.caracteristicas : (f.caracteristicas || varTitle),
        informacionNutricional: data.informacionNutricional !== undefined ? data.informacionNutricional : f.informacionNutricional,
        condicionesAlmacenamiento: data.condicionesAlmacenamiento !== undefined ? data.condicionesAlmacenamiento : f.condicionesAlmacenamiento,
        vidaUtil: data.vidaUtil !== undefined ? data.vidaUtil : f.vidaUtil,
        observaciones: data.observaciones !== undefined ? data.observaciones : f.observaciones,
        versionActual: versionFields.versionActual,
        fechaInicioVigencia: versionFields.fechaInicioVigencia,
        versionesAnteriores: versionFields.versionesAnteriores,
        estado: 1
      });
    }

    await DetalleFichaInsumo.destroy({ where: { idFichaTecnica: f.idFichaTecnica } });

    const validDetalles = inputDetalles.filter((d) => d && (d.idInsumo || d.id) && Number(d.cantidad) > 0);
    if (validDetalles.length > 0) {
      const payload = validDetalles.map((d) => ({
        idFichaTecnica: f.idFichaTecnica,
        idInsumo: Number(d.idInsumo || d.id),
        cantidad: Number(d.cantidad),
        unidadMedida: normalizeUnit(d.unidadMedida, 'und')
      }));
      await DetalleFichaInsumo.bulkCreate(payload);
    }

    return this.getByVarianteId(idVariante);
  }

  static async deleteByVarianteId(idVariante) {
    if (!idVariante) return;
    const rows = await FichaTecnica.findAll({
      where: { idVariante: Number(idVariante), tipo: 'VARIANTE' }
    });
    for (const r of rows) {
      await DetalleFichaInsumo.destroy({ where: { idFichaTecnica: r.idFichaTecnica } });
      await r.destroy();
    }
  }

  static async saveForInsumoPreparado(idPreparado, data, options = {}) {
    const inputDetalles = data.detalles || data.insumos || data.ingredientes || [];
    await assertKitchenIngredientsOnly(inputDetalles, options.transaction);

    let f = await FichaTecnica.findOne({
      where: { idInsumo: String(idPreparado) },
      include: [
        {
          model: DetalleFichaInsumo,
          as: 'detalles',
          include: [{ model: Insumo, as: 'insumo', attributes: ['idInsumo', 'nombre', 'unidadMedida', 'precioUnitario', 'precioVenta', 'esProducto', 'tamanioPaquete'] }]
        }
      ],
      transaction: options.transaction
    });
    const resolvedVarianteId = await this.resolveVarianteId(null, idPreparado, data.idVariante);
    const versionFields = this.resolveVersionFieldsOnWrite(f, data, f?.detalles || []);

    if (!f) {
      f = await FichaTecnica.create({
        idProducto: null,
        idInsumo: idPreparado,
        idVariante: resolvedVarianteId !== null && resolvedVarianteId !== undefined ? resolvedVarianteId : null,
        tipo: 'INSUMO_PREPARADO',
        descripcion: data.descripcion || data.caracteristicas || '',
        procedimiento: data.procedimiento || '',
        tiempoPreparacion: Number(data.tiempoPreparacion) || 0,
        rendimiento: data.rendimiento || '',
        especificaciones: data.especificaciones || '',
        caracteristicas: data.caracteristicas || '',
        informacionNutricional: data.informacionNutricional || '',
        condicionesAlmacenamiento: data.condicionesAlmacenamiento || '',
        vidaUtil: data.vidaUtil || '',
        observaciones: data.observaciones || '',
        versionActual: versionFields.versionActual,
        fechaInicioVigencia: versionFields.fechaInicioVigencia,
        versionesAnteriores: versionFields.versionesAnteriores,
        fechaCreacion: new Date()
      }, { transaction: options.transaction });
    } else {
      const updatePayload = {
        idProducto: null,
        idInsumo: idPreparado,
        idVariante: resolvedVarianteId !== null && resolvedVarianteId !== undefined ? resolvedVarianteId : f.idVariante,
        tipo: 'INSUMO_PREPARADO',
        descripcion: data.descripcion !== undefined ? data.descripcion : (data.caracteristicas !== undefined ? data.caracteristicas : f.descripcion),
        procedimiento: data.procedimiento !== undefined ? data.procedimiento : f.procedimiento,
        tiempoPreparacion: data.tiempoPreparacion !== undefined ? Number(data.tiempoPreparacion) : f.tiempoPreparacion,
        rendimiento: data.rendimiento !== undefined ? data.rendimiento : f.rendimiento,
        especificaciones: data.especificaciones !== undefined ? data.especificaciones : f.especificaciones,
        caracteristicas: data.caracteristicas !== undefined ? data.caracteristicas : f.caracteristicas,
        informacionNutricional: data.informacionNutricional !== undefined ? data.informacionNutricional : f.informacionNutricional,
        condicionesAlmacenamiento: data.condicionesAlmacenamiento !== undefined ? data.condicionesAlmacenamiento : f.condicionesAlmacenamiento,
        vidaUtil: data.vidaUtil !== undefined ? data.vidaUtil : f.vidaUtil,
        observaciones: data.observaciones !== undefined ? data.observaciones : f.observaciones,
        versionActual: versionFields.versionActual,
        fechaInicioVigencia: versionFields.fechaInicioVigencia,
        versionesAnteriores: versionFields.versionesAnteriores,
        estado: data.estado !== undefined ? data.estado : 1
      };
      if (f.estado === 0) {
        updatePayload.fechaCreacion = new Date();
      }
      await f.update(updatePayload, { transaction: options.transaction });
    }

    await DetalleFichaInsumo.destroy({
      where: { idFichaTecnica: f.idFichaTecnica },
      transaction: options.transaction
    });

    if (inputDetalles.length > 0) {
      const payload = inputDetalles.map((d) => ({
        idFichaTecnica: f.idFichaTecnica,
        idInsumo: d.idInsumo || d.id,
        cantidad: Number(d.cantidad || 1),
        unidadMedida: normalizeUnit(d.unidadMedida, 'und')
      }));
      await DetalleFichaInsumo.bulkCreate(payload, { transaction: options.transaction });
    }

    try {
      const prep = await InsumoPreparado.findByPk(idPreparado, { transaction: options.transaction });
      if (prep) {
        const prepUpdates = {};
        if (data.descripcion) prepUpdates.descripcion = data.descripcion;
        if (data.rendimiento) {
          const numRend = parseFloat(data.rendimiento);
          if (!isNaN(numRend) && numRend > 0) prepUpdates.rendimiento = numRend;
        } else if (data.cantidad !== undefined && data.cantidad !== null) {
          const numCant = parseFloat(data.cantidad);
          if (!isNaN(numCant) && numCant > 0) prepUpdates.rendimiento = numCant;
        }

        // Mantener sincronizada la tabla detalleinsumopreparadoinsumo cuando la ficha se guarda directamente
        if (!options.skipSyncPreparadoDetalles && Array.isArray(inputDetalles) && inputDetalles.length > 0) {
          const { convertPrepUnits } = require('./insumoPreparadoService');
          const insumoIds = inputDetalles
            .map((d) => Number(d.idInsumo || d.id))
            .filter((n) => Number.isFinite(n) && n > 0);
          const dbInsumos = insumoIds.length > 0 && typeof Insumo.findAll === 'function'
            ? await Insumo.findAll({
                where: { idInsumo: insumoIds },
                attributes: ['idInsumo', 'precioUnitario', 'unidadMedida', 'tamanioPaquete'],
                raw: true,
                transaction: options.transaction
              }).catch(() => [])
            : [];
          const dbInsumoMap = new Map(
            dbInsumos.map((row) => [Number(row.idInsumo), row])
          );

          await DetalleInsumoPreparadoInsumo.destroy({
            where: { idPreparado: prep.id },
            transaction: options.transaction
          });

          let calcCostoTotal = 0;
          const prepDetallesPayload = [];
          for (const d of inputDetalles) {
            const insId = Number(d.idInsumo || d.id);
            if (!Number.isFinite(insId) || insId <= 0) continue;
            const dbIns = dbInsumoMap.get(insId) || null;
            const cant = parseFloat(d.cantidad || 1);
            const rawPrice = parseFloat(d.precioUnitario ?? d.costoUnitario ?? d.insumo?.precioUnitario ?? 0);
            const resolvedPrice = rawPrice > 0 ? rawPrice : parseFloat(dbIns?.precioUnitario || 0);
            const cantConvertida = dbIns?.unidadMedida && cant > 0 && typeof convertPrepUnits === 'function'
              ? convertPrepUnits(cant, d.unidadMedida || dbIns.unidadMedida, dbIns.unidadMedida, dbIns)
              : cant;
            calcCostoTotal += cantConvertida * resolvedPrice;
            prepDetallesPayload.push({
              idPreparado: prep.id,
              idInsumo: insId,
              cantidad: cant,
              unidadMedida: d.unidadMedida || 'und',
              precioUnitario: resolvedPrice
            });
          }

          if (prepDetallesPayload.length > 0) {
            await DetalleInsumoPreparadoInsumo.bulkCreate(prepDetallesPayload, {
              transaction: options.transaction
            });
          }
          const explicitPrecioEnt = data.datosEntidad?.precioUnitario ?? data.costoEstimado;
          if (explicitPrecioEnt !== undefined && explicitPrecioEnt !== null && explicitPrecioEnt !== '' && Number(explicitPrecioEnt) >= 0) {
            prepUpdates.costoTotal = Number(explicitPrecioEnt);
          } else if (calcCostoTotal > 0) {
            prepUpdates.costoTotal = calcCostoTotal;
          }
        }

        if (Object.keys(prepUpdates).length > 0) {
          await prep.update(prepUpdates, { transaction: options.transaction });
        }
      }
    } catch (e) {
      console.warn('Could not sync InsumoPreparado fields:', e.message);
    }

    return options.skipReload ? f : this.getById(f.idFichaTecnica);
  }

  static async saveForInsumo(idInsumo, data, options = {}) {
    return this.saveForInsumoPreparado(idInsumo, data, options);
  }

  static async create(data) {
    if (data.idProducto) {
      return this.saveForProducto(data.idProducto, data);
    }

    if (data.idInsumoPreparado || data.idPreparado || data.idInsumo) {
      return this.saveForInsumoPreparado(data.idInsumoPreparado || data.idPreparado || data.idInsumo, data);
    }

    const resolvedVarianteId = await this.resolveVarianteId(null, null, data.idVariante);

    const ficha = await FichaTecnica.create({
      idProducto: data.idProducto || null,
      idInsumo: data.idInsumo || null,
      idVariante: resolvedVarianteId,
      tipo: data.tipo || 'PRODUCTO',
      descripcion: data.descripcion || data.caracteristicas || null,
      procedimiento: data.procedimiento || null,
      tiempoPreparacion: Number(data.tiempoPreparacion) || 0,
      rendimiento: data.rendimiento || null,
      especificaciones: data.especificaciones || null,
      caracteristicas: data.caracteristicas || null,
      informacionNutricional: data.informacionNutricional || null,
      condicionesAlmacenamiento: data.condicionesAlmacenamiento || null,
      vidaUtil: data.vidaUtil || null,
      observaciones: data.observaciones || null,
      fechaCreacion: new Date(),
      estado: 1
    });

    const inputDetalles = data.detalles || data.insumos || [];
    if (inputDetalles.length > 0) {
      const detalles = inputDetalles.map((d) => ({
        idFichaTecnica: ficha.idFichaTecnica,
        idInsumo: d.idInsumo || d.id,
        cantidad: Number(d.cantidad || 1),
        unidadMedida: d.unidadMedida || 'und'
      }));
      await DetalleFichaInsumo.bulkCreate(detalles);
    }

    await resequenceTableIds('fichatecnica', 'idFichaTecnica', [
      { table: 'detallefichainsumo', column: 'idFichaTecnica' }
    ]);

    return this.getById(ficha.idFichaTecnica);
  }

  static async update(id, data) {
    const f = await FichaTecnica.findOne({
      where: { idFichaTecnica: id },
      include: [
        {
          model: DetalleFichaInsumo,
          as: 'detalles',
          include: [{ model: Insumo, as: 'insumo', attributes: ['idInsumo', 'nombre', 'unidadMedida', 'precioUnitario', 'precioVenta', 'esProducto', 'tamanioPaquete'] }]
        }
      ]
    });
    if (!f) {
      const error = new Error('Ficha técnica no encontrada');
      error.statusCode = 404;
      throw error;
    }

    const versionFields = this.resolveVersionFieldsOnWrite(f, data, f.detalles || []);

    if (f.idInsumo) {
      f.idVariante = 0;
    } else if (data.idVariante !== undefined) {
      f.idVariante = data.idVariante;
    }

    if (data.idProducto !== undefined) f.idProducto = data.idProducto;
    if (data.idInsumo !== undefined) f.idInsumo = data.idInsumo;
    if (data.tipo !== undefined) f.tipo = data.tipo;
    if (data.descripcion !== undefined) f.descripcion = data.descripcion;
    if (data.procedimiento !== undefined) f.procedimiento = data.procedimiento;
    if (data.tiempoPreparacion !== undefined) f.tiempoPreparacion = Number(data.tiempoPreparacion);
    if (data.rendimiento !== undefined) f.rendimiento = data.rendimiento;
    if (data.especificaciones !== undefined) f.especificaciones = data.especificaciones;
    if (data.caracteristicas !== undefined) f.caracteristicas = data.caracteristicas;
    if (data.informacionNutricional !== undefined) f.informacionNutricional = data.informacionNutricional;
    if (data.condicionesAlmacenamiento !== undefined) f.condicionesAlmacenamiento = data.condicionesAlmacenamiento;
    if (data.vidaUtil !== undefined) f.vidaUtil = data.vidaUtil;
    if (data.observaciones !== undefined) f.observaciones = data.observaciones;
    f.versionActual = versionFields.versionActual;
    f.fechaInicioVigencia = versionFields.fechaInicioVigencia;
    f.versionesAnteriores = versionFields.versionesAnteriores;
    if (data.estado !== undefined) f.estado = data.estado;

    await f.save();

    const inputDetalles = data.detalles || data.insumos;
    if (Array.isArray(inputDetalles)) {
      await DetalleFichaInsumo.destroy({ where: { idFichaTecnica: id } });
      if (inputDetalles.length > 0) {
        const detalles = inputDetalles.map((d) => ({
          idFichaTecnica: id,
          idInsumo: d.idInsumo || d.id,
          cantidad: Number(d.cantidad || 1),
          unidadMedida: d.unidadMedida || 'und'
        }));
        await DetalleFichaInsumo.bulkCreate(detalles);
      }
    }

    return this.getById(id);
  }

  static async delete(id) {
    const f = await FichaTecnica.findByPk(id);
    if (!f) {
      const error = new Error('Ficha técnica no encontrada');
      error.statusCode = 404;
      throw error;
    }

    await DetalleFichaInsumo.destroy({ where: { idFichaTecnica: id } });
    await f.destroy();

    await resequenceTableIds('fichatecnica', 'idFichaTecnica', [
      { table: 'detallefichainsumo', column: 'idFichaTecnica' }
    ]);

    return { message: 'Ficha técnica eliminada exitosamente' };
  }

  static async deleteByInsumoId(idInsumo, options = {}) {
    const fichas = await FichaTecnica.findAll({
      where: { idInsumo },
      transaction: options.transaction
    });

    for (const ficha of fichas) {
      await DetalleFichaInsumo.destroy({
        where: { idFichaTecnica: ficha.idFichaTecnica },
        transaction: options.transaction
      });
      await ficha.destroy({ transaction: options.transaction });
    }
  }

  static async softDeleteByInsumoId(idInsumo, options = {}) {
    await FichaTecnica.update(
      { estado: 0 },
      { where: { idInsumo }, transaction: options.transaction }
    );
  }

  static async restoreByInsumoId(idInsumo, options = {}) {
    await FichaTecnica.update(
      { estado: 1 },
      { where: { idInsumo }, transaction: options.transaction }
    );
  }
}

module.exports = FichaTecnicaService;
