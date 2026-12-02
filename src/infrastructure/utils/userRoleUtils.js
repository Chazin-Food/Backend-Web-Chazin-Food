const MAX_USER_ROLES = 2;

function normalizeRoleName(value) {
  if (!value) return '';
  if (typeof value === 'object') {
    return String(value.nombre || value.rol || '').trim().toLowerCase();
  }
  return String(value).trim().toLowerCase();
}

function isAdminRoleEntry(roleOrId) {
  if (roleOrId === null || roleOrId === undefined) return false;
  if (typeof roleOrId === 'object') {
    const id = Number(roleOrId.idRol ?? roleOrId.id ?? 0);
    const nom = normalizeRoleName(roleOrId);
    return id === 1 || nom === 'administrador' || nom === 'admin';
  }
  const num = Number(roleOrId);
  if (Number.isFinite(num) && num === 1) return true;
  const nom = normalizeRoleName(roleOrId);
  return nom === 'administrador' || nom === 'admin';
}

function isClienteRoleEntry(roleOrId) {
  if (roleOrId === null || roleOrId === undefined) return false;
  if (typeof roleOrId === 'object') {
    const id = Number(roleOrId.idRol ?? roleOrId.id ?? 0);
    const nom = normalizeRoleName(roleOrId);
    return id === 4 || nom === 'cliente';
  }
  const num = Number(roleOrId);
  if (Number.isFinite(num) && num === 4) return true;
  return normalizeRoleName(roleOrId) === 'cliente';
}

function isRoleActive(role) {
  if (!role || typeof role !== 'object') return true;
  if (role.estado === undefined || role.estado === null) return true;
  if (role.estado === 0 || role.estado === '0' || role.estado === false) return false;
  const norm = String(role.estado).trim().toUpperCase();
  return norm !== 'INACTIVO' && norm !== 'FALSE';
}

/**
 * Extrae el arreglo normalizado y sin duplicados de IDs numéricos de roles solicitados.
 * Soporta `idRoles`, `roles` (IDs u objetos { idRol/id }), o fallback legado `idRol` / `rol_id`.
 * Retorna `null` si el payload no incluye ningún campo de rol.
 */
function parseRequestedRoleIds(payload = {}) {
  if (!payload || typeof payload !== 'object') return null;

  const hasMultiField =
    payload.idRoles !== undefined ||
    payload.rolesIds !== undefined ||
    Array.isArray(payload.roles);

  const hasSingleField =
    (payload.idRol !== undefined && payload.idRol !== null && payload.idRol !== '') ||
    (payload.rol_id !== undefined && payload.rol_id !== null && payload.rol_id !== '');

  if (!hasMultiField && !hasSingleField) return null;

  let rawList = [];
  if (payload.idRoles !== undefined) {
    rawList = Array.isArray(payload.idRoles) ? payload.idRoles : [payload.idRoles];
  } else if (payload.rolesIds !== undefined) {
    rawList = Array.isArray(payload.rolesIds) ? payload.rolesIds : [payload.rolesIds];
  } else if (Array.isArray(payload.roles)) {
    rawList = payload.roles;
  } else {
    rawList = [payload.idRol ?? payload.rol_id];
  }

  const seen = new Set();
  const ids = [];
  for (const item of rawList) {
    const rawId = item && typeof item === 'object' ? (item.idRol ?? item.id) : item;
    const num = Number(rawId);
    if (Number.isInteger(num) && num > 0 && !seen.has(num)) {
      seen.add(num);
      ids.push(num);
    }
  }
  return ids;
}

/**
 * Selecciona el `idRol` principal para `usuario.idRol` manteniendo retrocompatibilidad:
 * - Si contiene Administrador -> Administrador.
 * - Si combina un rol operativo/staff (ej. Cocinero, Vendedor) + Cliente -> rol operativo primero.
 * - En cualquier otro caso -> el primer rol seleccionado.
 */
function choosePrimaryRoleId(rolesList = []) {
  if (!Array.isArray(rolesList) || rolesList.length === 0) return 4;
  const adminRole = rolesList.find((r) => isAdminRoleEntry(r));
  if (adminRole) return Number(adminRole.idRol ?? adminRole.id ?? adminRole);

  const staffRole = rolesList.find((r) => !isClienteRoleEntry(r));
  if (staffRole) return Number(staffRole.idRol ?? staffRole.id ?? staffRole);

  const first = rolesList[0];
  return Number(first.idRol ?? first.id ?? first);
}

/**
 * Construye la lista normalizada de roles asignados desde una instancia Sequelize `User`
 * o un objeto plano ya formateado.
 */
function extractUserRolesList(user) {
  if (!user) return [];
  const rawList = [];

  if (Array.isArray(user.rolesAsignados) && user.rolesAsignados.length > 0) {
    rawList.push(...user.rolesAsignados);
  } else if (Array.isArray(user.roles) && user.roles.length > 0) {
    rawList.push(...user.roles);
  }

  if (user.rolInfo) {
    rawList.push(user.rolInfo);
  } else if (rawList.length === 0 && (user.idRol || user.rol)) {
    rawList.push({
      idRol: Number(user.idRol || 0) || null,
      nombre: typeof user.rol === 'object' ? user.rol?.nombre : (user.rol || 'Usuario'),
      estado: user.rolEstado !== undefined ? user.rolEstado : 1,
      permisos: Array.isArray(user.permisos) ? user.permisos : []
    });
  }

  const byId = new Map();
  const byName = new Map();

  for (const r of rawList) {
    if (!r) continue;
    const idRol = Number(r.idRol ?? r.id ?? 0);
    const nombre = typeof r === 'string' ? r : String(r.nombre || r.rol || '').trim();
    const estado = r.estado !== undefined ? r.estado : 1;
    const permisos = Array.isArray(r.permisos) ? r.permisos : [];

    if (idRol > 0) {
      if (!byId.has(idRol)) {
        byId.set(idRol, { idRol, nombre: nombre || `Rol #${idRol}`, estado, permisos });
      } else {
        const existing = byId.get(idRol);
        if (existing.permisos.length === 0 && permisos.length > 0) {
          existing.permisos = permisos;
        }
        if ((!existing.nombre || existing.nombre.startsWith('Rol #')) && nombre) {
          existing.nombre = nombre;
        }
      }
    } else if (nombre) {
      const key = nombre.toLowerCase();
      if (!byName.has(key)) {
        byName.set(key, { idRol: null, nombre, estado, permisos });
      }
    }
  }

  const merged = [...byId.values(), ...byName.values()];
  const primaryId = Number(user.idRol || 0);
  merged.sort((a, b) => {
    const aPrimary = primaryId && Number(a.idRol) === primaryId ? 0 : 1;
    const bPrimary = primaryId && Number(b.idRol) === primaryId ? 0 : 1;
    if (aPrimary !== bPrimary) return aPrimary - bPrimary;
    const aStaff = isClienteRoleEntry(a) ? 1 : 0;
    const bStaff = isClienteRoleEntry(b) ? 1 : 0;
    if (aStaff !== bStaff) return aStaff - bStaff;
    return Number(a.idRol || 999) - Number(b.idRol || 999);
  });

  return merged;
}

/**
 * Formatea roles para respuesta JSON limpia (sin exponer metadata interna de join table).
 */
function serializeUserRoles(roleEntries = []) {
  return roleEntries.map((r) => ({
    idRol: r.idRol,
    id: r.idRol,
    nombre: r.nombre,
    estado: r.estado !== undefined ? r.estado : 1
  }));
}

/**
 * Une y deduplica los nombres de permisos de todos los roles ACTIVOS asignados al usuario.
 */
function mergeActiveRolePermissions(roleEntries = []) {
  const seen = new Set();
  const result = [];
  for (const r of roleEntries) {
    if (!isRoleActive(r)) continue;
    const perms = Array.isArray(r.permisos) ? r.permisos : [];
    for (const p of perms) {
      const name = typeof p === 'string' ? p : p?.nombrePermiso;
      if (name && !seen.has(name)) {
        seen.add(name);
        result.push(name);
      }
    }
  }
  return result;
}

/**
 * Determina si el usuario tiene al menos un rol activo.
 */
function resolveEffectiveRoleEstado(roleEntries = []) {
  if (!Array.isArray(roleEntries) || roleEntries.length === 0) return 1;
  return roleEntries.some((r) => isRoleActive(r)) ? 1 : 0;
}

/**
 * Comprueba si un usuario posee alguno de los roles indicados (por nombre o idRol)
 * entre sus roles activos asignados.
 */
function userHasAnyRole(user, targets = [], { activeOnly = true } = {}) {
  if (!user) return false;
  const targetList = Array.isArray(targets) ? targets : [targets];
  if (targetList.length === 0) return false;

  const roles = extractUserRolesList(user).filter((r) => (!activeOnly || isRoleActive(r)));
  const idRoles = Array.isArray(user.idRoles) ? user.idRoles.map(Number) : [];

  return targetList.some((target) => {
    if (target === null || target === undefined) return false;
    const targetNum = typeof target === 'number' || /^\d+$/.test(String(target)) ? Number(target) : null;
    const targetName = targetNum === null ? normalizeRoleName(target) : '';

    if (targetNum !== null) {
      if (roles.some((r) => Number(r.idRol) === targetNum)) return true;
      if (idRoles.includes(targetNum)) return true;
      if (roles.length === 0 && Number(user.idRol) === targetNum) return true;
      return false;
    }

    if (roles.some((r) => normalizeRoleName(r) === targetName)) return true;
    if (roles.length === 0 && normalizeRoleName(user.rol) === targetName) return true;
    return false;
  });
}

function userHasClienteRole(user) {
  return userHasAnyRole(user, ['cliente', 4], { activeOnly: true });
}

function userHasAdminRole(user) {
  return userHasAnyRole(user, ['administrador', 'admin', 1], { activeOnly: true });
}

function userHasCocineroRole(user) {
  return userHasAnyRole(user, ['cocinero', 2], { activeOnly: true });
}

function userHasSalesStaffRole(user) {
  if (!user) return false;
  if (userHasAdminRole(user)) return true;
  if (userHasAnyRole(user, ['vendedor', 'cajero', 3], { activeOnly: true })) return true;
  const roles = extractUserRolesList(user).filter((r) => isRoleActive(r));
  return roles.some((r) => {
    const nom = normalizeRoleName(r);
    return nom.includes('admin') || nom.includes('vendedor') || nom.includes('cajero');
  });
}

function isMissingUsuarioRolTableError(err) {
  if (!err) return false;
  const code = err.original?.code || err.parent?.code || err.code || '';
  const msg = String(err.original?.sqlMessage || err.parent?.sqlMessage || err.message || '').toLowerCase();
  return (
    (code === 'ER_NO_SUCH_TABLE' || msg.includes("doesn't exist") || msg.includes('no such table')) &&
    msg.includes('usuariorol')
  );
}

let lazyTablePromise = null;

/**
 * Fallback perezoso (NO se ejecuta en el arranque del servidor):
 * únicamente si una consulta real detecta que `usuariorol` aún no existe en BD,
 * la crea de forma idempotente y realiza backfill desde `usuario.idRol`.
 */
async function ensureUsuarioRolTableOnDemand(sequelizeInstance) {
  if (!sequelizeInstance || typeof sequelizeInstance.query !== 'function') return false;
  if (lazyTablePromise) return lazyTablePromise;

  lazyTablePromise = (async () => {
    try {
      await sequelizeInstance.query(`
        CREATE TABLE IF NOT EXISTS usuariorol (
          idUsuarioRol INT NOT NULL AUTO_INCREMENT,
          idUsuario INT NOT NULL,
          idRol INT NOT NULL,
          PRIMARY KEY (idUsuarioRol),
          UNIQUE KEY uq_usuario_rol (idUsuario, idRol),
          KEY idx_usuariorol_rol (idRol)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
      `);
      await sequelizeInstance.query(`
        INSERT IGNORE INTO usuariorol (idUsuario, idRol)
        SELECT idUsuario, idRol FROM usuario WHERE idRol IS NOT NULL
      `);
      return true;
    } catch (err) {
      lazyTablePromise = null;
      console.warn('No se pudo asegurar la tabla usuariorol bajo demanda:', err.message);
      return false;
    }
  })();

  return lazyTablePromise;
}

module.exports = {
  MAX_USER_ROLES,
  normalizeRoleName,
  isAdminRoleEntry,
  isClienteRoleEntry,
  isRoleActive,
  parseRequestedRoleIds,
  choosePrimaryRoleId,
  extractUserRolesList,
  serializeUserRoles,
  mergeActiveRolePermissions,
  resolveEffectiveRoleEstado,
  userHasAnyRole,
  userHasClienteRole,
  userHasAdminRole,
  userHasCocineroRole,
  userHasSalesStaffRole,
  isMissingUsuarioRolTableError,
  ensureUsuarioRolTableOnDemand
};
