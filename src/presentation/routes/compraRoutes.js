const express = require('express');
const router = express.Router();
const {
  getCompras,
  getCompraById,
  createCompra,
  updateCompra,
  cancelarCompra,
  confirmarRecepcionDevolucion,
  confirmarReembolsoDevolucion
} = require('../controllers/compraController');
const { protect, authorize, requirePrivilege } = require('../../infrastructure/middlewares/authMiddleware');
const { cacheResponse } = require('../../infrastructure/utils/apiCache');

const cacheCompras = cacheResponse('compras', { ttlMs: 15000, cacheControl: 'private, no-cache' });

router.use(protect);

router.route('/')
  .get(requirePrivilege(['Gestión de Compras', 'Dashboard'], 'Ver'), cacheCompras, getCompras)
  .post(requirePrivilege('Gestión de Compras', 'Crear'), createCompra);

router.route('/:id')
  .get(requirePrivilege(['Gestión de Compras', 'Dashboard'], 'Ver'), getCompraById)
  .put(requirePrivilege('Gestión de Compras', 'Editar'), updateCompra);

// Ficha SENA 3209616: solamente el Administrador puede anular compras y confirmar devoluciones
router.put('/:id/cancelar', authorize('Administrador'), cancelarCompra);
router.put('/:id/confirmar-recepcion', authorize('Administrador'), confirmarRecepcionDevolucion);
router.put('/:id/confirmar-reembolso', authorize('Administrador'), confirmarReembolsoDevolucion);

module.exports = router;
