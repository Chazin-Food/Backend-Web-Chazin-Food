const InsumoService = require('../../application/services/insumoService');

const getInsumos = async (req, res, next) => {
  try {
    const insumos = await InsumoService.getAll({
      page: req.query.page,
      limit: req.query.limit,
      search: req.query.search,
      estado: req.query.estado,
      categoria: req.query.categoria,
      esProducto: req.query.esProducto,
      tipoItem: req.query.tipoItem,
      esAdicion: req.query.esAdicion
    });
    res.json(insumos);
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

const getInsumosPapelera = async (req, res, next) => {
  try {
    const insumos = await InsumoService.getDeleted();
    res.json(insumos);
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

const getInsumoById = async (req, res, next) => {
  try {
    const insumo = await InsumoService.getById(req.params.id);
    res.json(insumo);
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

const createInsumo = async (req, res, next) => {
  try {
    const usuarioId = req.user ? (req.user.idUsuario || req.user.id) : (req.body?.usuarioId || null);
    const nuevoInsumo = await InsumoService.create({ ...req.body, usuarioId });
    res.status(201).json(nuevoInsumo);
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

const updateInsumo = async (req, res, next) => {
  try {
    const usuarioId = req.user ? (req.user.idUsuario || req.user.id) : (req.body?.usuarioId || null);
    const actualizado = await InsumoService.update(req.params.id, { ...req.body, usuarioId });
    res.json(actualizado);
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

const deleteInsumo = async (req, res, next) => {
  try {
    const usuarioId = req.user ? (req.user.idUsuario || req.user.id) : (req.body?.usuarioId || null);
    const result = await InsumoService.softDelete(req.params.id, { usuarioId });
    res.json(result);
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

const restoreInsumo = async (req, res, next) => {
  try {
    const usuarioId = req.user ? (req.user.idUsuario || req.user.id) : (req.body?.usuarioId || null);
    const result = await InsumoService.restore(req.params.id, { usuarioId });
    res.json(result);
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

const hardDeleteInsumo = async (req, res, next) => {
  try {
    const usuarioId = req.user ? (req.user.idUsuario || req.user.id) : (req.body?.usuarioId || null);
    const result = await InsumoService.hardDelete(req.params.id, { usuarioId });
    res.json(result);
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

const checkVencimientos = async (req, res, next) => {
  try {
    const inactivados = await InsumoService.checkVencimientos();
    res.json({ success: true, inactivados });
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

const deleteLoteVencido = async (req, res, next) => {
  try {
    const usuarioId = req.user ? (req.user.idUsuario || req.user.id) : (req.body?.usuarioId || null);
    const result = await InsumoService.deleteExpiredLote(req.params.id, req.params.idLote, { usuarioId });
    res.json(result);
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

const deleteLotesVencidos = async (req, res, next) => {
  try {
    const usuarioId = req.user ? (req.user.idUsuario || req.user.id) : (req.body?.usuarioId || null);
    const result = await InsumoService.deleteExpiredLotesByInsumo(req.params.id, { usuarioId });
    res.json(result);
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

const discardLotesSinFecha = async (req, res, next) => {
  try {
    const usuarioId = req.user ? (req.user.idUsuario || req.user.id) : (req.body?.usuarioId || null);
    const result = await InsumoService.discardLotesSinFecha(req.params.id, req.body || {}, { usuarioId });
    res.json(result);
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

module.exports = {
  getInsumos,
  checkVencimientos,
  getInsumosPapelera,
  getInsumoById,
  createInsumo,
  updateInsumo,
  deleteInsumo,
  restoreInsumo,
  hardDeleteInsumo,
  deleteLoteVencido,
  deleteLotesVencidos,
  discardLotesSinFecha,
};
