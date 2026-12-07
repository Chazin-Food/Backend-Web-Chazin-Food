const CompraService = require('../../application/services/compraService');

const getCompras = async (req, res, next) => {
  try {
    const compras = await CompraService.getAll({
      page: req.query.page,
      limit: req.query.limit,
      search: req.query.search,
      estado: req.query.estado,
      tipoCompra: req.query.tipoCompra
    });
    res.json(compras);
  } catch (error) {
    next(error);
  }
};

const getCompraById = async (req, res, next) => {
  try {
    const compra = await CompraService.getById(req.params.id);
    res.json(compra);
  } catch (error) {
    next(error);
  }
};

const createCompra = async (req, res, next) => {
  try {
    const usuarioId = req.user ? (req.user.idUsuario || req.user.id || req.user._id) : (req.body.usuarioId || null);
    const compra = await CompraService.create({
      ...req.body,
      usuarioId
    });
    res.status(201).json(compra);
  } catch (error) {
    next(error);
  }
};

const updateCompra = async (req, res, next) => {
  try {
    const usuarioId = req.user ? (req.user.idUsuario || req.user.id || req.user._id) : (req.body.usuarioId || null);
    const compra = await CompraService.update(req.params.id, {
      ...req.body,
      usuarioId
    });
    res.json(compra);
  } catch (error) {
    next(error);
  }
};

const updateEstadoCompra = async (req, res, next) => {
  try {
    const usuarioId = req.user ? (req.user.idUsuario || req.user.id || req.user._id) : (req.body.usuarioId || null);
    const compra = await CompraService.updateEstado(req.params.id, req.body.estado, { usuarioId });
    res.json(compra);
  } catch (error) {
    next(error);
  }
};

const cancelarCompra = async (req, res, next) => {
  try {
    const usuarioId = req.user ? (req.user.idUsuario || req.user.id || req.user._id) : (req.body.usuarioId || null);
    const motivo = req.body.motivo || req.body.motivoCancelacion || 'Cancelada por el usuario';
    const detallesCancelacion = req.body.detallesCancelacion || null;
    // cantidadesAjuste: array de { idInsumo, cantidadCancelada } para ajuste parcial de stock
    const cantidadesAjuste = req.body.cantidadesAjuste || null;
    const fechaCancelacion = req.body.fechaCancelacion || null;
    const tipoCompensacion = req.body.tipoCompensacion || 'DEVOLUCION_DINERO';
    const compra = await CompraService.cancelar(req.params.id, {
      motivo,
      detallesCancelacion,
      cantidadesAjuste,
      usuarioId,
      fechaCancelacion,
      tipoCompensacion
    });
    res.json(compra);
  } catch (error) {
    next(error);
  }
};

const confirmarRecepcionDevolucion = async (req, res, next) => {
  try {
    const usuarioId = req.user ? (req.user.idUsuario || req.user.id || req.user._id) : (req.body.usuarioId || null);
    const compra = await CompraService.confirmarRecepcionDevolucion(req.params.id, {
      usuarioId,
      observaciones: req.body?.observaciones
    });
    res.json(compra);
  } catch (error) {
    next(error);
  }
};

const confirmarReembolsoDevolucion = async (req, res, next) => {
  try {
    const usuarioId = req.user ? (req.user.idUsuario || req.user.id || req.user._id) : (req.body.usuarioId || null);
    const compra = await CompraService.confirmarReembolsoDevolucion(req.params.id, {
      usuarioId,
      metodoReembolso: req.body?.metodoReembolso,
      referencia: req.body?.referencia
    });
    res.json(compra);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getCompras,
  getCompraById,
  createCompra,
  updateCompra,
  updateEstadoCompra,
  cancelarCompra,
  confirmarRecepcionDevolucion,
  confirmarReembolsoDevolucion
};
