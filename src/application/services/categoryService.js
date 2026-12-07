const { CategoriaInsumo, Insumo } = require('../../persistence/models');
const { ensureZanahoriaInsumoRealOnce } = require('../../infrastructure/utils/dbUtils');
const { resolveInventoryItemType, isResaleCategoryName } = require('../../infrastructure/utils/unitUtils');

class CategoryService {
  static async getAllCategories() {
    await ensureZanahoriaInsumoRealOnce();
    const [categories, activeInsumos] = await Promise.all([
      CategoriaInsumo.findAll(),
      Insumo.findAll({
        where: { eliminado: 0 },
        attributes: ['idInsumo', 'idCategoriaInsumo', 'nombre', 'esProducto'],
        raw: true
      }).catch(() => [])
    ]);

    const catNameById = new Map(categories.map((cat) => [Number(cat.id), cat.nombre || '']));
    const conteoTotalMap = new Map();
    const conteoCocinaMap = new Map();

    for (const row of activeInsumos || []) {
      const catId = Number(row.idCategoriaInsumo || 0);
      if (!catId) continue;
      conteoTotalMap.set(catId, (conteoTotalMap.get(catId) || 0) + 1);
      const tipo = resolveInventoryItemType({
        ...row,
        categoria: catNameById.get(catId) || ''
      });
      if (tipo !== 'PRODUCTO_REVENTA') {
        conteoCocinaMap.set(catId, (conteoCocinaMap.get(catId) || 0) + 1);
      }
    }

    return categories.map((cat) => {
      const total = conteoTotalMap.get(Number(cat.id)) || 0;
      const cocina = conteoCocinaMap.get(Number(cat.id)) || 0;
      return {
        id: cat.id,
        idCategoriaInsumo: cat.id,
        nombre: cat.nombre,
        descripcion: cat.descripcion || '',
        icon: cat.icon || null,
        estado: cat.estado === 1 || cat.estado === 'Activo' ? 'Activo' : 'Inactivo',
        esCategoriaReventa: isResaleCategoryName(cat.nombre),
        cantidad: total,
        cantidadInsumosCocina: cocina,
        cantidadReventa: Math.max(0, total - cocina)
      };
    });
  }

  static async getCategoryById(id) {
    const cat = await CategoriaInsumo.findByPk(id);
    if (!cat) {
      const error = new Error('Categoría no encontrada');
      error.statusCode = 404;
      throw error;
    }
    const cantidad = await Insumo.count({ where: { idCategoriaInsumo: id, eliminado: 0 } });
    return {
      id: cat.id,
      idCategoriaInsumo: cat.id,
      nombre: cat.nombre,
      descripcion: cat.descripcion || '',
      icon: cat.icon || null,
      estado: cat.estado === 1 || cat.estado === 'Activo' ? 'Activo' : 'Inactivo',
      cantidad
    };
  }

  static async createCategory({ nombre, descripcion, icon, estado }) {
    const trimmedNombre = String(nombre || '').trim();
    if (!trimmedNombre) {
      const error = new Error('El nombre de la categoría es obligatorio');
      error.statusCode = 400;
      throw error;
    }

    if (!/^[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ\s]+$/.test(trimmedNombre) || trimmedNombre.length < 2) {
      const error = new Error('El nombre de la categoría solo puede contener letras y espacios (sin números ni caracteres especiales).');
      error.statusCode = 400;
      throw error;
    }

    const existing = await CategoriaInsumo.findOne({ where: { nombre: trimmedNombre } });
    if (existing) {
      const error = new Error('Ya existe una categoría con ese nombre');
      error.statusCode = 400;
      throw error;
    }

    const estadoNorm = estado !== undefined ? String(estado).toLowerCase().trim() : 'activo';
    const isInactivoCreate =
      estado === false ||
      estado === 0 ||
      estadoNorm === '0' ||
      estadoNorm === 'inactivo' ||
      estadoNorm === 'false';

    const category = await CategoriaInsumo.create({
      nombre: trimmedNombre,
      descripcion: descripcion || '',
      icon: icon || null,
      estado: isInactivoCreate ? 0 : 1
    });

    return this.getCategoryById(category.id);
  }

  static async updateCategory(id, data) {
    const cat = await CategoriaInsumo.findByPk(id);
    if (!cat) {
      const error = new Error('Categoría no encontrada');
      error.statusCode = 404;
      throw error;
    }

    const cantidadInsumos = await Insumo.count({ where: { idCategoriaInsumo: id, eliminado: 0 } });

    if (data.nombre !== undefined) {
      const trimmedNombre = String(data.nombre || '').trim();
      if (cantidadInsumos > 0 && trimmedNombre !== String(cat.nombre || '').trim()) {
        const error = new Error('No se puede editar el nombre de la categoría porque tiene insumos asociados.');
        error.statusCode = 400;
        throw error;
      }
      if (!trimmedNombre) {
        const error = new Error('El nombre de la categoría no puede estar vacío');
        error.statusCode = 400;
        throw error;
      }
      if (!/^[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ\s]+$/.test(trimmedNombre) || trimmedNombre.length < 2) {
        const error = new Error('El nombre de la categoría solo puede contener letras y espacios (sin números ni caracteres especiales).');
        error.statusCode = 400;
        throw error;
      }
      const existing = await CategoriaInsumo.findOne({ where: { nombre: trimmedNombre } });
      if (existing && existing.id !== Number(id)) {
        const error = new Error('Ya existe otra categoría con ese nombre');
        error.statusCode = 400;
        throw error;
      }
      cat.nombre = trimmedNombre;
    }
    if (data.descripcion !== undefined) cat.descripcion = data.descripcion;
    if (data.icon !== undefined) cat.icon = data.icon;
    if (data.estado !== undefined) {
      const estadoNorm = String(data.estado).toLowerCase().trim();
      const isActivo =
        data.estado === true ||
        data.estado === 1 ||
        estadoNorm === '1' ||
        estadoNorm === 'activo' ||
        estadoNorm === 'true';
      const nuevoEstado = isActivo ? 1 : 0;
      if (nuevoEstado === 0 && cantidadInsumos > 0) {
        const error = new Error('No se puede inactivar la categoría porque tiene insumos asociados.');
        error.statusCode = 400;
        throw error;
      }
      cat.estado = nuevoEstado;
    }

    await cat.save();
    return this.getCategoryById(id);
  }

  static async deleteCategory(id) {
    const cat = await CategoriaInsumo.findByPk(id);
    if (!cat) {
      const error = new Error('Categoría no encontrada');
      error.statusCode = 404;
      throw error;
    }

    const cantidadInsumos = await Insumo.count({ where: { idCategoriaInsumo: id, eliminado: 0 } });
    if (cantidadInsumos > 0) {
      const error = new Error('No se puede eliminar la categoría porque cuenta con insumos asociados');
      error.statusCode = 400;
      throw error;
    }

    // Desasociar insumos en papelera / eliminados
    await Insumo.update({ idCategoriaInsumo: null }, { where: { idCategoriaInsumo: id } });

    await cat.destroy();

    const { resequenceTableIds } = require('../../infrastructure/utils/dbUtils');
    await resequenceTableIds('categoriainsumo', 'idCategoriaInsumo', ['insumo']);

    return { message: 'Categoría eliminada exitosamente' };
  }
}

module.exports = CategoryService;
