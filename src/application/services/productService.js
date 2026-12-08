const { Op } = require('sequelize');
const { Product, CategoriaProducto, CategoriaInsumo, Proveedor, Evento, Variante, VarianteInsumo, ComboProducto, FichaTecnica, DetalleFichaInsumo, Insumo, LoteInsumo, DetalleVentaProducto, DetalleCompraInsumo, Compra, Resena } = require('../../persistence/models');
const FichaTecnicaService = require('./fichaTecnicaService');
const EventoService = require('./eventoService');
const {
  ensureVarianteEventoSchemaOnce,
  ensureInsumoVentaProductoSchemaOnce,
  ensureProductInventoryDomainSchemaOnce
} = require('../../infrastructure/utils/dbUtils');
const { getColombiaDateISO } = require('../../infrastructure/utils/colombiaDateUtils');
const { NO_STOCK_TAG, computeInsumoStockBreakdown, groupLotesByInsumo } = require('../../infrastructure/utils/stockFefoUtils');
const { normalizeUnit, convertUnits } = require('../../infrastructure/utils/unitUtils');
const { invalidateNamespaces } = require('../../infrastructure/utils/apiCache');
const {
  sanitizeChazinBrandName,
  sanitizeComboConfigNames,
  isDrinkInsumoOrProduct,
  resolveDrinkInsumoWithSize
} = require('../../infrastructure/utils/brandAndDrinkUtils');

const BROKEN_IMAGE_REPLACEMENTS = {
  'photo-1619740455993-9e612b1af08a': 'https://res.cloudinary.com/dckwtknmq/image/upload/v1788993441/c9pne5jrmjv5po93xhhl.jpg'
};

function sanitizeProductImageUrl(url) {
  if (!url || typeof url !== 'string') return '';
  for (const [brokenFragment, safeUrl] of Object.entries(BROKEN_IMAGE_REPLACEMENTS)) {
    if (url.includes(brokenFragment)) return safeUrl;
  }
  return url;
}

function resolveVarianteEstadoValue(v, fallback = 1) {
  if (!v || (v.estado === undefined && v.activo === undefined)) return fallback;
  if (v.activo === false) return 0;
  if (v.estado === 0 || v.estado === '0' || String(v.estado || '').toLowerCase() === 'inactivo' || v.estado === false) {
    return 0;
  }
  return 1;
}

/**
 * Normaliza unidades de medida entre receta e inventario para calcular porciones disponibles.
 */
function convertToInsumoUnit(recetaCantidad, recetaUnidad, insumoUnidad, insumoObj = null) {
  return convertUnits(recetaCantidad, recetaUnidad, insumoUnidad, insumoObj);
}

function encodeInsumoStockFlag(rawDescripcion, controlarStock) {
  const clean = String(rawDescripcion || '').replace(/\[SIN_CONTROL_STOCK\]\s*/g, '').trim();
  if (controlarStock === false || controlarStock === 0 || controlarStock === 'false') {
    return clean ? `${NO_STOCK_TAG} ${clean}` : NO_STOCK_TAG;
  }
  return clean;
}

function isDummyOrBaseVariant(vName, pName) {
  if (!vName) return true;
  const vn = String(vName).trim().toLowerCase();
  const pn = String(pName || '').trim().toLowerCase();
  if (vn === pn) return true;
  if (vn === `${pn} - base` || vn === `${pn} - completo` || vn === `${pn} base` || vn === `${pn} completo`) return true;
  if (['base', 'estándar', 'estandar', 'completo', 'combo', 'única', 'unica'].includes(vn)) return true;
  if (vn.startsWith('porción individual') || vn.startsWith('porcion individual')) return true;
  if (vn === 'edición especial' || vn === 'edicion especial') return true;
  if (vn === 'edición especial burger fest' || vn === 'edicion especial burger fest') return true;
  if (vn === 'porción costeña grande' || vn === 'porcion costeña grande') return true;
  if (vn === 'salchipapa personal grande') return true;
  if (vn === 'porción personal grande' || vn === 'porcion personal grande') return true;
  if (['perro especial', 'perro suizo gourmet', 'perro mexicano clásico', 'perro mexicano clasico', 'perro criollo gourmet'].includes(vn)) return true;
  if (vn === 'clásica 150g' || vn === 'clasica 150g') return true;
  if ((vn === 'individual bbq bacon 150g' || vn === 'individual bbq bacon') && (!pn || pn.includes('bbq'))) return true;
  if ((vn === 'mexicana clásica' || vn === 'mexicana clasica') && (!pn || pn.includes('mexicana'))) return true;
  if (vn === 'doble carne 300g' && pn.includes('doble carne')) return true;
  if (vn === 'pollo crispy 180g' && pn.includes('pollo crispy')) return true;
  if (vn === 'individual campesina' && pn.includes('campesina')) return true;
  if (vn === 'botella 500ml' && pn.includes('cristal')) return true;
  return false;
}

function resolveDrinkInsumoId(variantName = '', prodName = '', prodId = 0, allInsumos = []) {
  return resolveDrinkInsumoWithSize(variantName, prodName, prodId, allInsumos);
}

const buildDefaultFichaQualityFields = (prodName = '', isDrink = false) => {
  const lower = String(prodName || '').toLowerCase();
  if (isDrink || /gaseosa|coca|pepsi|sprite|quatro|cuatro|postob|agua\b|jugo|bebida/i.test(lower)) {
    return {
      especificaciones: 'Servir fría entre 2°C y 4°C, envase sellado y limpio, verificación de lote vigente.',
      caracteristicas: 'Sabor refrescante característico, gasificación óptima y temperatura fría al servicio.',
      informacionNutricional: /agua|sin az|light|zero/i.test(lower)
        ? 'Porción 400ml: 0 kcal | 0g carbohidratos | 0g grasas | 10 mg sodio.'
        : 'Porción 400ml: ~165 kcal | 40g carbohidratos (azúcares) | 0g grasa | 35 mg sodio.',
      condicionesAlmacenamiento: 'Mantener en vitrina refrigerada entre 2°C y 6°C, protegida de luz solar directa.',
      vidaUtil: 'Según fecha impresa en envase; consumo inmediato tras abrir.'
    };
  }
  return {
    especificaciones: 'Cocción completa (>70°C en el centro), armado limpio en empaque térmico y control de gramaje estándar.',
    caracteristicas: 'Aroma fresco recién preparado, color dorado uniforme, textura equilibrada y excelente presentación.',
    informacionNutricional: 'Porción estándar: ~650 kcal | Proteínas: 32g | Carbohidratos: 48g | Grasas: 34g.',
    condicionesAlmacenamiento: 'Consumo inmediato en mesa o despacho en empaque térmico antigrasa antes de 25 minutos.',
    vidaUtil: 'Consumo inmediato'
  };
};

const formatFichaForProductResponse = (rawFicha, prod, variant, mappedDetalles, fallbackBaseFicha = null, isDrink = false) => {
  const plainRaw = rawFicha ? (typeof rawFicha.get === 'function' ? rawFicha.get({ plain: true }) : rawFicha) : null;
  const formatted = plainRaw
    ? FichaTecnicaService.formatFicha({ ...plainRaw, producto: prod, variante: variant || null })
    : null;
  const defaults = buildDefaultFichaQualityFields(prod?.nombre, isDrink);
  const plainBase = fallbackBaseFicha
    ? (typeof fallbackBaseFicha.get === 'function' ? fallbackBaseFicha.get({ plain: true }) : fallbackBaseFicha)
    : null;
  const baseFmt = plainBase ? FichaTecnicaService.formatFicha({ ...plainBase, producto: prod }) : null;

  return {
    idFichaTecnica: formatted?.idFichaTecnica || null,
    idProducto: formatted?.idProducto || prod?.idProducto,
    idVariante: variant ? variant.idVariante : (formatted?.idVariante ?? 0),
    tipo: formatted?.tipo || (variant ? 'VARIANTE' : 'PRODUCTO'),
    descripcion: formatted?.descripcion || variant?.descripcion || (variant ? `${prod?.nombre} — ${variant.nombre}` : (prod?.descripcion || '')),
    procedimiento: formatted?.procedimiento || baseFmt?.procedimiento || '',
    tiempoPreparacion: formatted?.tiempoPreparacion ?? baseFmt?.tiempoPreparacion ?? 0,
    rendimiento: formatted?.rendimiento || baseFmt?.rendimiento || '1 porción',
    especificaciones: (formatted?.especificaciones || '').trim() || (baseFmt?.especificaciones || '').trim() || defaults.especificaciones,
    caracteristicas: (formatted?.caracteristicas || '').trim() || (baseFmt?.caracteristicas || '').trim() || defaults.caracteristicas,
    informacionNutricional: (formatted?.informacionNutricional || '').trim() || (baseFmt?.informacionNutricional || '').trim() || defaults.informacionNutricional,
    condicionesAlmacenamiento: (formatted?.condicionesAlmacenamiento || '').trim() || (baseFmt?.condicionesAlmacenamiento || '').trim() || defaults.condicionesAlmacenamiento,
    vidaUtil: (formatted?.vidaUtil || '').trim() || (baseFmt?.vidaUtil || '').trim() || defaults.vidaUtil,
    observaciones: formatted?.observaciones || '',
    versionActual: formatted?.versionActual || 1,
    fechaInicioVigencia: formatted?.fechaInicioVigencia || plainRaw?.fechaCreacion || null,
    versionesAnteriores: Array.isArray(formatted?.versionesAnteriores) ? formatted.versionesAnteriores : [],
    detalles: mappedDetalles
  };
};

function buildEffectiveDetallesFromDeltas(baseDetalles = [], deltas = [], insumoByIdMap = new Map()) {
  let effective = (baseDetalles || []).map(d => ({
    idDetalleFicha: d.idDetalleFicha || null,
    idInsumo: Number(d.idInsumo),
    cantidad: Number(d.cantidad || 0),
    unidadMedida: d.unidadMedida || d.insumo?.unidadMedida || 'und',
    precioUnitario: Number(d.insumo?.precioUnitario || insumoByIdMap.get(Number(d.idInsumo))?.precioUnitario || 0),
    insumo: d.insumo ? {
      idInsumo: d.insumo.idInsumo,
      nombre: d.insumo.nombre,
      unidadMedida: d.insumo.unidadMedida,
      stock: d.insumo.stock,
      precioUnitario: Number(d.insumo.precioUnitario || 0)
    } : null
  }));

  for (const im of (deltas || [])) {
    const accion = String(im.tipoAccion || 'AGREGAR').toUpperCase();
    const idIns = Number(im.idInsumo);
    const insCat = im.insumo || insumoByIdMap.get(idIns) || null;
    const precioUnit = Number(insCat?.precioUnitario || 0);
    const entryInsumo = insCat ? {
      idInsumo: insCat.idInsumo,
      nombre: insCat.nombre,
      unidadMedida: insCat.unidadMedida,
      stock: insCat.stock,
      precioUnitario: precioUnit
    } : null;

    if (accion === 'QUITAR') {
      effective = effective.filter(d => Number(d.idInsumo) !== idIns);
    } else if (accion === 'REEMPLAZAR') {
      if (im.idInsumoReemplazado) {
        effective = effective.filter(d => Number(d.idInsumo) !== Number(im.idInsumoReemplazado));
      }
      effective.push({
        idDetalleFicha: null,
        idInsumo: idIns,
        cantidad: Number(im.cantidad || 1),
        unidadMedida: im.unidadMedida || insCat?.unidadMedida || 'und',
        precioUnitario: precioUnit,
        insumo: entryInsumo
      });
    } else if (accion === 'MODIFICAR_CANTIDAD') {
      const idx = effective.findIndex(d => Number(d.idInsumo) === idIns);
      if (idx >= 0) {
        effective[idx].cantidad = Number(im.cantidad || 0);
        if (im.unidadMedida) effective[idx].unidadMedida = im.unidadMedida;
      } else {
        effective.push({
          idDetalleFicha: null,
          idInsumo: idIns,
          cantidad: Number(im.cantidad || 1),
          unidadMedida: im.unidadMedida || insCat?.unidadMedida || 'und',
          precioUnitario: precioUnit,
          insumo: entryInsumo
        });
      }
    } else if (accion === 'AGREGAR') {
      const idx = effective.findIndex(d => Number(d.idInsumo) === idIns);
      if (idx >= 0) {
        effective[idx].cantidad = Number(im.cantidad || effective[idx].cantidad);
      } else {
        effective.push({
          idDetalleFicha: null,
          idInsumo: idIns,
          cantidad: Number(im.cantidad || 1),
          unidadMedida: im.unidadMedida || insCat?.unidadMedida || 'und',
          precioUnitario: precioUnit,
          insumo: entryInsumo
        });
      }
    }
  }
  return effective;
}

class ProductService {
  /**
   * Sincroniza la tabla relacional detallecombo a partir de itemsCombo
   */
  static async syncItemsCombo(idCombo, itemsCombo = []) {
    if (!idCombo) return;
    try {
      await ComboProducto.destroy({ where: { idCombo } });
      if (Array.isArray(itemsCombo) && itemsCombo.length > 0) {
        const rows = itemsCombo
          .filter(it => it && (it.idProducto || it.id))
          .map(it => ({
            idCombo,
            idProducto: Number(it.idProducto || it.id),
            cantidad: Math.max(1, Number(it.cantidad || 1)),
            esOpcional: it.esOpcional ? 1 : 0,
            grupoSeleccion: it.grupoSeleccion || null
          }));
        if (rows.length > 0) {
          await ComboProducto.bulkCreate(rows);
        }
      }
    } catch (err) {
      console.warn(`Error sincronizando itemsCombo para producto #${idCombo}:`, err.message);
    }
  }

  static async _queryFormattedProducts({ eliminado = 0, order = [['idProducto', 'ASC']], onlyActiveVariants = false, tipoProducto = null } = {}) {
    await Promise.all([
      ensureVarianteEventoSchemaOnce().catch(() => {}),
      ensureInsumoVentaProductoSchemaOnce(),
      ensureProductInventoryDomainSchemaOnce()
    ]);
    const todayCol = getColombiaDateISO();
    const [products, fichas, allInsumos, allLotes, ventasPorVariante, activeAssocEvents, allProveedores, comprasPorInsumo, combosComponentes] = await Promise.all([
      Product.findAll({
        where: {
          eliminado,
          idProducto: { [Op.ne]: 0 }
        },
        order,
        attributes: [
          'idProducto',
          'idCategoriaProducto',
          'nombre',
          'descripcion',
          'imagen',
          'estado',
          'eliminado',
          'fechaEliminacion',
          'precio',
          'categoria',
          'adiciones',
          'configuracionCombo',
          'tipoProducto',
          'idInsumoInventario'
        ],
      include: [
        { model: CategoriaProducto, as: 'categoriaProducto', attributes: ['idCategoriaProducto', 'nombre'] },
        {
          model: Variante,
          as: 'variantes',
          separate: true,
          attributes: ['idVariante', 'idProducto', 'nombre', 'descripcion', 'precio', 'imagen', 'estado', 'idEvento', 'creadaPorEvento'],
          include: [
            {
              model: Evento,
              as: 'evento',
              attributes: ['idEvento', 'nombreEvento', 'tipoEvento', 'estado'],
              required: false
            },
            {
              model: VarianteInsumo,
              as: 'insumosModificados',
              separate: true,
              include: [
                { model: Insumo, as: 'insumo', attributes: ['idInsumo', 'nombre', 'unidadMedida', 'stock'] },
                { model: Insumo, as: 'insumoReemplazado', attributes: ['idInsumo', 'nombre', 'unidadMedida'] }
              ]
            }
          ]
        },
        {
          model: Evento,
          as: 'eventos',
          separate: true,
          where: {
            estado: 1,
            [Op.and]: [
              {
                [Op.or]: [
                  { fechaInicio: null },
                  { fechaInicio: { [Op.lte]: todayCol } }
                ]
              },
              {
                [Op.or]: [
                  { fechaFin: null },
                  { fechaFin: { [Op.gte]: todayCol } }
                ]
              }
            ]
          }
        },
        {
          model: ComboProducto,
          as: 'itemsCombo',
          separate: true,
          include: [
            {
              model: Product,
              as: 'productoComponente',
              attributes: ['idProducto', 'nombre', 'precio', 'imagen', 'estado', 'eliminado']
            }
          ]
        }
      ]
      }),

      // Cargar recetas para cálculo dinámico de stock (base por producto y fichas dedicadas por variante)
      FichaTecnica.findAll({
      where: { estado: 1 },
      include: [
        {
          model: DetalleFichaInsumo,
          as: 'detalles',
          separate: true,
          include: [{ model: Insumo, as: 'insumo', attributes: ['idInsumo', 'nombre', 'descripcion', 'stock', 'unidadMedida', 'estado', 'eliminado', 'fechaVencimiento', 'precioUnitario', 'precioVenta', 'esProducto'] }]
        }
      ],
      order: [['idFichaTecnica', 'ASC']]
      }).catch(() => []),

      // Cargar todos los insumos y SKUs de reventa para bebidas o productos directos sin ficha técnica
      Insumo.findAll({
        attributes: [
          'idInsumo', 'nombre', 'descripcion', 'stock', 'stockMinimo', 'stockMaximo',
          'unidadMedida', 'tamanioPaquete', 'precioUnitario', 'precioVenta', 'esProducto',
          'idProveedor', 'idCategoriaInsumo', 'estado', 'eliminado', 'fechaVencimiento'
        ]
      }).catch(() => []),

      // Carga masiva de lotes (1 sola consulta, sin N+1) para calcular disponibilidad estrictamente con stock vigente (FEFO)
      LoteInsumo.findAll({
        attributes: ['idLote', 'idInsumo', 'numeroLote', 'cantidad', 'cantidadDisponible', 'fechaVencimiento', 'estado'],
        where: { estado: { [Op.ne]: 'AGOTADO' } },
        raw: true
      }).catch(() => []),

      // Cargar historial de ventas por variante para contar ventas reales
      DetalleVentaProducto.findAll({
        attributes: ['idVariante', [DetalleVentaProducto.sequelize.fn('COUNT', DetalleVentaProducto.sequelize.col('idDetalleVenta')), 'totalVentas']],
        group: ['idVariante'],
        raw: true
      }).catch(() => []),

      // Cargar en una sola consulta los eventos vigentes con productosAsociados (multi-producto) para mostrarlos también en las tarjetas del menú
      Evento.findAll({
        where: {
          estado: 1,
          productosAsociados: { [Op.ne]: null },
          [Op.and]: [
            {
              [Op.or]: [
                { fechaInicio: null },
                { fechaInicio: { [Op.lte]: todayCol } }
              ]
            },
            {
              [Op.or]: [
                { fechaFin: null },
                { fechaFin: { [Op.gte]: todayCol } }
              ]
            }
          ]
        }
      }).catch(() => []),

      Proveedor && typeof Proveedor.findAll === 'function'
        ? Proveedor.findAll({ attributes: ['idProveedor', 'nombre'], raw: true }).catch(() => [])
        : Promise.resolve([]),

      DetalleCompraInsumo && Compra && typeof DetalleCompraInsumo.findAll === 'function'
        ? DetalleCompraInsumo.findAll({
            attributes: [
              'idInsumo',
              [DetalleCompraInsumo.sequelize.fn('COUNT', DetalleCompraInsumo.sequelize.col('detallecomprainsumo.idDetalleCompra')), 'totalCompras']
            ],
            include: [{
              model: Compra,
              attributes: [],
              where: { estado: { [Op.notIn]: ['CANCELADA', 'ANULADA'] } }
            }],
            group: ['idInsumo'],
            raw: true
          }).catch(() => [])
        : Promise.resolve([]),

      ComboProducto && typeof ComboProducto.findAll === 'function'
        ? ComboProducto.findAll({
            attributes: ['idProducto'],
            include: [{
              model: Product,
              as: 'combo',
              attributes: [],
              where: { eliminado: 0 }
            }],
            raw: true
          }).catch(() => [])
        : Promise.resolve([])
    ]);

    const comprasByInsumoMap = new Map();
    (comprasPorInsumo || []).forEach(c => {
      comprasByInsumoMap.set(Number(c.idInsumo), Number(c.totalCompras || 0));
    });
    const inComboProdSet = new Set(
      (combosComponentes || []).map(cb => Number(cb.idProducto)).filter(Boolean)
    );

    const proveedorMap = new Map((allProveedores || []).map(pr => [Number(pr.idProveedor), pr.nombre]));

    const assocEventsByProdId = new Map();
    if (Array.isArray(activeAssocEvents)) {
      for (const ev of activeAssocEvents) {
        const asociados = EventoService.parseJsonArray(ev.productosAsociados);
        for (const item of asociados) {
          const pid = Number(item?.idProducto ?? item?.id ?? 0);
          if (!pid) continue;
          if (!assocEventsByProdId.has(pid)) assocEventsByProdId.set(pid, []);
          assocEventsByProdId.get(pid).push(ev);
        }
      }
    }
    const fichaMap = new Map();
    const varFichaMap = new Map();
    fichas.forEach(f => {
      if (f.tipo === 'VARIANTE' && f.idVariante) {
        varFichaMap.set(Number(f.idVariante), f);
      } else if (f.idProducto && !fichaMap.has(f.idProducto)) {
        fichaMap.set(f.idProducto, f);
      }
    });
    const insumoByIdMap = new Map();
    allInsumos.forEach(ins => {
      insumoByIdMap.set(Number(ins.idInsumo), ins);
    });
    const lotesByInsumoMap = groupLotesByInsumo(allLotes);
    const breakdownByInsumoMap = new Map();
    const getInsumoBreakdown = (insRef) => {
      if (!insRef) return null;
      const insId = Number(insRef.idInsumo || insRef.id || 0);
      if (insId && breakdownByInsumoMap.has(insId)) {
        return breakdownByInsumoMap.get(insId);
      }
      const fullIns = (insId && insumoByIdMap.get(insId)) || insRef;
      const lotes = insId ? (lotesByInsumoMap.get(insId) || []) : [];
      const breakdown = computeInsumoStockBreakdown(fullIns, lotes, todayCol);
      if (insId) breakdownByInsumoMap.set(insId, breakdown);
      return breakdown;
    };

    const resolveDirectInsumoRecord = (prod) => {
      if (prod?.idInsumoInventario && insumoByIdMap.has(Number(prod.idInsumoInventario))) {
        const linked = insumoByIdMap.get(Number(prod.idInsumoInventario));
        if (linked && Number(linked.eliminado || 0) !== 1) return linked;
      }

      const rawName = String(prod?.nombre || '').toLowerCase();
      const pId = Number(prod?.idProducto || prod?.id || 0);
      let directInsumoId = null;
      if (rawName.includes('coca')) {
        directInsumoId = (rawName.includes('light') || rawName.includes('sin az') || rawName.includes('zero') || pId === 16) ? 32 : 29;
      } else if (rawName.includes('pepsi')) {
        directInsumoId = (rawName.includes('light') || rawName.includes('black') || rawName.includes('zero')) ? 34 : 33;
      } else if (((rawName.includes('postob') || rawName.includes('gaseosa')) && rawName.includes('uva')) || pId === 38) {
        directInsumoId = 47;
      } else if (((rawName.includes('postob') || rawName.includes('gaseosa')) && rawName.includes('naranja')) || pId === 39) {
        directInsumoId = 48;
      } else if (((rawName.includes('postob') || rawName.includes('gaseosa') || rawName.includes('kola')) && rawName.includes('colombiana')) || pId === 12) {
        directInsumoId = 35;
      } else if (((rawName.includes('postob') || rawName.includes('gaseosa')) && rawName.includes('manzana')) || pId === 9) {
        directInsumoId = 30;
      } else if (rawName.includes('sprite') || pId === 13) {
        directInsumoId = 36;
      } else if (((rawName.includes('cuatro') || rawName.includes('quatro')) && (rawName.includes('gaseosa') || rawName.includes('toronja'))) || pId === 14) {
        directInsumoId = 37;
      } else if ((rawName.includes('agua') && (rawName.includes('cristal') || rawName.includes('mineral') || rawName.includes('botella'))) || pId === 10) {
        directInsumoId = 31;
      }

      if (directInsumoId && insumoByIdMap.has(directInsumoId)) {
        return insumoByIdMap.get(directInsumoId);
      }

      const activeInsumosDirect = allInsumos.filter(ins => Number(ins.eliminado || 0) !== 1);
      const matchedByName =
        activeInsumosDirect.find(ins => {
          const iName = String(ins.nombre || '').toLowerCase().trim();
          return Number(ins.esProducto || 0) === 1 && iName && rawName && (iName === rawName || (rawName.startsWith(iName) && iName.length >= 6));
        }) ||
        activeInsumosDirect.find(ins => {
          const iName = String(ins.nombre || '').toLowerCase().trim();
          return iName && rawName && (iName === rawName || (rawName.startsWith(iName) && iName.length >= 6));
        });
      return matchedByName || null;
    };

    const resolveDirectInsumoStock = (prod) => {
      const targetIns = resolveDirectInsumoRecord(prod);
      if (!targetIns) return null;
      const bd = getInsumoBreakdown(targetIns);
      if (!bd || bd.isInactive || bd.isExpired) return 0;
      if (!bd.controlarStock) return 99;
      return Math.max(0, Math.floor(bd.stockVigente));
    };

    const computeStockFromDetalles = (detallesList) => {
      if (!Array.isArray(detallesList) || detallesList.length === 0) return null;
      let minPortions = Infinity;
      let hasUnlimitedOnly = false;
      for (const det of detallesList) {
        const cantReq = Number(det.cantidad || 0);
        if (!(cantReq > 0)) continue;
        const insId = Number(det.idInsumo || det.insumo?.idInsumo || 0);
        const insumo = (insId && insumoByIdMap.get(insId)) || det.insumo;
        if (!insumo) return 0;

        const breakdown = getInsumoBreakdown(insumo);
        // Regla de inocuidad y control operativo: si CUALQUIER insumo de la receta está inactivo, eliminado o vencido,
        // el plato queda inmediatamente sin stock disponible (agotado: true), incluso si tenía stock o [SIN_CONTROL_STOCK].
        if (!breakdown || breakdown.isInactive || breakdown.isExpired) {
          return 0;
        }
        if (!breakdown.controlarStock) {
          hasUnlimitedOnly = true;
          continue;
        }

        // Regla FEFO: usar estrictamente stock vigente (excluyendo lotes vencidos aunque aún no hayan sido retirados físicamente).
        if (breakdown.stockVigente <= 0) {
          return 0;
        }

        const cantConvertida = convertToInsumoUnit(cantReq, det.unidadMedida, insumo.unidadMedida, insumo);
        if (cantConvertida > 0) {
          const porciones = Math.floor(breakdown.stockVigente / cantConvertida);
          minPortions = Math.min(minPortions, porciones);
        }
      }
      if (minPortions !== Infinity) return Math.max(0, minPortions);
      if (hasUnlimitedOnly) return 99;
      return null;
    };

    const computeSingleProductStock = (prod, { excludeDrinkInsumos = false } = {}) => {
      if (!prod || prod.estado === 0) return 0;
      const isExplicitResale = String(prod.tipoProducto || '').toUpperCase().trim() === 'REVENTA';
      if (isExplicitResale) {
        const directStock = resolveDirectInsumoStock(prod);
        if (directStock !== null) return directStock;
      }
      const ficha = fichaMap.get(prod.idProducto);
      if (ficha && Array.isArray(ficha.detalles) && ficha.detalles.length > 0) {
        const targetDetalles = excludeDrinkInsumos
          ? ficha.detalles.filter((det) => {
              const ins = insumoByIdMap.get(Number(det.idInsumo)) || det.insumo;
              return !isDrinkInsumoOrProduct({ idInsumo: det.idInsumo, nombre: ins?.nombre });
            })
          : ficha.detalles;
        const byFicha = computeStockFromDetalles(targetDetalles);
        if (byFicha !== null) return byFicha;
      }
      const directStock = resolveDirectInsumoStock(prod);
      if (directStock !== null) return directStock;
      return 0;
    };

    const serializeDetalleInsumo = (rawIns) => {
      if (!rawIns) return null;
      const bd = getInsumoBreakdown(rawIns);
      return {
        idInsumo: rawIns.idInsumo,
        nombre: rawIns.nombre,
        unidadMedida: normalizeUnit(rawIns.unidadMedida, 'und'),
        stock: rawIns.stock,
        stockVigente: bd ? ((bd.isInactive || bd.isExpired) ? 0 : bd.stockVigente) : Number(rawIns.stock || 0),
        stockVencido: bd ? bd.stockVencido : 0,
        vencido: bd ? Boolean(bd.isExpired) : false,
        controlarStock: bd ? Boolean(bd.controlarStock) : true,
        precioUnitario: Number(rawIns.precioUnitario || 0),
        precioVenta: Number(rawIns.precioVenta || 0),
        esProducto: rawIns.esProducto ? 1 : 0
      };
    };

    // Stock disponible de cada bebida activa del catálogo para calcular cupo real de combos con bebida configurable
    const activeCatalogDrinksStock = [];
    for (const prodItem of products) {
      if (!prodItem || prodItem.idProducto === 0 || Number(prodItem.estado) === 0 || Number(prodItem.eliminado) === 1) continue;
      const cName = prodItem.categoriaProducto ? prodItem.categoriaProducto.nombre : (prodItem.categoria || '');
      if (!isDrinkInsumoOrProduct({ idProducto: prodItem.idProducto, nombre: prodItem.nombre, categoria: cName })) continue;
      if (Number(prodItem.idCategoriaProducto) !== 4 && !/bebida|gaseos|refresco/i.test(cName)) continue;
      activeCatalogDrinksStock.push({
        idProducto: Number(prodItem.idProducto),
        stock: computeSingleProductStock(prodItem)
      });
    }

    // Conteo de ventas por variante (ya precargado en paralelo)
    const ventasMap = new Map();
    ventasPorVariante.forEach(v => {
      ventasMap.set(Number(v.idVariante), Number(v.totalVentas || 0));
    });

    return products
      .filter(p => p.idProducto !== 0 && !p.nombre?.startsWith('__SISTEMA'))
      .map(p => {
        let adiciones = [];
        try {
          adiciones = typeof p.adiciones === 'string' ? JSON.parse(p.adiciones) : (p.adiciones || []);
        } catch (e) {
          adiciones = [];
        }

        let cfgCombo = null;
        try {
          const parsedCfg = typeof p.configuracionCombo === 'string' ? JSON.parse(p.configuracionCombo) : (p.configuracionCombo || null);
          cfgCombo = sanitizeComboConfigNames(parsedCfg);
        } catch (e) {
          cfgCombo = null;
        }

        const realPrecio = p.precio !== undefined && p.precio !== null && parseFloat(p.precio) > 0
          ? parseFloat(p.precio)
          : (p.variantes?.[0] ? parseFloat(p.variantes[0].precio || 0) : 0);

        const isCombo = Boolean(cfgCombo?.esCombo || (p.categoria && String(p.categoria).toLowerCase().includes('combo')));
        const catNombre = p.categoriaProducto ? p.categoriaProducto.nombre : (p.categoria || '');
        const isSpecialPreparedDrink = /batido|smoothie|malteada|jugo\s+natural|frapp|limonada|shake|artesanal|preparad|coctel|c[oó]ctel|capuchino|caf[eé]/i.test(p.nombre || '');
        const isDrinkProd =
          !isSpecialPreparedDrink && (
            Number(p.idCategoriaProducto) === 4 ||
            /bebida|gaseos|refresco/i.test(catNombre) ||
            /gaseosa|coca|pepsi|sprite|quatro|cuatro|postob[oó]n|agua\b/i.test(p.nombre || '')
          );
        const rawTipoProducto = String(p.tipoProducto || '').toUpperCase().trim();
        const linkedInvRecord = (!isCombo && (rawTipoProducto === 'REVENTA' || p.idInsumoInventario || isDrinkProd))
          ? resolveDirectInsumoRecord(p)
          : null;
        const resolvedTipoProducto = isCombo
          ? 'COMBO'
          : (rawTipoProducto === 'REVENTA' || isDrinkProd || (!fichaMap.has(p.idProducto) && linkedInvRecord && Number(linkedInvRecord.esProducto || 0) === 1))
            ? 'REVENTA'
            : 'ELABORADO';
        const isResaleProd = resolvedTipoProducto === 'REVENTA';
        const linkedInvBreakdown = isResaleProd && linkedInvRecord ? getInsumoBreakdown(linkedInvRecord) : null;
        const linkedInvLotes = isResaleProd && linkedInvRecord
          ? (lotesByInsumoMap.get(Number(linkedInvRecord.idInsumo)) || []).map((l) => ({
              idLote: l.idLote,
              numeroLote: l.numeroLote || null,
              cantidad: parseFloat(l.cantidad || 0),
              cantidadDisponible: parseFloat(l.cantidadDisponible !== undefined ? l.cantidadDisponible : l.cantidad || 0),
              fechaVencimiento: l.fechaVencimiento || null,
              estado: l.estado || 'ACTIVO'
            }))
          : [];
        const rawVars = Array.isArray(p.variantes) ? p.variantes : [];
        const baseVarRow = rawVars.find(
          v => !(v?.creadaPorEvento || v?.idEvento) && isDummyOrBaseVariant(v?.nombre, p.nombre)
        ) || null;
        const realRawVars = rawVars.filter(v => {
          const isEvtVar = Boolean(v?.creadaPorEvento || v?.idEvento);
          const isDummy = !isEvtVar && isDummyOrBaseVariant(v?.nombre, p.nombre);
          if (isDummy) return false;
          // Ocultar únicamente el registro huérfano #180011 auto-sembrado en Agua Cristal (#10);
          // cualquier tamaño agregado manualmente por el administrador tendrá otro idVariante y se mostrará con normalidad.
          const isLegacyAutoSeededAgua15L =
            Number(p.idProducto) === 10 &&
            Number(v?.idVariante) === 180011 &&
            String(v?.nombre || '').trim().toLowerCase() === 'botella 1.5 litros' &&
            !(typeof v?.imagen === 'string' && v.imagen.trim());
          if (isLegacyAutoSeededAgua15L) return false;
          if (onlyActiveVariants) {
            return v?.estado === undefined || v?.estado === null || Number(v.estado) !== 0;
          }
          return true;
        });
        const realActiveVars = realRawVars.filter(
          v => v?.estado === undefined || v?.estado === null || Number(v.estado) !== 0
        );
        const baseFichaProd = fichaMap.get(Number(p.idProducto)) || null;

        const variantes = (isCombo || realRawVars.length === 0)
          ? []
          : realRawVars.map(v => {
              const vf = varFichaMap.get(Number(v.idVariante));
              const hasRealVf = Boolean(vf && Array.isArray(vf.detalles) && vf.detalles.length > 0);
              const rawDeltas = Array.isArray(v.insumosModificados) ? v.insumosModificados : [];

              let mappedDetalles = [];
              if (hasRealVf) {
                mappedDetalles = vf.detalles.map(d => {
                  const insRef = d.insumo || insumoByIdMap.get(Number(d.idInsumo)) || null;
                  return {
                    idDetalleFicha: d.idDetalleFicha,
                    idInsumo: d.idInsumo,
                    cantidad: Number(d.cantidad || 0),
                    unidadMedida: d.unidadMedida || insRef?.unidadMedida || 'und',
                    precioUnitario: Number(insRef?.precioUnitario || 0),
                    insumo: serializeDetalleInsumo(insRef)
                  };
                });
              } else if (rawDeltas.length > 0) {
                mappedDetalles = buildEffectiveDetallesFromDeltas(baseFichaProd?.detalles || [], rawDeltas, insumoByIdMap).map((d) => ({
                  ...d,
                  insumo: serializeDetalleInsumo(d.insumo || insumoByIdMap.get(Number(d.idInsumo)) || null)
                }));
              } else if (isDrinkProd) {
                const resolvedDrinkInsId = resolveDrinkInsumoId(v.nombre, p.nombre, p.idProducto, allInsumos);
                const drinkIns = resolvedDrinkInsId ? insumoByIdMap.get(Number(resolvedDrinkInsId)) : null;
                if (drinkIns) {
                  mappedDetalles = [{
                    idDetalleFicha: null,
                    idInsumo: drinkIns.idInsumo,
                    cantidad: 1,
                    unidadMedida: 'und',
                    precioUnitario: Number(drinkIns.precioUnitario || 0),
                    insumo: serializeDetalleInsumo(drinkIns)
                  }];
                }
              }

              const formattedVarFicha = (hasRealVf || mappedDetalles.length > 0)
                ? formatFichaForProductResponse(vf, p, v, mappedDetalles, baseFichaProd, isDrinkProd)
                : null;

              let mappedDeltas = rawDeltas.map(im => ({
                idVarianteInsumo: im.idVarianteInsumo,
                tipoAccion: im.tipoAccion,
                idInsumo: im.idInsumo,
                idInsumoReemplazado: im.idInsumoReemplazado,
                cantidad: Number(im.cantidad || 0),
                unidadMedida: im.unidadMedida,
                observaciones: im.observaciones,
                insumo: im.insumo ? { idInsumo: im.insumo.idInsumo, nombre: im.insumo.nombre, unidadMedida: im.insumo.unidadMedida, stock: im.insumo.stock } : null,
                insumoReemplazado: im.insumoReemplazado ? { idInsumo: im.insumoReemplazado.idInsumo, nombre: im.insumoReemplazado.nombre, unidadMedida: im.insumoReemplazado.unidadMedida } : null
              }));

              if (mappedDeltas.length === 0 && isDrinkProd && mappedDetalles.length > 0) {
                mappedDeltas = mappedDetalles.map(md => ({
                  idVarianteInsumo: null,
                  tipoAccion: 'AGREGAR',
                  idInsumo: md.idInsumo,
                  idInsumoReemplazado: null,
                  cantidad: 1,
                  unidadMedida: 'und',
                  observaciones: null,
                  insumo: md.insumo ? { idInsumo: md.insumo.idInsumo, nombre: md.insumo.nombre, unidadMedida: md.insumo.unidadMedida, stock: md.insumo.stock } : null,
                  insumoReemplazado: null
                }));
              }

              const varEstado = v.estado !== undefined && v.estado !== null ? Number(v.estado) : 1;
              const varStockRaw = mappedDetalles.length > 0
                ? computeStockFromDetalles(mappedDetalles)
                : null;
              const varStock = (p.estado === 0 || varEstado === 0)
                ? 0
                : (varStockRaw !== null ? varStockRaw : computeSingleProductStock(p));
              return {
                id: v.idVariante,
                idVariante: v.idVariante,
                nombre: sanitizeChazinBrandName(v.nombre),
                descripcion: v.descripcion || '',
                precio: ProductService.resolveVariantPrice(v.precio, realPrecio),
                imagen: sanitizeProductImageUrl(typeof v.imagen === 'string' ? v.imagen.trim() : ''),
                estado: varEstado,
                activo: varEstado !== 0,
                stock: varStock,
                agotado: varStock <= 0 || varEstado === 0 || p.estado === 0,
                idEvento: v.idEvento ? Number(v.idEvento) : null,
                creadaPorEvento: Boolean(v.creadaPorEvento || v.idEvento),
                eventoOrigen: v.evento ? {
                  idEvento: v.evento.idEvento,
                  nombreEvento: v.evento.nombreEvento,
                  tipoEvento: v.evento.tipoEvento,
                  estado: v.evento.estado === 1 ? 'Activo' : 'Inactivo'
                } : null,
                fichaTecnica: formattedVarFicha,
                insumosModificados: mappedDeltas
              };
            });

        const baseMappedDetalles = Array.isArray(baseFichaProd?.detalles) ? baseFichaProd.detalles.map(d => {
          const insRef = d.insumo || insumoByIdMap.get(Number(d.idInsumo)) || null;
          return {
            idDetalleFicha: d.idDetalleFicha,
            idInsumo: d.idInsumo,
            cantidad: Number(d.cantidad || 0),
            unidadMedida: d.unidadMedida || insRef?.unidadMedida || 'und',
            precioUnitario: Number(insRef?.precioUnitario || 0),
            insumo: serializeDetalleInsumo(insRef)
          };
        }) : [];

        const formattedBaseFicha = baseFichaProd
          ? formatFichaForProductResponse(baseFichaProd, p, null, baseMappedDetalles, null, isDrinkProd)
          : null;

        const idVariantePrincipal = baseVarRow?.idVariante || realActiveVars[0]?.idVariante || rawVars[0]?.idVariante || p.idProducto;
        const idVarianteBase = baseVarRow?.idVariante || null;

        // Calcular número total de ventas históricas del producto (Ítem #104)
        let totalVentas = 0;
        if (rawVars.length > 0) {
          rawVars.forEach(v => {
            totalVentas += (ventasMap.get(Number(v.idVariante)) || 0);
          });
        } else {
          totalVentas = ventasMap.get(Number(p.idProducto)) || 0;
        }

        // Calcular stock real disponible según receta, insumo directo o productos del combo (solo stock vigente)
        const comboDrinksRequired = isCombo ? Math.max(0, Math.floor(Number(cfgCombo?.cantidadBebidas || 0))) : 0;
        const hasConfigurableComboDrinks = Boolean(isCombo && comboDrinksRequired > 0);
        let stockDisponible = computeSingleProductStock(p, {
          excludeDrinkInsumos: hasConfigurableComboDrinks
        });

        if (isCombo && Array.isArray(p.itemsCombo) && p.itemsCombo.length > 0) {
          let minCombo = fichaMap.has(p.idProducto) ? stockDisponible : Infinity;
          for (const it of p.itemsCombo) {
            const comp = it.productoComponente;
            const reqCompQty = Math.max(1, Number(it.cantidad || 1));
            if (!comp) {
              if (!it.esOpcional) {
                minCombo = 0;
                break;
              }
              continue;
            }
            if (
              hasConfigurableComboDrinks &&
              isDrinkInsumoOrProduct({ idProducto: comp.idProducto, nombre: comp.nombre })
            ) {
              continue;
            }
            if (comp.estado === 0 || Number(comp.eliminado) === 1) {
              minCombo = 0;
              break;
            }
            const compStock = computeSingleProductStock(comp);
            minCombo = Math.min(minCombo, Math.floor(compStock / reqCompQty));
          }
          stockDisponible = minCombo === Infinity ? 0 : minCombo;
        }

        if (hasConfigurableComboDrinks) {
          const allowedIds = Array.isArray(cfgCombo?.bebidasPermitidas) && cfgCombo.bebidasPermitidas.length > 0
            ? new Set(cfgCombo.bebidasPermitidas.map((id) => Number(id)).filter(Boolean))
            : null;
          const totalEligibleDrinksStock = activeCatalogDrinksStock.reduce((sum, drk) => {
            if (allowedIds && !allowedIds.has(drk.idProducto)) return sum;
            return sum + Math.max(0, Number(drk.stock || 0));
          }, 0);
          const maxCombosByDrinks = Math.floor(totalEligibleDrinksStock / comboDrinksRequired);
          stockDisponible = Math.min(stockDisponible, maxCombosByDrinks);
        }

        if (p.estado === 0) stockDisponible = 0;

        const hasExpiredInsumoInBase = Boolean(
          (isResaleProd && linkedInvBreakdown?.isExpired) ||
          (formattedBaseFicha &&
            Array.isArray(formattedBaseFicha.detalles) &&
            formattedBaseFicha.detalles.some((d) => Boolean(d?.insumo?.vencido)))
        );
        const isProductExpired = Boolean(stockDisponible <= 0 && hasExpiredInsumoInBase);
        const motivoAgotado = p.estado === 0
          ? 'INACTIVO'
          : isProductExpired
            ? 'INSUMO_VENCIDO'
            : (stockDisponible <= 0 ? 'AGOTADO' : null);

        const itemsComboFormatted = (p.itemsCombo || []).map(it => ({
          idDetalleCombo: it.idDetalleCombo,
          idCombo: it.idCombo,
          idProducto: it.idProducto,
          cantidad: it.cantidad,
          esOpcional: Boolean(it.esOpcional),
          grupoSeleccion: it.grupoSeleccion,
          producto: it.productoComponente ? {
            id: it.productoComponente.idProducto,
            idProducto: it.productoComponente.idProducto,
            nombre: sanitizeChazinBrandName(it.productoComponente.nombre),
            precio: parseFloat(it.productoComponente.precio || 0),
            imagen: sanitizeProductImageUrl(it.productoComponente.imagen),
            estado: it.productoComponente.estado
          } : null
        }));

        const totalCompras = isResaleProd && linkedInvRecord
          ? (comprasByInsumoMap.get(Number(linkedInvRecord.idInsumo)) || 0)
          : 0;
        const tieneCompras = totalCompras > 0;
        const tieneLotesActivos = isResaleProd && linkedInvLotes.some(
          (l) => String(l.estado || '').toUpperCase() !== 'AGOTADO' && Number(l.cantidadDisponible ?? l.cantidad ?? 0) > 0
        );
        const stockVigenteResale = isResaleProd && linkedInvBreakdown
          ? Number(linkedInvBreakdown.stockVigente || 0)
          : stockDisponible;
        const controlarStockResale = isResaleProd && linkedInvBreakdown
          ? Boolean(linkedInvBreakdown.controlarStock)
          : true;
        const tieneStockActivo = isResaleProd && controlarStockResale && stockVigenteResale > 0;
        const estaEnCombo = inComboProdSet.has(Number(p.idProducto));
        const estaAsociado = isResaleProd && Boolean(totalVentas > 0 || tieneCompras || tieneLotesActivos || tieneStockActivo || estaEnCombo);

        return {
          _id: p.idProducto,
          id: p.idProducto,
          idProducto: p.idProducto,
          nombre: sanitizeChazinBrandName(p.nombre),
          precio: realPrecio,
          descripcion: p.descripcion || '',
          imagen: sanitizeProductImageUrl(p.imagen),
          stock: stockDisponible,
          agotado: stockDisponible <= 0 || p.estado === 0,
          vencido: isProductExpired,
          tieneInsumoVencido: isProductExpired,
          motivoAgotado,
          ventas: totalVentas,
          tieneVentas: totalVentas > 0,
          totalCompras,
          tieneCompras,
          tieneLotesActivos,
          tieneStockActivo,
          estaEnCombo,
          estaAsociado,
          idCategoriaProducto: p.idCategoriaProducto,
          categoriaId: p.idCategoriaProducto,
          categoria: p.categoriaProducto ? p.categoriaProducto.nombre : (p.categoria || ''),
          estado: p.estado === 1 ? 'Activo' : 'Inactivo',
          eliminado: Number(p.eliminado || 0),
          fechaEliminacion: p.fechaEliminacion || null,
          esCombo: isCombo,
          tipoProducto: resolvedTipoProducto,
          esReventa: isResaleProd,
          idInsumoInventario: linkedInvRecord ? Number(linkedInvRecord.idInsumo) : (p.idInsumoInventario ? Number(p.idInsumoInventario) : null),
          unidadMedida: isResaleProd && linkedInvRecord ? normalizeUnit(linkedInvRecord.unidadMedida, 'und') : 'und',
          stockMinimo: isResaleProd && linkedInvRecord ? parseFloat(linkedInvRecord.stockMinimo || 0) : 0,
          stockMaximo: isResaleProd && linkedInvRecord ? parseFloat(linkedInvRecord.stockMaximo ?? 100) : 0,
          stockVigente: isResaleProd && linkedInvBreakdown ? linkedInvBreakdown.stockVigente : stockDisponible,
          stockVencido: isResaleProd && linkedInvBreakdown ? linkedInvBreakdown.stockVencido : 0,
          controlarStock: isResaleProd && linkedInvBreakdown ? Boolean(linkedInvBreakdown.controlarStock) : true,
          precioCompra: isResaleProd && linkedInvRecord ? parseFloat(linkedInvRecord.precioUnitario || 0) : 0,
          idProveedor: isResaleProd && linkedInvRecord ? (linkedInvRecord.idProveedor || null) : null,
          proveedorNombre: isResaleProd && linkedInvRecord && linkedInvRecord.idProveedor ? (proveedorMap.get(Number(linkedInvRecord.idProveedor)) || null) : null,
          bajoStockMinimo: isResaleProd && linkedInvRecord && linkedInvBreakdown
            ? Boolean(linkedInvBreakdown.controlarStock && linkedInvBreakdown.stockVigente <= parseFloat(linkedInvRecord.stockMinimo || 0))
            : false,
          lotes: linkedInvLotes,
          configuracionCombo: cfgCombo,
          itemsCombo: itemsComboFormatted,
          variantes,
          idVariantePrincipal,
          idVarianteBase,
          tieneVariantes: variantes.length > 0,
          fichaTecnica: formattedBaseFicha,
          adiciones,
          eventos: (() => {
            const directEvents = Array.isArray(p.eventos) ? p.eventos : [];
            const assocEvents = assocEventsByProdId.get(Number(p.idProducto)) || [];
            const seenIds = new Set();
            const merged = [];
            for (const ev of [...directEvents, ...assocEvents]) {
              const evId = Number(ev?.idEvento ?? ev?.id ?? 0);
              if (evId && seenIds.has(evId)) continue;
              if (evId) seenIds.add(evId);
              merged.push(EventoService.serializeEventoRelation(ev, p.idProducto, realPrecio));
            }
            const getEffectiveEventPrice = (evObj) => {
              const np = Number(evObj?.nuevoPrecio || 0);
              if (np > 0) return np;
              const desc = Number(evObj?.descuento || 0);
              if (desc > 0 && desc < 100 && realPrecio > 0) {
                return Math.round(realPrecio * (1 - desc / 100));
              }
              return realPrecio;
            };
            merged.sort((a, b) => getEffectiveEventPrice(a) - getEffectiveEventPrice(b));
            return merged;
          })()
        };
      })
      .filter((item) => {
        if (!tipoProducto || String(tipoProducto).toUpperCase().trim() === 'TODOS') return true;
        return String(item.tipoProducto || '').toUpperCase() === String(tipoProducto).toUpperCase().trim();
      });
  }

  static _validateResaleInventoryInputs(data = {}, existingInsumo = null) {
    const controlarStockFlag = data.controlarStock !== undefined
      ? !(data.controlarStock === false || data.controlarStock === 0 || data.controlarStock === 'false')
      : true;

    const rawPrecioCompra = data.precioCompra !== undefined ? data.precioCompra : data.precioUnitario;
    if (rawPrecioCompra !== undefined && rawPrecioCompra !== null && rawPrecioCompra !== '') {
      const parsedPrecio = Number(rawPrecioCompra);
      if (!Number.isFinite(parsedPrecio) || parsedPrecio < 0) {
        const error = new Error('El costo de compra no puede ser negativo.');
        error.statusCode = 400;
        throw error;
      }
    }

    if (controlarStockFlag && data.stockMinimo !== undefined && data.stockMinimo !== null && data.stockMinimo !== '') {
      const parsedMin = Number(data.stockMinimo);
      if (!Number.isFinite(parsedMin) || parsedMin < 0) {
        const error = new Error('El stock mínimo no puede ser negativo.');
        error.statusCode = 400;
        throw error;
      }
    }

    if (controlarStockFlag && data.stockMaximo !== undefined && data.stockMaximo !== null && data.stockMaximo !== '') {
      const parsedMax = Number(data.stockMaximo);
      if (!Number.isFinite(parsedMax) || parsedMax <= 0) {
        const error = new Error('El stock máximo debe ser mayor a cero.');
        error.statusCode = 400;
        throw error;
      }
    }

    const minVal = controlarStockFlag && data.stockMinimo !== undefined && data.stockMinimo !== null && data.stockMinimo !== ''
      ? Math.max(0, parseFloat(data.stockMinimo) || 0)
      : (controlarStockFlag ? (existingInsumo ? Number(existingInsumo.stockMinimo ?? 5) : 5) : 0);
    const maxVal = controlarStockFlag && data.stockMaximo !== undefined && data.stockMaximo !== null && data.stockMaximo !== ''
      ? Math.max(0, parseFloat(data.stockMaximo) || 0)
      : (controlarStockFlag ? (existingInsumo ? Number(existingInsumo.stockMaximo ?? Math.max(100, minVal + 10)) : Math.max(100, minVal + 10)) : 0);

    if (controlarStockFlag && maxVal <= minVal) {
      const error = new Error('En productos de reventa, el stock máximo debe ser estrictamente mayor al stock mínimo.');
      error.statusCode = 400;
      throw error;
    }

    const stockActualInv = existingInsumo ? Math.max(0, Number(existingInsumo.stock || 0)) : 0;
    if (controlarStockFlag && data.stockMaximo !== undefined && stockActualInv > 0 && maxVal + 1e-9 < stockActualInv) {
      const error = new Error(`El stock máximo (${maxVal}) no puede ser menor al stock actual del producto (${stockActualInv}).`);
      error.statusCode = 400;
      throw error;
    }

    return { controlarStockFlag, minVal, maxVal };
  }

  static async _getResaleAssociations(product) {
    if (!product) {
      return {
        linkedInsumo: null,
        ventasCount: 0,
        comprasCount: 0,
        activeLotesCount: 0,
        comboCount: 0,
        stockActual: 0,
        controlarStock: true,
        estaAsociado: false
      };
    }

    const requestedInsumoId = Number(product.idInsumoInventario || 0) || null;
    let linkedInsumo = requestedInsumoId && Insumo && typeof Insumo.findByPk === 'function'
      ? await Insumo.findByPk(requestedInsumoId).catch(() => null)
      : null;
    if (!linkedInsumo && Insumo && typeof Insumo.findOne === 'function') {
      linkedInsumo = await Insumo.findOne({
        where: { nombre: String(product.nombre || '').trim(), eliminado: 0 }
      }).catch(() => null);
    }

    const insId = linkedInsumo ? Number(linkedInsumo.idInsumo) : null;
    const varRows = Variante && typeof Variante.findAll === 'function'
      ? await Variante.findAll({
          where: { idProducto: product.idProducto },
          attributes: ['idVariante'],
          raw: true
        }).catch(() => [])
      : [];
    const varIds = Array.from(new Set([
      ...varRows.map(v => Number(v.idVariante)).filter(Boolean),
      Number(product.idProducto)
    ]));

    const [ventasCount, comprasCount, activeLotesCount, comboCount] = await Promise.all([
      DetalleVentaProducto && typeof DetalleVentaProducto.count === 'function' && varIds.length > 0
        ? DetalleVentaProducto.count({ where: { idVariante: { [Op.in]: varIds } } }).catch(() => 0)
        : Promise.resolve(0),
      insId && DetalleCompraInsumo && Compra && typeof DetalleCompraInsumo.count === 'function'
        ? DetalleCompraInsumo.count({
            where: { idInsumo: insId },
            include: [{
              model: Compra,
              attributes: [],
              where: { estado: { [Op.notIn]: ['CANCELADA', 'ANULADA'] } }
            }]
          }).catch(() => 0)
        : Promise.resolve(0),
      insId && LoteInsumo && typeof LoteInsumo.count === 'function'
        ? LoteInsumo.count({
            where: {
              idInsumo: insId,
              estado: { [Op.ne]: 'AGOTADO' },
              cantidadDisponible: { [Op.gt]: 0 }
            }
          }).catch(() => 0)
        : Promise.resolve(0),
      ComboProducto && typeof ComboProducto.count === 'function'
        ? ComboProducto.count({
            where: { idProducto: product.idProducto },
            include: [{
              model: Product,
              as: 'combo',
              attributes: [],
              where: { eliminado: 0 }
            }]
          }).catch(() => 0)
        : Promise.resolve(0)
    ]);

    const stockActual = linkedInsumo ? Math.max(0, Number(linkedInsumo.stock || 0)) : 0;
    const controlarStock = !String(linkedInsumo?.descripcion || '').includes(NO_STOCK_TAG);
    const estaAsociado = Boolean(
      ventasCount > 0 ||
      comprasCount > 0 ||
      activeLotesCount > 0 ||
      (controlarStock && stockActual > 0) ||
      comboCount > 0
    );

    return {
      linkedInsumo,
      ventasCount,
      comprasCount,
      activeLotesCount,
      comboCount,
      stockActual,
      controlarStock,
      estaAsociado
    };
  }

  /**
   * Centraliza la creación/actualización del SKU de inventario (`insumo` con `esProducto = 1`)
   * para productos de tipo REVENTA administrados desde el módulo de Producción,
   * sin duplicar motores de stock ni exigir que el usuario los cree primero en Insumos.
   */
  static async _syncResaleInventoryInsumo(product, data = {}) {
    if (!product) return null;
    const isDrinkCat = Number(product.idCategoriaProducto) === 4 || /bebida|gaseos|refresco/i.test(String(product.categoria || ''));

    const requestedInsumoId = Number(data.idInsumoInventario || product.idInsumoInventario || 0) || null;
    let targetInsumo = requestedInsumoId ? await Insumo.findByPk(requestedInsumoId).catch(() => null) : null;
    if (!targetInsumo) {
      targetInsumo = await Insumo.findOne({
        where: { nombre: product.nombre.trim(), eliminado: 0 }
      }).catch(() => null);
    }

    const { controlarStockFlag, minVal, maxVal } = this._validateResaleInventoryInputs(data, targetInsumo);

    const precioCompraVal = data.precioCompra !== undefined && data.precioCompra !== null && data.precioCompra !== ''
      ? Math.max(0, parseFloat(data.precioCompra) || 0)
      : (data.precioUnitario !== undefined && data.precioUnitario !== null && data.precioUnitario !== ''
          ? Math.max(0, parseFloat(data.precioUnitario) || 0)
          : undefined);
    const unidadNorm = normalizeUnit(data.unidadMedida, 'und');
    const provId = data.idProveedor !== undefined && data.idProveedor !== null && String(data.idProveedor).trim() !== ''
      ? Number(data.idProveedor)
      : undefined;

    // Resolver categoría de inventario adecuada (NUNCA categorías de cocina como Salsas)
    let targetCatId = null;
    if (CategoriaInsumo && typeof CategoriaInsumo.findAll === 'function') {
      const cats = await CategoriaInsumo.findAll().catch(() => []);
      const drinkCat = cats.find((c) => /bebida/i.test(String(c.nombre || '')));
      const resaleCat = cats.find((c) => /reventa|venta\s+directa|comercial/i.test(String(c.nombre || '')));
      if (isDrinkCat && drinkCat) {
        targetCatId = Number(drinkCat.idCategoriaInsumo || drinkCat.id);
      } else if (resaleCat) {
        targetCatId = Number(resaleCat.idCategoriaInsumo || resaleCat.id);
      } else if (drinkCat) {
        targetCatId = Number(drinkCat.idCategoriaInsumo || drinkCat.id);
      }
    }

    const requestedInsumoIdNorm = requestedInsumoId; // resuelto arriba con targetInsumo

    const encodedDesc = encodeInsumoStockFlag(
      data.descripcionInventario !== undefined ? data.descripcionInventario : (product.descripcion || `${product.nombre} (producto de reventa)`),
      controlarStockFlag
    );

    if (targetInsumo) {
      targetInsumo.esProducto = 1;
      targetInsumo.precioVenta = Math.max(0, Number(product.precio || 0));
      if (precioCompraVal !== undefined) targetInsumo.precioUnitario = precioCompraVal;
      if (data.unidadMedida !== undefined) {
        const prevUnit = normalizeUnit(targetInsumo.unidadMedida, 'und');
        if (unidadNorm !== prevUnit) {
          const assocInfo = await this._getResaleAssociations(product);
          if (assocInfo.estaAsociado) {
            const error = new Error('No se puede cambiar la unidad de medida de un producto de reventa que ya tiene stock, lotes, compras, ventas o combos asociados.');
            error.statusCode = 400;
            throw error;
          }
          targetInsumo.unidadMedida = unidadNorm;
        }
      } else if (targetInsumo.unidadMedida) {
        targetInsumo.unidadMedida = normalizeUnit(targetInsumo.unidadMedida, 'und');
      }
      if (data.stockMinimo !== undefined || data.controlarStock !== undefined) targetInsumo.stockMinimo = minVal;
      if (data.stockMaximo !== undefined || data.controlarStock !== undefined) targetInsumo.stockMaximo = maxVal;
      if (provId !== undefined) targetInsumo.idProveedor = Number.isFinite(provId) && provId > 0 ? provId : null;
      if (targetCatId && isDrinkCat && Number(targetInsumo.idCategoriaInsumo) === 4) {
        targetInsumo.idCategoriaInsumo = targetCatId;
      }
      if (data.controlarStock !== undefined) {
        targetInsumo.descripcion = encodeInsumoStockFlag(targetInsumo.descripcion || product.descripcion || '', controlarStockFlag);
      }
      if (product.estado !== undefined) {
        targetInsumo.estado = Number(product.estado) === 0 ? 0 : 1;
      }
      await targetInsumo.save();
    } else {
      targetInsumo = await Insumo.create({
        nombre: product.nombre.trim(),
        idCategoriaInsumo: targetCatId,
        stock: 0,
        stockMinimo: minVal,
        stockMaximo: maxVal,
        unidadMedida: unidadNorm,
        precioUnitario: precioCompraVal !== undefined ? precioCompraVal : 0,
        precioVenta: Math.max(0, Number(product.precio || 0)),
        esProducto: 1,
        esAdicion: 0,
        precioAdicion: 0,
        idProveedor: provId && Number.isFinite(provId) && provId > 0 ? provId : null,
        descripcion: encodedDesc,
        estado: Number(product.estado) === 0 ? 0 : 1,
        eliminado: 0
      });
    }

    if (targetInsumo && Number(product.idInsumoInventario || 0) !== Number(targetInsumo.idInsumo)) {
      product.idInsumoInventario = Number(targetInsumo.idInsumo);
      await product.save();
    }

    invalidateNamespaces(['productos', 'insumos', 'dashboard']);
    return targetInsumo;
  }

  static async getProducts({ onlyActiveVariants = false, tipoProducto = null } = {}) {
    await ensureVarianteEventoSchemaOnce();
    // Evitar bloqueo de ~20s en el primer GET /api/productos tras cold-start en producción:
    // las migraciones/sync de variantes corren en scripts aparte (`npm run migrate`), no bloqueando lecturas HTTP.
    if (process.env.NODE_ENV !== 'production' && !ProductService._catalogVariantsSyncTriggered) {
      ProductService._catalogVariantsSyncTriggered = true;
      const { ensureCatalogVariantsAndDrinkFichas } = require('../../infrastructure/utils/catalogVariantsSync');
      ensureCatalogVariantsAndDrinkFichas()
        .then((changed) => {
          if (changed) invalidateNamespaces(['productos', 'fichas']);
        })
        .catch(() => {});
    }
    return this._queryFormattedProducts({ eliminado: 0, order: [['idProducto', 'ASC']], onlyActiveVariants, tipoProducto });
  }

  static async getProductsPapelera() {
    return this._queryFormattedProducts({
      eliminado: 1,
      order: [['fechaEliminacion', 'DESC'], ['idProducto', 'DESC']]
    });
  }

  /** Resolves an optional variant price, falling back to basePrice when unset or non-positive. */
  static resolveVariantPrice(rawPrecio, basePrice = 0) {
    const parsed = rawPrecio !== undefined && rawPrecio !== null && rawPrecio !== ''
      ? Number(rawPrecio)
      : NaN;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : (Number(basePrice) || 0);
  }

  static async getProductById(id) {
    const all = await this.getProducts();
    const found = all.find(p => Number(p.idProducto || p.id) === Number(id));
    if (!found) {
      const error = new Error('Producto no encontrado');
      error.statusCode = 404;
      throw error;
    }
    return found;
  }

  static async createProduct(data) {
    await Promise.all([ensureVarianteEventoSchemaOnce().catch(() => {}), ensureProductInventoryDomainSchemaOnce()]);
    const {
      nombre, precio, descripcion, imagen, categoria, adiciones,
      idCategoriaProducto, estado, configuracionCombo, itemsCombo,
      tipoProducto: rawTipoProducto, esReventa, tipoElaboracion, idInsumoInventario
    } = data;
    if (!nombre || !nombre.trim()) {
      const error = new Error('El nombre del producto es obligatorio');
      error.statusCode = 400;
      throw error;
    }

    const existing = await Product.findOne({ where: { nombre: nombre.trim(), eliminado: 0 } });
    if (existing) {
      const error = new Error('Ya existe un producto registrado con ese nombre');
      error.statusCode = 400;
      throw error;
    }

    const normalizedCategoria = typeof categoria === 'string' ? categoria.trim() : '';
    let resolvedCatId = idCategoriaProducto;
    let resolvedCatNombre = normalizedCategoria;

    if (!resolvedCatId && normalizedCategoria) {
      const catObj = await CategoriaProducto.findOne({ where: { nombre: normalizedCategoria } });
      if (catObj) {
        resolvedCatId = catObj.idCategoriaProducto;
        resolvedCatNombre = catObj.nombre;
      }
    } else if (resolvedCatId) {
      const catObj = await CategoriaProducto.findByPk(resolvedCatId);
      if (catObj) resolvedCatNombre = catObj.nombre;
    }

    if (!resolvedCatId) {
      const firstCat = await CategoriaProducto.findOne();
      resolvedCatId = firstCat ? firstCat.idCategoriaProducto : 1;
      resolvedCatNombre = firstCat ? firstCat.nombre : 'General';
    }

    const normalizedEstado = estado === 'Inactivo' || estado === 0 || estado === '0' ? 0 : 1;
    const finalPrecio = (precio !== undefined && precio !== null && precio !== '') ? Number(precio) : 0.00;

    let comboConfigStr = null;
    if (configuracionCombo) {
      comboConfigStr = typeof configuracionCombo === 'string' ? configuracionCombo : JSON.stringify(configuracionCombo);
    } else if (Array.isArray(itemsCombo) && itemsCombo.length > 0) {
      comboConfigStr = JSON.stringify({ esCombo: true, itemsCombo });
    }

    const isComboCreate = Boolean(
      (configuracionCombo && (configuracionCombo.esCombo || (typeof configuracionCombo === 'string' && configuracionCombo.includes('"esCombo":true')))) ||
      (Array.isArray(itemsCombo) && itemsCombo.length > 0) ||
      /combo/i.test(resolvedCatNombre)
    );
    const isSpecialDrinkCreate = /batido|smoothie|malteada|jugo\s+natural|frapp|limonada|shake|artesanal|preparad|coctel|c[oó]ctel|capuchino|caf[eé]/i.test(nombre.trim());
    const isDrinkCreate = !isSpecialDrinkCreate && (Number(resolvedCatId) === 4 || /bebida|gaseos|refresco/i.test(resolvedCatNombre));
    const explicitTipoCreate = String(rawTipoProducto || '').toUpperCase().trim();
    const resolvedTipoCreate = isComboCreate
      ? 'COMBO'
      : (explicitTipoCreate === 'REVENTA' || esReventa === true || tipoElaboracion === 'base' || isDrinkCreate)
        ? 'REVENTA'
        : 'ELABORADO';

    const product = await Product.create({
      idCategoriaProducto: resolvedCatId,
      nombre: nombre.trim(),
      descripcion: descripcion || '',
      imagen: imagen || '',
      categoria: resolvedCatNombre,
      precio: finalPrecio,
      estado: normalizedEstado,
      eliminado: 0,
      fechaEliminacion: null,
      adiciones: adiciones ? (typeof adiciones === 'string' ? adiciones : JSON.stringify(adiciones)) : '[]',
      configuracionCombo: comboConfigStr,
      tipoProducto: resolvedTipoCreate,
      idInsumoInventario: idInsumoInventario ? Number(idInsumoInventario) : null
    });

    if (resolvedTipoCreate === 'REVENTA') {
      await this._syncResaleInventoryInsumo(product, data);
    }

    // Crear variantes enviadas o variante base por defecto
    const validVariants = Array.isArray(data.variantes)
      ? data.variantes.filter(v => v && v.nombre && v.nombre.trim() && (v.creadaPorEvento || v.idEvento || v.nombre.trim().toLowerCase() !== nombre.trim().toLowerCase()))
      : [];

    if (validVariants.length > 0) {
      for (const v of validVariants) {
        const newVar = await Variante.create({
          idProducto: product.idProducto,
          nombre: v.nombre.trim(),
          descripcion: v.descripcion || null,
          precio: ProductService.resolveVariantPrice(v.precio, finalPrecio),
          imagen: typeof v.imagen === 'string' && v.imagen.trim() ? v.imagen.trim() : null,
          estado: resolveVarianteEstadoValue(v, normalizedEstado),
          idEvento: v.idEvento ? Number(v.idEvento) : null,
          creadaPorEvento: v.creadaPorEvento || v.idEvento ? 1 : 0
        });

        if (Array.isArray(v.insumosModificados) && v.insumosModificados.length > 0) {
          for (const im of v.insumosModificados) {
            const accion = String(im.tipoAccion || 'AGREGAR').toUpperCase();
            if (im.idInsumo && (accion === 'QUITAR' || Number(im.cantidad) > 0)) {
              await VarianteInsumo.create({
                idVariante: newVar.idVariante,
                tipoAccion: accion,
                idInsumo: Number(im.idInsumo),
                idInsumoReemplazado: im.idInsumoReemplazado ? Number(im.idInsumoReemplazado) : null,
                cantidad: accion === 'QUITAR' ? 0 : Number(im.cantidad),
                unidadMedida: im.unidadMedida || 'und',
                observaciones: im.observaciones || null
              });
            }
          }
        }

        if (v.fichaTecnica && Array.isArray(v.fichaTecnica.detalles || v.fichaTecnica.insumos)) {
          await FichaTecnicaService.saveForVariante(product.idProducto, newVar.idVariante, {
            ...v.fichaTecnica,
            varianteNombre: v.nombre.trim(),
            descripcion: v.fichaTecnica.descripcion || v.descripcion || null
          });
        }
      }
    } else {
      await Variante.create({
        idProducto: product.idProducto,
        nombre: `${nombre.trim()} - base`,
        precio: finalPrecio,
        estado: normalizedEstado
      });
    }

    // Sincronizar items del combo si aplica (Ítems #97, #106)
    const comboItemsToSave = itemsCombo || (configuracionCombo?.itemsCombo) || (configuracionCombo?.productosAsociados);
    if (Array.isArray(comboItemsToSave) && comboItemsToSave.length > 0) {
      await this.syncItemsCombo(product.idProducto, comboItemsToSave);
    }

    return this.getProductById(product.idProducto);
  }

  static async updateProduct(id, data) {
    await Promise.all([ensureVarianteEventoSchemaOnce().catch(() => {}), ensureProductInventoryDomainSchemaOnce()]);
    const p = await Product.findByPk(id);
    if (!p) {
      const error = new Error('Producto no encontrado');
      error.statusCode = 404;
      throw error;
    }

    const {
      nombre, precio, descripcion, imagen, categoria, adiciones, estado,
      idCategoriaProducto, configuracionCombo, itemsCombo, variantes,
      tipoProducto: rawTipoProducto, esReventa, tipoElaboracion, idInsumoInventario
    } = data;

    // Validaciones de asociación para productos de REVENTA (homólogo a Insumo)
    const expTipoPreview = String(rawTipoProducto || '').toUpperCase().trim();
    const isResaleTarget = expTipoPreview
      ? expTipoPreview === 'REVENTA'
      : (esReventa === true || tipoElaboracion === 'base' || String(p.tipoProducto || '').toUpperCase().trim() === 'REVENTA');

    if (isResaleTarget) {
      const assoc = await this._getResaleAssociations(p);

      // Validar campos de inventario antes de persistir cambios en el producto
      if (
        data.stockMinimo !== undefined ||
        data.stockMaximo !== undefined ||
        data.precioCompra !== undefined ||
        data.precioUnitario !== undefined ||
        data.controlarStock !== undefined
      ) {
        this._validateResaleInventoryInputs(data, assoc.linkedInsumo);
      }

      // Impedir desactivar con stock o lotes vigentes
      if (estado !== undefined) {
        const nextEstado = estado === 'Activo' || estado === 1 || estado === '1' ? 1 : 0;
        const willControlStock = data.controlarStock !== undefined
          ? !(data.controlarStock === false || data.controlarStock === 0 || data.controlarStock === 'false')
          : assoc.controlarStock;
        if (nextEstado === 0 && Number(p.estado) !== 0 && willControlStock && (assoc.stockActual > 0 || assoc.activeLotesCount > 0)) {
          const error = new Error(`No se puede desactivar "${p.nombre}" mientras tenga stock disponible o lotes activos.`);
          error.statusCode = 400;
          throw error;
        }
      }

      if (assoc.estaAsociado) {
        if (nombre !== undefined && nombre.trim() && nombre.trim() !== String(p.nombre || '').trim()) {
          const error = new Error(`No se puede cambiar el nombre de "${p.nombre}" porque ya tiene stock, lotes, compras, ventas o combos asociados.`);
          error.statusCode = 400;
          throw error;
        }
        const catChangedById = idCategoriaProducto !== undefined && idCategoriaProducto !== null && String(idCategoriaProducto).trim() !== '' && Number(idCategoriaProducto) !== Number(p.idCategoriaProducto);
        const catChangedByName = categoria !== undefined && String(categoria).trim() !== '' && String(categoria).trim().toLowerCase() !== String(p.categoria || '').trim().toLowerCase();
        if (catChangedById || catChangedByName) {
          const error = new Error(`No se puede cambiar la categoría de "${p.nombre}" porque ya tiene stock, lotes, compras, ventas o combos asociados.`);
          error.statusCode = 400;
          throw error;
        }
        if (data.unidadMedida !== undefined && assoc.linkedInsumo) {
          const prevUnit = normalizeUnit(assoc.linkedInsumo.unidadMedida, 'und');
          const nextUnit = normalizeUnit(data.unidadMedida, 'und');
          if (nextUnit !== prevUnit) {
            const error = new Error('No se puede cambiar la unidad de medida de un producto de reventa que ya tiene stock, lotes, compras, ventas o combos asociados.');
            error.statusCode = 400;
            throw error;
          }
        }
      }
    }

    // Requisito 105: Coherencia de Categoría (impedir pasar comida a bebidas o viceversa)
    if (idCategoriaProducto || categoria) {
      const currentCat = await CategoriaProducto.findByPk(p.idCategoriaProducto);
      let targetCat = null;
      if (idCategoriaProducto) {
        targetCat = await CategoriaProducto.findByPk(idCategoriaProducto);
      } else if (categoria) {
        targetCat = await CategoriaProducto.findOne({ where: { nombre: categoria } });
      }

      if (currentCat && targetCat && currentCat.idCategoriaProducto !== targetCat.idCategoriaProducto) {
        const isCurrentDrink = /bebida|refresco|gaseosa|jugo/i.test(currentCat.nombre || '');
        const isTargetDrink = /bebida|refresco|gaseosa|jugo/i.test(targetCat.nombre || '');
        if (isCurrentDrink !== isTargetDrink) {
          const error = new Error(`Cambio de categoría incoherente: no se permite cambiar un producto de tipo "${isCurrentDrink ? 'Bebida' : 'Comida'}" a "${isTargetDrink ? 'Bebida' : 'Comida'}".`);
          error.statusCode = 400;
          throw error;
        }
        p.idCategoriaProducto = targetCat.idCategoriaProducto;
        p.categoria = targetCat.nombre;
      }
    }

    const prevBasePrecio = Number(p.precio) || 0;
    if (nombre !== undefined) p.nombre = nombre.trim();
    if (descripcion !== undefined) p.descripcion = descripcion;
    if (imagen !== undefined) p.imagen = imagen;
    if (precio !== undefined && precio !== null && precio !== '') {
      p.precio = Number(precio) || 0;
    }
    if (estado !== undefined) {
      p.estado = estado === 'Activo' || estado === 1 || estado === '1' ? 1 : 0;
    }
    if (adiciones !== undefined) {
      p.adiciones = typeof adiciones === 'string' ? adiciones : JSON.stringify(adiciones);
    }
    if (configuracionCombo !== undefined) {
      p.configuracionCombo = typeof configuracionCombo === 'string' ? configuracionCombo : JSON.stringify(configuracionCombo);
    }
    if (rawTipoProducto !== undefined || esReventa !== undefined || tipoElaboracion !== undefined) {
      const expTipo = String(rawTipoProducto || '').toUpperCase().trim();
      if (['ELABORADO', 'REVENTA', 'COMBO'].includes(expTipo)) {
        p.tipoProducto = expTipo;
      } else if (esReventa === true || tipoElaboracion === 'base') {
        p.tipoProducto = 'REVENTA';
      } else if (esReventa === false || tipoElaboracion === 'elaborado') {
        p.tipoProducto = 'ELABORADO';
      }
    }
    if (idInsumoInventario !== undefined) {
      p.idInsumoInventario = idInsumoInventario ? Number(idInsumoInventario) : null;
    }

    await p.save();

    const effectiveTipoUpd = String(p.tipoProducto || '').toUpperCase().trim();
    const hasResaleFields =
      data.stockMinimo !== undefined ||
      data.stockMaximo !== undefined ||
      data.precioCompra !== undefined ||
      data.controlarStock !== undefined ||
      data.unidadMedida !== undefined ||
      data.idProveedor !== undefined ||
      data.idInsumoInventario !== undefined ||
      precio !== undefined ||
      estado !== undefined;
    if (effectiveTipoUpd === 'REVENTA' && hasResaleFields) {
      await this._syncResaleInventoryInsumo(p, data);
    }

    // Sincronizar variantes (nombre, precio, imagen, creación y actualización)
    if (Array.isArray(variantes)) {
      const basePrice = Number(p.precio) || 0;
      const existingVariantes = await Variante.findAll({ where: { idProducto: id } });
      const existingIds = existingVariantes.map(v => Number(v.idVariante));
      const existingByIdMap = new Map(existingVariantes.map(ev => [Number(ev.idVariante), ev]));

      const filteredIncoming = variantes.filter(v => v && v.nombre && v.nombre.trim() && (v.creadaPorEvento || v.idEvento || v.nombre.trim().toLowerCase() !== p.nombre.toLowerCase()));

      if (filteredIncoming.length > 0) {
        const matchedExistingIds = new Set(
          filteredIncoming
            .map(v => Number(v.idVariante))
            .filter(vId => vId && existingIds.includes(vId))
        );
        const usedExistingIds = new Set(matchedExistingIds);
        const incomingIds = [];

        for (let i = 0; i < filteredIncoming.length; i++) {
          const v = filteredIncoming[i];
          const vNombre = v.nombre.trim();
          const vDesc = v.descripcion || null;
          const vPrecio = ProductService.resolveVariantPrice(v.precio, basePrice);
          const hasImagenField = Object.prototype.hasOwnProperty.call(v, 'imagen') && v.imagen !== undefined;
          const vImagen = hasImagenField
            ? (typeof v.imagen === 'string' && v.imagen.trim() ? v.imagen.trim() : null)
            : undefined;
          let currentVarId = null;

          if (v.idVariante && existingIds.includes(Number(v.idVariante))) {
            currentVarId = Number(v.idVariante);
            const prevRow = existingByIdMap.get(currentVarId);
            const nextEstado = resolveVarianteEstadoValue(v, prevRow?.estado !== undefined ? Number(prevRow.estado) : p.estado);
            const resolvedImagen = hasImagenField ? vImagen : (prevRow?.imagen || null);
            const updatePayload = { nombre: vNombre, descripcion: vDesc, precio: vPrecio, imagen: resolvedImagen, estado: nextEstado };
            if (v.idEvento !== undefined) updatePayload.idEvento = v.idEvento ? Number(v.idEvento) : null;
            if (v.creadaPorEvento !== undefined) updatePayload.creadaPorEvento = v.creadaPorEvento || v.idEvento ? 1 : 0;
            await Variante.update(updatePayload, { where: { idVariante: currentVarId } });
          } else {
            const reusableDummy = existingVariantes.find(
              ev => !usedExistingIds.has(Number(ev.idVariante)) && isDummyOrBaseVariant(ev.nombre, p.nombre)
            );
            const nextEstado = resolveVarianteEstadoValue(v, p.estado);
            if (reusableDummy) {
              currentVarId = Number(reusableDummy.idVariante);
              usedExistingIds.add(currentVarId);
              await Variante.update(
                {
                  nombre: vNombre,
                  descripcion: vDesc,
                  precio: vPrecio,
                  imagen: vImagen ?? null,
                  estado: nextEstado,
                  idEvento: v.idEvento ? Number(v.idEvento) : null,
                  creadaPorEvento: v.creadaPorEvento || v.idEvento ? 1 : 0
                },
                { where: { idVariante: currentVarId } }
              );
            } else {
              const newVar = await Variante.create({
                idProducto: id,
                nombre: vNombre,
                descripcion: vDesc,
                precio: vPrecio,
                imagen: vImagen ?? null,
                estado: nextEstado,
                idEvento: v.idEvento ? Number(v.idEvento) : null,
                creadaPorEvento: v.creadaPorEvento || v.idEvento ? 1 : 0
              });
              currentVarId = Number(newVar.idVariante);
            }
          }
          incomingIds.push(currentVarId);

          // Sincronizar insumosModificados para esta variante
          await VarianteInsumo.destroy({ where: { idVariante: currentVarId } });
          if (Array.isArray(v.insumosModificados) && v.insumosModificados.length > 0) {
            for (const im of v.insumosModificados) {
              const accion = String(im.tipoAccion || 'AGREGAR').toUpperCase();
              if (im.idInsumo && (accion === 'QUITAR' || Number(im.cantidad) > 0)) {
                await VarianteInsumo.create({
                  idVariante: currentVarId,
                  tipoAccion: accion,
                  idInsumo: Number(im.idInsumo),
                  idInsumoReemplazado: im.idInsumoReemplazado ? Number(im.idInsumoReemplazado) : null,
                  cantidad: accion === 'QUITAR' ? 0 : Number(im.cantidad),
                  unidadMedida: im.unidadMedida || 'und',
                  observaciones: im.observaciones || null
                });
              }
            }
          }

          // Sincronizar ficha técnica dedicada para esta variante
          if (v.fichaTecnica && Array.isArray(v.fichaTecnica.detalles || v.fichaTecnica.insumos)) {
            await FichaTecnicaService.saveForVariante(id, currentVarId, {
              ...v.fichaTecnica,
              varianteNombre: vNombre,
              descripcion: v.fichaTecnica.descripcion || vDesc || null
            });
          } else if (v.fichaTecnica === null) {
            await FichaTecnicaService.deleteByVarianteId(currentVarId).catch(() => null);
          }
        }

        const toRemove = existingIds.filter(vId => !incomingIds.includes(vId));
        for (const removeId of toRemove) {
          await FichaTecnicaService.deleteByVarianteId(removeId).catch(() => null);
          const hasSales = await DetalleVentaProducto.findOne({ where: { idVariante: removeId } }).catch(() => null);
          if (!hasSales) {
            await VarianteInsumo.destroy({ where: { idVariante: removeId } }).catch(() => null);
            await Variante.destroy({ where: { idVariante: removeId } }).catch(() => null);
          } else {
            // Preservar integridad histórica en detalleventaproducto, pero desactivar para que no reaparezca en catálogo/POS
            await Variante.update({ estado: 0 }, { where: { idVariante: removeId } }).catch(() => null);
          }
        }
      } else {
        // El producto se guardó sin variantes adicionales (producto simple)
        if (existingVariantes.length > 0) {
          const keepBase =
            existingVariantes.find(ev => isDummyOrBaseVariant(ev.nombre, p.nombre)) ||
            existingVariantes[0];
          await FichaTecnicaService.deleteByVarianteId(keepBase.idVariante).catch(() => null);
          await Variante.update(
            { nombre: `${p.nombre.trim()} - base`, precio: basePrice, estado: p.estado !== undefined ? p.estado : 1 },
            { where: { idVariante: keepBase.idVariante } }
          );
          await VarianteInsumo.destroy({ where: { idVariante: keepBase.idVariante } });
          for (const remVar of existingVariantes) {
            if (Number(remVar.idVariante) === Number(keepBase.idVariante)) continue;
            await FichaTecnicaService.deleteByVarianteId(remVar.idVariante).catch(() => null);
            const hasSales = await DetalleVentaProducto.findOne({ where: { idVariante: remVar.idVariante } }).catch(() => null);
            if (!hasSales) {
              await VarianteInsumo.destroy({ where: { idVariante: remVar.idVariante } }).catch(() => null);
              await Variante.destroy({ where: { idVariante: remVar.idVariante } }).catch(() => null);
            } else {
              await Variante.update({ estado: 0 }, { where: { idVariante: remVar.idVariante } }).catch(() => null);
            }
          }
        }
      }
    } else if (precio !== undefined && precio !== null && precio !== '') {
      const nuevoPrecio = Number(precio) || 0;
      const existingVars = await Variante.findAll({ where: { idProducto: id } });
      for (const ev of existingVars) {
        const curPrecio = Number(ev.precio || 0);
        if (curPrecio <= 0 || curPrecio === prevBasePrecio || isDummyOrBaseVariant(ev.nombre, p.nombre)) {
          await Variante.update({ precio: nuevoPrecio }, { where: { idVariante: ev.idVariante } });
        }
      }
    }

    // Sincronizar items de combo si se enviaron (Ítems #97, #106)
    const comboItemsToSave = itemsCombo || (configuracionCombo && typeof configuracionCombo === 'object' ? (configuracionCombo.itemsCombo || configuracionCombo.productosAsociados) : null);
    if (comboItemsToSave !== undefined) {
      await this.syncItemsCombo(id, comboItemsToSave || []);
    }

    return this.getProductById(id);
  }

  static async toggleVarianteEstado(idProducto, idVariante, rawEstado) {
    await ensureVarianteEventoSchemaOnce();
    const varId = Number(idVariante);
    const prodId = idProducto ? Number(idProducto) : null;
    if (!Number.isFinite(varId) || varId <= 0) {
      const error = new Error('Variante inválida');
      error.statusCode = 400;
      throw error;
    }

    const v = await Variante.findByPk(varId);
    if (!v || (prodId && Number(v.idProducto) !== prodId)) {
      const error = new Error('Variante no encontrada para este producto');
      error.statusCode = 404;
      throw error;
    }

    let nextEstado;
    if (rawEstado !== undefined && rawEstado !== null) {
      nextEstado = (rawEstado === 0 || rawEstado === '0' || String(rawEstado).toLowerCase() === 'inactivo' || rawEstado === false) ? 0 : 1;
    } else {
      nextEstado = Number(v.estado ?? 1) === 1 ? 0 : 1;
    }

    v.estado = nextEstado;
    await v.save();

    return {
      idProducto: Number(v.idProducto),
      idVariante: Number(v.idVariante),
      nombre: v.nombre,
      estado: nextEstado,
      activo: nextEstado === 1,
      message: nextEstado === 1
        ? `La variante "${v.nombre}" está activa y visible en el módulo de clientes`
        : `La variante "${v.nombre}" fue inactivada y ocultada en el módulo de clientes`
    };
  }

  static async deleteProduct(id) {
    const prodId = Number(id);
    if (!Number.isFinite(prodId) || prodId <= 0) {
      const error = new Error('No se puede eliminar un registro reservado del sistema');
      error.statusCode = 400;
      throw error;
    }

    const p = await Product.findByPk(prodId);
    if (!p) {
      const error = new Error('Producto no encontrado');
      error.statusCode = 404;
      throw error;
    }

    p.eliminado = 1;
    p.fechaEliminacion = new Date();
    await p.save();

    return {
      deleted: true,
      softDeleted: true,
      id: prodId,
      nombre: p.nombre,
      message: `"${p.nombre}" se movió a la papelera de reciclaje`
    };
  }

  static async restoreProduct(id) {
    const prodId = Number(id);
    if (!Number.isFinite(prodId) || prodId <= 0) {
      const error = new Error('Registro del sistema inválido');
      error.statusCode = 400;
      throw error;
    }

    const p = await Product.findByPk(prodId);
    if (!p) {
      const error = new Error('Producto no encontrado en la papelera');
      error.statusCode = 404;
      throw error;
    }

    const duplicateActive = await Product.findOne({
      where: {
        nombre: p.nombre,
        eliminado: 0,
        idProducto: { [Op.ne]: prodId }
      }
    });
    if (duplicateActive) {
      const error = new Error(`Ya existe otro producto activo llamado "${p.nombre}". Renómbralo antes de restaurar este registro.`);
      error.statusCode = 400;
      throw error;
    }

    p.eliminado = 0;
    p.fechaEliminacion = null;
    await p.save();

    return this.getProductById(prodId);
  }

  static async hardDeleteProduct(id) {
    const prodId = Number(id);
    if (!Number.isFinite(prodId) || prodId <= 0) {
      const error = new Error('No se puede eliminar un registro reservado del sistema');
      error.statusCode = 400;
      throw error;
    }

    const t = await Product.sequelize.transaction();
    try {
      const p = await Product.findByPk(prodId, { transaction: t });
      if (!p) {
        await t.rollback();
        const error = new Error('Producto no encontrado');
        error.statusCode = 404;
        throw error;
      }

      const variantes = await Variante.findAll({ where: { idProducto: prodId }, transaction: t });
      const varianteIds = variantes.map(v => Number(v.idVariante));
      const varianteMap = new Map(variantes.map(v => [Number(v.idVariante), v.nombre]));

      // Preservar el historial de ventas reasignando detalles al placeholder técnico (idVariante=0)
      // con el nombre del producto/variante congelado en observaciones.
      if (varianteIds.length > 0) {
        const ventasRelacionadas = await DetalleVentaProducto.findAll({
          where: { idVariante: varianteIds },
          transaction: t
        });

        if (ventasRelacionadas.length > 0) {
          let zeroVariant = await Variante.findByPk(0, { transaction: t });
          if (!zeroVariant) {
            await Product.sequelize.query(
              "SET SESSION sql_mode = CONCAT(@@SESSION.sql_mode, ',NO_AUTO_VALUE_ON_ZERO')",
              { transaction: t }
            );
            await Product.sequelize.query(
              "INSERT IGNORE INTO `producto` (`idProducto`, `idCategoriaProducto`, `nombre`, `estado`, `precio`, `categoria`) VALUES (0, 0, '__SISTEMA_VARIANTE_CERO__', 0, 0, '__SISTEMA_VARIANTE_CERO__')",
              { transaction: t }
            );
            await Product.sequelize.query(
              "INSERT IGNORE INTO `variante` (`idVariante`, `idProducto`, `nombre`, `precio`, `estado`) VALUES (0, 0, '__SISTEMA_VARIANTE_CERO__', 0, 0)",
              { transaction: t }
            );
          }

          for (const det of ventasRelacionadas) {
            const vName = varianteMap.get(Number(det.idVariante)) || '';
            const snapshotLabel =
              vName && !isDummyOrBaseVariant(vName, p.nombre)
                ? `${p.nombre} (${vName})`
                : p.nombre;

            let updatedObs = det.observaciones;
            if (!updatedObs || !String(updatedObs).trim()) {
              updatedObs = snapshotLabel;
            } else if (String(updatedObs).trim().startsWith('{')) {
              try {
                const parsed = JSON.parse(updatedObs);
                if (!parsed.nombreProducto && !parsed.nombre) {
                  parsed.nombre = snapshotLabel;
                  parsed.nombreProducto = p.nombre;
                  if (vName && !isDummyOrBaseVariant(vName, p.nombre)) parsed.nombreVariante = vName;
                  updatedObs = JSON.stringify(parsed);
                }
              } catch (_) {
                // Conservar observación existente si el JSON no se pudo parsear
              }
            } else if (!String(updatedObs).toLowerCase().includes(p.nombre.toLowerCase())) {
              updatedObs = `${snapshotLabel} — ${String(updatedObs).trim()}`;
            }

            await det.update(
              { idVariante: 0, observaciones: String(updatedObs).slice(0, 255) },
              { transaction: t }
            );
          }
        }

        await VarianteInsumo.destroy({ where: { idVariante: varianteIds }, transaction: t });
      }

      // Eliminar fichas técnicas asociadas al producto o sus variantes
      const fichaWhere = varianteIds.length > 0
        ? { [Op.or]: [{ idProducto: prodId }, { idVariante: varianteIds }] }
        : { idProducto: prodId };
      const fichasProd = await FichaTecnica.findAll({ where: fichaWhere, transaction: t });
      const fichaIds = fichasProd.map(ft => ft.idFichaTecnica);
      if (fichaIds.length > 0) {
        await DetalleFichaInsumo.destroy({ where: { idFichaTecnica: fichaIds }, transaction: t });
        await FichaTecnica.destroy({ where: { idFichaTecnica: fichaIds }, transaction: t });
      }

      // Eliminar dependencias restantes del producto
      await Evento.destroy({ where: { idProducto: prodId }, transaction: t });
      await ComboProducto.destroy({
        where: { [Op.or]: [{ idCombo: prodId }, { idProducto: prodId }] },
        transaction: t
      });
      await Resena.destroy({ where: { idProducto: prodId }, transaction: t });

      if (varianteIds.length > 0) {
        await Variante.destroy({ where: { idProducto: prodId }, transaction: t });
      }

      await p.destroy({ transaction: t });
      await t.commit();
    } catch (err) {
      await t.rollback().catch(() => {});
      throw err;
    }

    const { resetAutoIncrement } = require('../../infrastructure/utils/dbUtils');
    await resetAutoIncrement('producto', 'idProducto');
    return { deleted: true, id: prodId, message: 'Producto eliminado correctamente' };
  }
}

module.exports = ProductService;
