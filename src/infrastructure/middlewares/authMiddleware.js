const jwt = require('jsonwebtoken');
const UserService = require('../../application/services/userService');
const {
  getJwtSecret,
  JWT_VERIFY_OPTIONS,
  isTokenRevoked
} = require('../config/jwtConfig');
const {
  userHasAnyRole,
  userHasAdminRole,
  userHasCocineroRole
} = require('../utils/userRoleUtils');

const protect = async (req, res, next) => {
  let token;

  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
    try {
      token = req.headers.authorization.split(' ')[1];
      const decoded = jwt.verify(token, getJwtSecret(), JWT_VERIFY_OPTIONS);

      if (isTokenRevoked(token, decoded)) {
        return res.status(401).json({ message: 'No autorizado, la sesión ha sido revocada o cerrada' });
      }

      const user = await UserService.getUserById(decoded.id);

      if (!user) {
        return res.status(401).json({ message: 'No autorizado, usuario no encontrado' });
      }

      if (
        user.estado === 'INACTIVO' ||
        user.estado === 'PENDIENTE' ||
        user.estado === 0 ||
        user.estado === '0'
      ) {
        return res.status(401).json({ message: 'No autorizado, esta cuenta se encuentra inactiva o pendiente de activación' });
      }

      if (user.rolEstado === 0 || user.rolEstado === '0' || user.rolEstado === 'INACTIVO') {
        return res.status(401).json({ message: 'No autorizado, el rol asignado a esta cuenta ha sido desactivado' });
      }

      req.user = user;
      req.authToken = token;
      req.authDecoded = decoded;
      return next();
    } catch (error) {
      console.error('Error en autenticación de token:', error.message);
      return res.status(401).json({ message: 'No autorizado, token fallido' });
    }
  }

  if (!token) {
    return res.status(401).json({ message: 'No autorizado, sin token' });
  }
};

const authorize = (...roles) => {
  return (req, res, next) => {
    if (req.user) {
      const allowedRoles = roles.map(role => String(role).toLowerCase().trim());
      if (
        userHasAnyRole(req.user, allowedRoles, { activeOnly: true }) ||
        (allowedRoles.includes('administrador') && userHasAdminRole(req.user))
      ) {
        return next();
      }
      return res.status(403).json({ message: 'No tienes permisos para acceder a esta ruta' });
    }
    return res.status(403).json({ message: 'No tienes permisos para acceder a esta ruta' });
  };
};

const optionalProtect = async (req, res, next) => {
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
    try {
      const token = req.headers.authorization.split(' ')[1];
      const decoded = jwt.verify(token, getJwtSecret(), JWT_VERIFY_OPTIONS);
      if (!isTokenRevoked(token, decoded)) {
        const user = await UserService.getUserById(decoded.id);
        if (
          user &&
          user.estado !== 'INACTIVO' &&
          user.estado !== 'PENDIENTE' &&
          user.estado !== 0 &&
          user.estado !== '0' &&
          user.rolEstado !== 0 &&
          user.rolEstado !== '0' &&
          user.rolEstado !== 'INACTIVO'
        ) {
          req.user = user;
          req.authToken = token;
          req.authDecoded = decoded;
        }
      }
    } catch (e) {
      // Token inválido o expirado, continuar sin req.user
    }
  }
  return next();
};

/**
 * Helper reutilizable para comprobar privilegios granulares ("Modulo" y "Modulo:Accion").
 * - Administrador siempre tiene acceso total.
 * - Cocinero solo tiene lectura en Producción/Fichas Técnicas/Productos/Insumos y edición únicamente en Gestión de Producción.
 */
const userHasPrivilege = (user, modulos, accion = 'Ver') => {
  if (!user) return false;
  const targetModulos = Array.isArray(modulos) ? modulos : [modulos];
  const normAccion = String(accion || 'Ver');
  const capAccion = normAccion.charAt(0).toUpperCase() + normAccion.slice(1).toLowerCase();

  if (userHasAdminRole(user)) {
    return true;
  }

  // Permisos estrictos del rol Cocinero: sin escritura en Productos, Insumos ni Fichas Técnicas
  if (userHasCocineroRole(user)) {
    if (targetModulos.includes('Gestión de Producción') && (capAccion === 'Ver' || capAccion === 'Editar')) {
      return true;
    }
    const cocinaReadOnly = ['Fichas Técnicas', 'Productos', 'Insumos'];
    if (targetModulos.some(m => cocinaReadOnly.includes(m)) && capAccion === 'Ver') {
      return true;
    }
  }

  const permisos = Array.isArray(user.permisos) ? user.permisos : [];
  const permisosLower = permisos.map((p) => String(p || '').toLowerCase());

  const expandedTargets = [...targetModulos];
  if (targetModulos.includes('Gestión de Ventas') && !expandedTargets.includes('Punto de Venta')) {
    expandedTargets.push('Punto de Venta');
  }
  if (targetModulos.includes('Punto de Venta') && !expandedTargets.includes('Gestión de Ventas')) {
    expandedTargets.push('Gestión de Ventas');
  }
  if (targetModulos.includes('Empleados') && !expandedTargets.includes('Gestión de Empleados')) {
    expandedTargets.push('Gestión de Empleados');
  }
  if (targetModulos.includes('Gestión de Empleados') && !expandedTargets.includes('Empleados')) {
    expandedTargets.push('Empleados');
  }

  return expandedTargets.some((mod) => {
    const modLower = String(mod || '').toLowerCase();
    const prefixLower = `${modLower}:`;
    const hasGranular = permisosLower.some((p) => p.startsWith(prefixLower));
    const hasBase = permisosLower.includes(modLower);
    if (!hasBase && !hasGranular) return false;
    if (!hasGranular) return true;
    return permisosLower.includes(`${prefixLower}${capAccion.toLowerCase()}`);
  });
};

const requirePrivilege = (modulos, accion = 'Ver') => {
  const targetModulos = Array.isArray(modulos) ? modulos : [modulos];
  const normAccion = String(accion || 'Ver');
  const capAccion = normAccion.charAt(0).toUpperCase() + normAccion.slice(1).toLowerCase();

  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ message: 'No autorizado, debes iniciar sesión' });
    }

    if (!userHasPrivilege(req.user, targetModulos, capAccion)) {
      return res.status(403).json({
        message: `No tienes privilegios de "${capAccion}" para realizar esta acción en ${targetModulos[0]}.`
      });
    }

    return next();
  };
};

module.exports = {
  protect,
  optionalProtect,
  authorize,
  requirePrivilege,
  userHasPrivilege
};
