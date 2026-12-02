const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { Op } = require('sequelize');
const { sequelize, User, Role, Cliente, Permiso, UsuarioRol } = require('../../persistence/models');
const { sanitizeTelefono, sanitizeDocumento, cleanNameAndLastName, formatNombreCompleto, isValidEmailStrict, isValidPersonName } = require('../../infrastructure/utils/validationUtils');
const EmailService = require('./emailService');
const { revokeAllUserTokens } = require('../../infrastructure/config/jwtConfig');
const { parsePaginationParams, buildPaginatedResponse } = require('../../infrastructure/utils/paginationUtils');
const {
  MAX_USER_ROLES,
  isAdminRoleEntry,
  isClienteRoleEntry,
  isRoleActive,
  parseRequestedRoleIds,
  choosePrimaryRoleId,
  extractUserRolesList,
  serializeUserRoles,
  mergeActiveRolePermissions,
  resolveEffectiveRoleEstado,
  isMissingUsuarioRolTableError,
  ensureUsuarioRolTableOnDemand
} = require('../../infrastructure/utils/userRoleUtils');

async function runWithUsuarioRolFallback(operation, fallbackValue = null) {
  if (!UsuarioRol) return fallbackValue;
  try {
    return await operation();
  } catch (err) {
    if (isMissingUsuarioRolTableError(err)) {
      const created = await ensureUsuarioRolTableOnDemand(sequelize);
      if (created) {
        try {
          return await operation();
        } catch (retryErr) {
          console.warn('Reintento de consulta usuariorol falló:', retryErr.message);
        }
      }
      return fallbackValue;
    }
    throw err;
  }
}

async function fetchRolesByIds(roleIds = [], includePermisos = false) {
  const cleanIds = [...new Set(roleIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (cleanIds.length === 0 || !Role) return [];

  const includeOpts = includePermisos && Permiso
    ? [{ model: Permiso, as: 'permisos', through: { attributes: [] } }]
    : [];

  if (typeof Role.findAll === 'function') {
    const rows = await Role.findAll({
      where: { idRol: { [Op.in]: cleanIds } },
      ...(includeOpts.length > 0 ? { include: includeOpts } : {})
    });
    if (Array.isArray(rows)) {
      const byId = new Map(rows.map((r) => [Number(r.idRol), r]));
      return cleanIds.map((rid) => byId.get(rid)).filter(Boolean);
    }
  }

  if (typeof Role.findByPk === 'function') {
    const resolved = await Promise.all(
      cleanIds.map((rid) =>
        Role.findByPk(rid, includeOpts.length > 0 ? { include: includeOpts } : undefined).catch(() => null)
      )
    );
    return resolved.filter(Boolean);
  }

  return [];
}

async function loadAssignedRoleIdsMap(userIds = []) {
  const map = new Map();
  const cleanUserIds = [...new Set(userIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (cleanUserIds.length === 0 || !UsuarioRol || typeof UsuarioRol.findAll !== 'function') {
    return map;
  }

  let rows = [];
  try {
    rows = await runWithUsuarioRolFallback(
      () => UsuarioRol.findAll({ where: { idUsuario: { [Op.in]: cleanUserIds } }, raw: true }),
      []
    );
  } catch (err) {
    console.warn('No se pudieron consultar roles adicionales en usuariorol (usando idRol principal):', err.message);
    rows = [];
  }

  if (Array.isArray(rows)) {
    for (const row of rows) {
      const uid = Number(row.idUsuario);
      const rid = Number(row.idRol);
      if (!uid || !rid) continue;
      if (!map.has(uid)) map.set(uid, []);
      const list = map.get(uid);
      if (!list.includes(rid)) list.push(rid);
    }
  }
  return map;
}

async function syncUserRolesTable(idUsuario, roleIds = []) {
  const uid = Number(idUsuario);
  const cleanIds = [...new Set(roleIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!uid || cleanIds.length === 0 || !UsuarioRol) return;

  await runWithUsuarioRolFallback(async () => {
    if (typeof UsuarioRol.destroy === 'function') {
      await UsuarioRol.destroy({ where: { idUsuario: uid } });
    }
    if (typeof UsuarioRol.bulkCreate === 'function') {
      await UsuarioRol.bulkCreate(
        cleanIds.map((idRol) => ({ idUsuario: uid, idRol })),
        { ignoreDuplicates: true }
      );
    } else if (typeof UsuarioRol.create === 'function') {
      for (const idRol of cleanIds) {
        await UsuarioRol.create({ idUsuario: uid, idRol });
      }
    }
  }, null);
}

async function validateAndResolveRolesAssignment(roleIds, { targetIsAdmin = false, allowAdmin = false } = {}) {
  if (!Array.isArray(roleIds) || roleIds.length === 0) {
    const error = new Error('Debes asignar al menos un rol al usuario.');
    error.statusCode = 400;
    throw error;
  }

  if (roleIds.length > MAX_USER_ROLES) {
    const error = new Error(`Solo se pueden asignar máximo ${MAX_USER_ROLES} roles por usuario (por ejemplo, Cocinero + Cliente o Vendedor + Cliente).`);
    error.statusCode = 400;
    throw error;
  }

  for (const rid of roleIds) {
    const isAdmin = await isProtectedAdminRole(rid);
    if (isAdmin && !allowAdmin && !targetIsAdmin) {
      const error = new Error('No está permitido asignar el rol Administrador a otros usuarios.');
      error.statusCode = 403;
      throw error;
    }
  }

  const foundRoles = await fetchRolesByIds(roleIds, false);
  const roleMap = new Map(foundRoles.map((r) => [Number(r.idRol), r]));

  if (foundRoles.length > 0 && roleMap.size < roleIds.length) {
    const missing = roleIds.filter((rid) => !roleMap.has(rid));
    const error = new Error(`Uno o más roles seleccionados no existen en el sistema (ID: ${missing.join(', ')}).`);
    error.statusCode = 400;
    throw error;
  }

  const resolvedEntries = roleIds.map((rid) => roleMap.get(rid) || { idRol: rid, nombre: '', estado: 1 });

  for (const entry of resolvedEntries) {
    if (isAdminRoleEntry(entry) && !allowAdmin && !targetIsAdmin) {
      const error = new Error('No está permitido asignar el rol Administrador a otros usuarios.');
      error.statusCode = 403;
      throw error;
    }
    if (!isRoleActive(entry) && !targetIsAdmin) {
      const error = new Error(`El rol "${entry.nombre || entry.idRol}" está inactivo y no puede ser asignado.`);
      error.statusCode = 400;
      throw error;
    }
  }

  const primaryRolId = choosePrimaryRoleId(resolvedEntries);
  const orderedIds = [
    primaryRolId,
    ...roleIds.filter((rid) => Number(rid) !== Number(primaryRolId))
  ];
  const includesCliente = resolvedEntries.some((entry) => isClienteRoleEntry(entry));

  return {
    primaryRolId,
    roleIds: orderedIds,
    roles: resolvedEntries,
    includesCliente
  };
}

function getCleanDireccion(raw) {
  if (!raw) return '';
  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try {
      const obj = JSON.parse(raw);
      return obj.direccion !== undefined ? obj.direccion : raw;
    } catch (e) {
      return raw;
    }
  }
  return raw;
}

function isProtectedAdminRoleId(roleId) {
  return Number(roleId) === 1;
}

async function isProtectedAdminRole(roleId) {
  if (isProtectedAdminRoleId(roleId)) return true;
  const numId = Number(roleId);
  if (!Number.isFinite(numId) || numId <= 0 || !Role || typeof Role.findByPk !== 'function') return false;
  try {
    const role = await Role.findByPk(numId);
    const nom = String(role?.nombre || '').trim().toLowerCase();
    return nom === 'administrador' || nom === 'admin';
  } catch {
    return false;
  }
}

function isInactiveEstadoValue(estado) {
  if (estado === undefined || estado === null || estado === '') return false;
  const norm = String(estado).trim().toUpperCase();
  return norm === 'INACTIVO' || norm === '0' || norm === 'FALSE';
}

class UserService {
  static async loadUserRolesEntries(user, { includePermisos = false } = {}) {
    if (!user) return [];
    const uid = Number(user.idUsuario || user.id || 0);
    const assignedMap = uid ? await loadAssignedRoleIdsMap([uid]) : new Map();
    const extraIds = (assignedMap.get(uid) || []).filter((rid) => Number(rid) !== Number(user.idRol));

    let extraRoles = [];
    if (extraIds.length > 0) {
      extraRoles = await fetchRolesByIds(extraIds, includePermisos);
    }

    const combined = {
      idRol: user.idRol,
      rol: user.rol,
      rolInfo: user.rolInfo,
      rolesAsignados: [
        ...(user.rolInfo ? [user.rolInfo] : []),
        ...extraRoles
      ]
    };
    return extractUserRolesList(combined);
  }

  static async syncUserRoles(idUsuario, roleIds) {
    return syncUserRolesTable(idUsuario, roleIds);
  }

  static async getAllUsers(filterObj = {}) {
    const { isPaginated, page, limit, offset } = parsePaginationParams(filterObj, { defaultLimit: 5, maxLimit: 100 });
    const where = {};
    const andClauses = [];

    if (filterObj.estado && filterObj.estado !== 'Todos') {
      const eNorm = String(filterObj.estado).toLowerCase().trim();
      if (eNorm === 'activo' || eNorm === '1') {
        andClauses.push({ estado: { [Op.in]: ['ACTIVO', 'Activo', '1', 1] } });
      } else if (eNorm === 'inactivo' || eNorm === '0') {
        andClauses.push({ estado: { [Op.in]: ['INACTIVO', 'Inactivo', '0', 0] } });
      }
    }

    if (filterObj.rol && filterObj.rol !== 'Todos') {
      const rVal = String(filterObj.rol).trim();
      let matchingRoleIds = [];
      if (/^\d+$/.test(rVal)) {
        matchingRoleIds = [Number(rVal)];
      } else if (Role && typeof Role.findAll === 'function') {
        const matchedRoles = await Role.findAll({
          where: { nombre: { [Op.like]: `%${rVal}%` } },
          attributes: ['idRol']
        }).catch(() => []);
        matchingRoleIds = matchedRoles.map((r) => Number(r.idRol)).filter(Boolean);
      }

      let matchingSecondaryUserIds = [];
      if (matchingRoleIds.length > 0 && UsuarioRol && typeof UsuarioRol.findAll === 'function') {
        const pivotRows = await runWithUsuarioRolFallback(
          () => UsuarioRol.findAll({ where: { idRol: { [Op.in]: matchingRoleIds } }, raw: true }),
          []
        );
        matchingSecondaryUserIds = [...new Set((pivotRows || []).map((p) => Number(p.idUsuario)).filter(Boolean))];
      }

      const roleOrClauses = /^\d+$/.test(rVal)
        ? [{ idRol: Number(rVal) }]
        : [{ '$rolInfo.nombre$': { [Op.like]: `%${rVal}%` } }];

      if (matchingSecondaryUserIds.length > 0) {
        roleOrClauses.push({ idUsuario: { [Op.in]: matchingSecondaryUserIds } });
      }

      andClauses.push(roleOrClauses.length === 1 ? roleOrClauses[0] : { [Op.or]: roleOrClauses });
    }

    if (filterObj.search && String(filterObj.search).trim()) {
      const q = String(filterObj.search).trim();
      const digits = q.replace(/\D/g, '');
      const searchOr = [
        { nombre: { [Op.like]: `%${q}%` } },
        { apellidos: { [Op.like]: `%${q}%` } },
        { email: { [Op.like]: `%${q}%` } },
        { numeroDocumento: { [Op.like]: `%${q}%` } },
        { telefono: { [Op.like]: `%${q}%` } },
        { '$rolInfo.nombre$': { [Op.like]: `%${q}%` } }
      ];
      if (Role && typeof Role.findAll === 'function' && UsuarioRol && typeof UsuarioRol.findAll === 'function') {
        const matchedRoles = await Role.findAll({
          where: { nombre: { [Op.like]: `%${q}%` } },
          attributes: ['idRol']
        }).catch(() => []);
        const matchedRoleIds = matchedRoles.map((r) => Number(r.idRol)).filter(Boolean);
        if (matchedRoleIds.length > 0) {
          const pivotRows = await runWithUsuarioRolFallback(
            () => UsuarioRol.findAll({ where: { idRol: { [Op.in]: matchedRoleIds } }, raw: true }),
            []
          );
          const pivotUids = [...new Set((pivotRows || []).map((p) => Number(p.idUsuario)).filter(Boolean))];
          if (pivotUids.length > 0) {
            searchOr.push({ idUsuario: { [Op.in]: pivotUids } });
          }
        }
      }
      if (digits && /^\d+$/.test(digits)) {
        searchOr.push({ idUsuario: Number(digits) });
      }
      andClauses.push({ [Op.or]: searchOr });
    }

    if (andClauses.length > 0) {
      where[Op.and] = andClauses;
    }

    const queryOptions = {
      where,
      include: [{ model: Role, as: 'rolInfo' }, { model: Cliente, as: 'clienteInfo' }],
      order: [['fechaRegistro', 'DESC']],
      subQuery: false
    };

    const hydrateRows = async (rawUsers) => {
      const list = Array.isArray(rawUsers) ? rawUsers : [];
      if (list.length === 0) return [];

      const userIds = list.map((u) => Number(u.idUsuario)).filter(Boolean);
      const assignedMap = await loadAssignedRoleIdsMap(userIds);
      const allExtraRoleIds = new Set();
      for (const u of list) {
        const assigned = assignedMap.get(Number(u.idUsuario)) || [];
        for (const rid of assigned) {
          if (Number(rid) !== Number(u.idRol)) allExtraRoleIds.add(Number(rid));
        }
      }
      const extraRolesList = allExtraRoleIds.size > 0 ? await fetchRolesByIds([...allExtraRoleIds], false) : [];
      const extraRolesById = new Map(extraRolesList.map((r) => [Number(r.idRol), r]));

      return list.map((user) => {
        const { nombre: cleanNom, apellidos: cleanApe } = cleanNameAndLastName(user.nombre, user.apellidos);
        const cleanTel = sanitizeTelefono(user.telefono);
        const docVal = (user.numeroDocumento && String(user.numeroDocumento).trim().length >= 6) ? String(user.numeroDocumento).trim() : '';

        const assignedIds = assignedMap.get(Number(user.idUsuario)) || [];
        const assignedRoleObjects = [];
        if (user.rolInfo) assignedRoleObjects.push(user.rolInfo);
        for (const rid of assignedIds) {
          if (Number(rid) !== Number(user.idRol) && extraRolesById.has(Number(rid))) {
            assignedRoleObjects.push(extraRolesById.get(Number(rid)));
          }
        }
        const roleEntries = extractUserRolesList({
          idRol: user.idRol,
          rol: user.rolInfo ? user.rolInfo.nombre : 'Usuario',
          rolInfo: user.rolInfo,
          rolesAsignados: assignedRoleObjects
        });
        const rolesSerialized = serializeUserRoles(roleEntries);
        const idRoles = roleEntries.map((r) => Number(r.idRol)).filter(Boolean);
        const rolesNombres = roleEntries.map((r) => r.nombre).filter(Boolean);

        return {
          _id: user.idUsuario,
          id: user.idUsuario,
          idUsuario: user.idUsuario,
          nombre: cleanNom,
          apellidos: cleanApe,
          apellido: cleanApe,
          tipoDocumento: user.tipoDocumento || 'C.C.',
          numeroDocumento: docVal,
          documento: docVal,
          telefono: cleanTel,
          email: user.email,
          correo: user.email,
          idRol: user.idRol,
          rol: user.rolInfo ? user.rolInfo.nombre : (rolesNombres[0] || 'Usuario'),
          idRoles: idRoles.length > 0 ? idRoles : [Number(user.idRol)].filter(Boolean),
          roles: rolesSerialized,
          rolesNombres,
          tieneRolCliente: roleEntries.some((r) => isClienteRoleEntry(r) && isRoleActive(r)),
          estado: user.estado,
          direccion: getCleanDireccion(user.clienteInfo ? user.clienteInfo.direccion : ''),
          fechaRegistro: user.fechaRegistro
        };
      });
    };

    if (isPaginated) {
      const { count, rows } = await User.findAndCountAll({
        ...queryOptions,
        limit,
        offset,
        distinct: true
      });
      const hydrated = await hydrateRows(rows);
      return buildPaginatedResponse(hydrated, count, page, limit);
    }

    const users = await User.findAll(queryOptions);
    return hydrateRows(users);
  }

  static async getUserById(id) {
    const user = await User.findByPk(id, {
      include: [
        { model: Role, as: 'rolInfo', include: [{ model: Permiso, as: 'permisos', through: { attributes: [] } }] },
        { model: Cliente, as: 'clienteInfo' }
      ]
    });

    if (!user) {
      const error = new Error('Usuario no encontrado');
      error.statusCode = 404;
      throw error;
    }

    const { nombre: cleanNom, apellidos: cleanApe } = cleanNameAndLastName(user.nombre, user.apellidos);
    const cleanTel = sanitizeTelefono(user.telefono);
    const docVal = (user.numeroDocumento && String(user.numeroDocumento).trim().length >= 6) ? String(user.numeroDocumento).trim() : '';

    const roleEntries = await this.loadUserRolesEntries(user, { includePermisos: true });
    const rolesSerialized = serializeUserRoles(roleEntries);
    const idRoles = roleEntries.map((r) => Number(r.idRol)).filter(Boolean);
    const rolesNombres = roleEntries.map((r) => r.nombre).filter(Boolean);
    const permisos = mergeActiveRolePermissions(roleEntries);
    const rolEstado = resolveEffectiveRoleEstado(roleEntries);

    let metaFoto = null;
    if (user.clienteInfo?.direccion && user.clienteInfo.direccion.trim().startsWith('{')) {
      try {
        const meta = JSON.parse(user.clienteInfo.direccion);
        metaFoto = meta.foto || meta.avatar || null;
      } catch (e) {}
    }
    const finalFoto = user.foto || metaFoto || null;

    return {
      _id: user.idUsuario,
      id: user.idUsuario,
      idUsuario: user.idUsuario,
      nombre: cleanNom,
      apellidos: cleanApe,
      apellido: cleanApe,
      tipoDocumento: user.tipoDocumento || 'C.C.',
      numeroDocumento: docVal,
      documento: docVal,
      telefono: cleanTel,
      email: user.email,
      correo: user.email,
      idRol: user.idRol,
      rol: user.rolInfo ? user.rolInfo.nombre : (rolesNombres[0] || 'Usuario'),
      rolEstado,
      idRoles: idRoles.length > 0 ? idRoles : [Number(user.idRol)].filter(Boolean),
      roles: rolesSerialized,
      rolesNombres,
      tieneRolCliente: roleEntries.some((r) => isClienteRoleEntry(r) && isRoleActive(r)),
      permisos,
      estado: user.estado,
      direccion: getCleanDireccion(user.clienteInfo ? user.clienteInfo.direccion : ''),
      foto: finalFoto,
      avatar: finalFoto,
      fechaRegistro: user.fechaRegistro
    };
  }

  static async createUser(userData) {
    const { nombre, apellidos, apellido, email, correo, contrasena, contraseña, password, tipoDocumento, documento, numeroDocumento, telefono, direccion, estado } = userData;
    const finalEmail = (email || correo || '').trim().toLowerCase();
    const finalPassword = contrasena || contraseña || password || crypto.randomBytes(12).toString('hex');
    const rawApellido = apellidos || apellido || '';
    const { nombre: cleanNom, apellidos: cleanApe } = cleanNameAndLastName(nombre, rawApellido);
    const cleanTel = sanitizeTelefono(telefono);
    const targetTipoDoc = tipoDocumento || 'C.C.';
    const cleanDoc = sanitizeDocumento(documento || numeroDocumento || '', targetTipoDoc);

    const parsedRoleIds = parseRequestedRoleIds(userData);
    const requestedRoleIds = parsedRoleIds !== null ? parsedRoleIds : [4];
    const resolvedRoles = await validateAndResolveRolesAssignment(requestedRoleIds, { targetIsAdmin: false });
    const finalRolId = resolvedRoles.primaryRolId;

    if (!cleanNom || !finalEmail) {
      const error = new Error('Nombre y correo son requeridos');
      error.statusCode = 400;
      throw error;
    }

    if (!isValidPersonName(cleanNom) || (cleanApe && !isValidPersonName(cleanApe))) {
      const error = new Error('El nombre y los apellidos no pueden contener números ni el símbolo @');
      error.statusCode = 400;
      throw error;
    }

    if (!isValidEmailStrict(finalEmail)) {
      const error = new Error('El correo electrónico debe incluir @ y un dominio válido (ej: usuario@dominio.com)');
      error.statusCode = 400;
      throw error;
    }

    // 1. Email Uniqueness Validation
    const existing = await User.findOne({ where: { email: finalEmail } });
    if (existing) {
      const error = new Error('El usuario ya existe con este correo');
      error.statusCode = 400;
      throw error;
    }

    // 2. Document Uniqueness Validation (nombres homónimos permitidos)
    if (cleanDoc) {
      const existingDoc = await User.findOne({
        where: {
          numeroDocumento: cleanDoc
        }
      });
      if (existingDoc) {
        const error = new Error(`Ya existe un usuario registrado con el número de documento "${cleanDoc}"`);
        error.statusCode = 400;
        throw error;
      }
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(finalPassword, salt);

    const user = await User.create({
      nombre: cleanNom,
      apellidos: cleanApe,
      tipoDocumento: targetTipoDoc,
      numeroDocumento: cleanDoc || null,
      telefono: cleanTel,
      email: finalEmail,
      contrasena: hashedPassword,
      idRol: finalRolId,
      estado: estado || 'ACTIVO',
      fechaRegistro: new Date()
    });

    await syncUserRolesTable(user.idUsuario, resolvedRoles.roleIds);

    const cleanCreatedDir = direccion ? getCleanDireccion(direccion) : '';
    if (direccion || resolvedRoles.includesCliente) {
      const metaStr = JSON.stringify({
        direccion: cleanCreatedDir,
        tipo: 'Nuevo',
        descuentoPorcentaje: 0,
        nombre: cleanNom,
        apellidos: cleanApe,
        email: finalEmail,
        telefono: cleanTel
      });
      await Cliente.create({
        idUsuario: user.idUsuario,
        direccion: metaStr
      });
    }

    // Send welcome email if requested (sin contraseña en texto plano)
    if (userData.enviarCorreoBienvenida || userData.notificarEmail) {
      const userPlain = typeof user.toJSON === 'function' ? user.toJSON() : { ...user };
      EmailService.sendWelcomeEmail({
        email: user.email,
        nombre: user.nombre,
        apellidos: user.apellidos,
        usuario: { ...userPlain, direccion: cleanCreatedDir }
      }).catch(err => console.error('Background welcome email error:', err.message));
    }

    return this.getUserById(user.idUsuario);
  }

  static async updateUser(id, userData, actorUser = null) {
    const user = await User.findByPk(id);
    if (!user) {
      const error = new Error('Usuario no encontrado');
      error.statusCode = 404;
      throw error;
    }

    const targetIsAdmin = await isProtectedAdminRole(user.idRol);
    const actorId = actorUser ? Number(actorUser.id || actorUser.idUsuario || 0) : null;
    const isSelfUpdate = actorId !== null && actorId === Number(user.idUsuario);

    if (targetIsAdmin && actorUser && !isSelfUpdate) {
      const error = new Error('La cuenta Administrador principal está protegida y no puede ser editada por terceros desde Gestión de Usuarios.');
      error.statusCode = 403;
      throw error;
    }

    // Capturar roles previos reales (tabla usuariorol + idRol)
    const prevAssignedMap = await loadAssignedRoleIdsMap([user.idUsuario]);
    const prevRoleIds = [...new Set([
      ...(prevAssignedMap.get(Number(user.idUsuario)) || []),
      Number(user.idRol)
    ].filter((n) => Number.isInteger(n) && n > 0))];

    const requestedRoleIds = parseRequestedRoleIds(userData);
    let resolvedRolesUpdate = null;

    if (requestedRoleIds !== null) {
      if (targetIsAdmin) {
        const requestedDiffersFromAdmin =
          requestedRoleIds.length !== 1 || Number(requestedRoleIds[0]) !== Number(user.idRol);
        if (requestedDiffersFromAdmin) {
          const error = new Error('No está permitido cambiar el rol de la cuenta Administrador del sistema.');
          error.statusCode = 403;
          throw error;
        }
      } else {
        resolvedRolesUpdate = await validateAndResolveRolesAssignment(requestedRoleIds, { targetIsAdmin: false });
      }
    }

    if (targetIsAdmin && isInactiveEstadoValue(userData.estado)) {
      const error = new Error('No está permitido inactivar la cuenta Administrador del sistema.');
      error.statusCode = 403;
      throw error;
    }

    // Capturar snapshot exacto ANTES de aplicar cambios para notificar SOLO los campos realmente modificados
    const existingCliente = await Cliente.findOne({ where: { idUsuario: id } }).catch(() => null);
    const prevRoleSig = [...prevRoleIds].sort((a, b) => a - b).join(',');
    const prevSnapshot = {
      nombre: String(user.nombre || '').trim(),
      apellidos: String(user.apellidos || '').trim(),
      email: String(user.email || '').trim().toLowerCase(),
      tipoDocumento: String(user.tipoDocumento || '').trim(),
      numeroDocumento: String(user.numeroDocumento || '').trim(),
      telefono: String(user.telefono || '').trim(),
      idRol: Number(user.idRol),
      roleSig: prevRoleSig,
      estado: String(user.estado || '').trim().toUpperCase(),
      foto: String(user.foto || '').trim(),
      direccion: existingCliente ? getCleanDireccion(existingCliente.direccion || '') : ''
    };

    const { nombre, apellidos, apellido, email, correo, contrasena, contraseña, password, tipoDocumento, documento, numeroDocumento, telefono, direccion, estado, foto, avatar } = userData;

    // 1. Name format validation (nombres homónimos permitidos)
    if (nombre !== undefined || apellidos !== undefined || apellido !== undefined) {
      const rawNom = nombre !== undefined ? nombre : user.nombre;
      const rawApe = (apellidos !== undefined || apellido !== undefined) ? (apellidos || apellido || '') : user.apellidos;
      const { nombre: cleanNom, apellidos: cleanApe } = cleanNameAndLastName(rawNom, rawApe);
      if (!isValidPersonName(cleanNom) || (cleanApe && !isValidPersonName(cleanApe))) {
        const error = new Error('El nombre y los apellidos no pueden contener números ni el símbolo @');
        error.statusCode = 400;
        throw error;
      }
      user.nombre = cleanNom;
      user.apellidos = cleanApe;
    }

    // 2. Email & Uniqueness Check (ignoring current user)
    const finalEmail = (email || correo || '').trim().toLowerCase();
    if (finalEmail && finalEmail !== (user.email || '').toLowerCase()) {
      if (!isValidEmailStrict(finalEmail)) {
        const error = new Error('El correo electrónico debe incluir @ y un dominio válido (ej: usuario@dominio.com)');
        error.statusCode = 400;
        throw error;
      }
      const existingEmail = await User.findOne({
        where: {
          email: finalEmail,
          idUsuario: { [Op.ne]: id }
        }
      });
      if (existingEmail) {
        const error = new Error('Ya existe un usuario registrado con este correo electrónico');
        error.statusCode = 400;
        throw error;
      }
      user.email = finalEmail;
    }

    // 3. Document Type & Number Uniqueness Check (ignoring current user)
    if (tipoDocumento !== undefined) user.tipoDocumento = tipoDocumento;
    const rawDoc = documento !== undefined ? documento : (numeroDocumento !== undefined ? numeroDocumento : undefined);
    if (rawDoc !== undefined) {
      const targetTipoDoc = user.tipoDocumento || 'C.C.';
      const cleanDoc = sanitizeDocumento(rawDoc, targetTipoDoc);
      const currentDoc = String(user.numeroDocumento || '');
      if (cleanDoc && cleanDoc !== currentDoc) {
        const existingDoc = await User.findOne({
          where: {
            idUsuario: { [Op.ne]: id },
            numeroDocumento: cleanDoc
          }
        });
        if (existingDoc) {
          const error = new Error(`Ya existe un usuario registrado con el número de documento "${cleanDoc}"`);
          error.statusCode = 400;
          throw error;
        }
      }
      user.numeroDocumento = cleanDoc;
    }

    const prevEstado = user.estado;
    if (telefono !== undefined) user.telefono = sanitizeTelefono(telefono);
    if (resolvedRolesUpdate) {
      user.idRol = resolvedRolesUpdate.primaryRolId;
    }
    if (estado) user.estado = estado;
    if (foto !== undefined || avatar !== undefined) {
      user.foto = foto !== undefined ? foto : (avatar !== undefined ? avatar : null);
    }

    let passwordUpdated = false;
    if (contrasena || contraseña || password) {
      const rawNewPass = String(contrasena || contraseña || password);
      if (rawNewPass.length < 6) {
        const error = new Error('La contraseña debe tener al menos 6 caracteres');
        error.statusCode = 400;
        throw error;
      }
      const salt = await bcrypt.genSalt(10);
      user.contrasena = await bcrypt.hash(rawNewPass, salt);
      passwordUpdated = true;
    }

    await user.save();

    const nextRoleIds = resolvedRolesUpdate ? resolvedRolesUpdate.roleIds : prevRoleIds;
    if (resolvedRolesUpdate) {
      await syncUserRolesTable(user.idUsuario, resolvedRolesUpdate.roleIds);
    }

    const nextRoleSig = [...nextRoleIds].sort((a, b) => a - b).join(',');
    const rolesChanged = nextRoleSig !== prevSnapshot.roleSig;
    const hasClienteRoleAfter = resolvedRolesUpdate
      ? resolvedRolesUpdate.includesCliente
      : (nextRoleIds.includes(4) || Number(user.idRol) === 4);

    if (passwordUpdated || rolesChanged || String(user.estado || '').toUpperCase() !== String(prevEstado || '').toUpperCase()) {
      revokeAllUserTokens(id);
    }

    let currentDireccion = prevSnapshot.direccion;
    if (passwordUpdated || direccion !== undefined || foto !== undefined || avatar !== undefined || (hasClienteRoleAfter && !existingCliente)) {
      const cleanDir = direccion !== undefined ? getCleanDireccion(direccion) : undefined;
      if (cleanDir !== undefined) currentDireccion = cleanDir;
      let cliente = existingCliente;
      if (cliente) {
        let meta = {};
        if (cliente.direccion && cliente.direccion.trim().startsWith('{')) {
          try { meta = JSON.parse(cliente.direccion); } catch (e) { meta = {}; }
        }
        if (cleanDir !== undefined) meta.direccion = cleanDir;
        meta.nombre = user.nombre;
        meta.apellidos = user.apellidos;
        meta.email = user.email;
        meta.telefono = user.telefono;
        if (user.foto !== undefined) meta.foto = user.foto;
        if (passwordUpdated) meta.tienePasswordLocal = true;
        cliente.direccion = JSON.stringify(meta);
        await cliente.save();
      } else if (cleanDir || hasClienteRoleAfter) {
        const metaStr = JSON.stringify({
          direccion: cleanDir || '',
          tipo: 'Nuevo',
          descuentoPorcentaje: 0,
          nombre: user.nombre,
          apellidos: user.apellidos,
          email: user.email,
          telefono: user.telefono,
          foto: user.foto || null,
          ...(passwordUpdated ? { tienePasswordLocal: true } : {})
        });
        await Cliente.create({ idUsuario: id, direccion: metaStr });
      }
    }

    // Send notification email unless explicitly set to false
    if (userData.notificarEmail !== false && userData.notificarEmail !== 0) {
      if (passwordUpdated) {
        EmailService.sendPasswordChangedEmail({
          email: user.email,
          nombre: user.nombre,
          apellidos: user.apellidos
        }).catch(err => console.error('Background password email error:', err.message));
      }

      // Comparar valores reales ANTES vs DESPUÉS para reportar estrictamente los campos modificados
      const modifiedList = [];
      if (String(user.nombre || '').trim() !== prevSnapshot.nombre) modifiedList.push('Nombre');
      if (String(user.apellidos || '').trim() !== prevSnapshot.apellidos) modifiedList.push('Apellidos');
      if (String(user.telefono || '').trim() !== prevSnapshot.telefono) modifiedList.push('Teléfono');
      if (String(user.email || '').trim().toLowerCase() !== prevSnapshot.email) modifiedList.push('Correo Electrónico');
      if (String(user.tipoDocumento || '').trim() !== prevSnapshot.tipoDocumento) modifiedList.push('Tipo de Documento');
      if (String(user.numeroDocumento || '').trim() !== prevSnapshot.numeroDocumento) modifiedList.push('Número de Documento');
      if (rolesChanged) modifiedList.push(nextRoleIds.length > 1 ? 'Roles de Usuario' : 'Rol de Usuario');
      if (String(user.estado || '').trim().toUpperCase() !== prevSnapshot.estado) modifiedList.push('Estado de Cuenta');
      if (String(currentDireccion || '').trim() !== prevSnapshot.direccion) modifiedList.push('Dirección');
      if (String(user.foto || '').trim() !== prevSnapshot.foto) modifiedList.push('Foto de Perfil');

      if (modifiedList.length > 0) {
        const userPlain = typeof user.toJSON === 'function' ? user.toJSON() : { ...user };
        EmailService.sendUserUpdatedEmail({
          email: user.email,
          nombre: user.nombre,
          apellidos: user.apellidos,
          modifiedFields: modifiedList.join(', '),
          usuario: { ...userPlain, direccion: currentDireccion }
        }).catch(err => console.error('Background user update email error:', err.message));
      }
    }

    return this.getUserById(id);
  }

  static async toggleStatus(id, estado) {
    const user = await User.findByPk(id);
    if (!user) {
      const error = new Error('Usuario no encontrado');
      error.statusCode = 404;
      throw error;
    }

    const nextEstado = estado || (user.estado === 'ACTIVO' ? 'INACTIVO' : 'ACTIVO');
    if (await isProtectedAdminRole(user.idRol) && isInactiveEstadoValue(nextEstado)) {
      const error = new Error('No está permitido inactivar la cuenta Administrador del sistema.');
      error.statusCode = 403;
      throw error;
    }

    user.estado = nextEstado;
    await user.save();
    if (user.estado !== 'ACTIVO') {
      revokeAllUserTokens(id);
    }
    return this.getUserById(id);
  }

  static async deleteUser(id) {
    const user = await User.findByPk(id);
    if (!user) {
      const error = new Error('Usuario no encontrado');
      error.statusCode = 404;
      throw error;
    }

    if (await isProtectedAdminRole(user.idRol)) {
      const error = new Error('La cuenta Administrador del sistema está protegida y no puede eliminarse.');
      error.statusCode = 403;
      throw error;
    }

    const { Venta, Compra } = require('../../persistence/models');

    // 1. Proteger integridad si el usuario tiene un perfil de Cliente con ventas
    const cliente = await Cliente.findOne({ where: { idUsuario: id } });
    if (cliente) {
      const ventasCliente = await Venta.count({ where: { idCliente: cliente.idCliente } }).catch(() => 0);
      if (ventasCliente > 0) {
        const error = new Error(
          `No es posible eliminar al usuario "${user.nombre}" porque cuenta con ${ventasCliente} ${ventasCliente === 1 ? 'venta o pedido asociado' : 'ventas o pedidos asociados'} como cliente. Por integridad contable y legal, solo puedes cambiar su estado a Inactivo.`
        );
        error.statusCode = 400;
        throw error;
      }
    }

    // 2. Proteger integridad si el usuario ha registrado ventas como cajero/vendedor
    const ventasUsuario = await Venta.count({ where: { idUsuario: id } }).catch(() => 0);
    if (ventasUsuario > 0) {
      const error = new Error(
        `No es posible eliminar al usuario "${user.nombre}" porque tiene ${ventasUsuario} ${ventasUsuario === 1 ? 'venta registrada' : 'ventas registradas'} en el sistema. Para suspender su acceso, cambia su estado a Inactivo.`
      );
      error.statusCode = 400;
      throw error;
    }

    // 3. Proteger integridad si el usuario ha intervenido en anulaciones/gestión de compras
    if (Compra) {
      const comprasUsuario = await Compra.count({ where: { usuarioCancelacionId: id } }).catch(() => 0);
      if (comprasUsuario > 0) {
        const error = new Error(
          `No es posible eliminar al usuario "${user.nombre}" porque cuenta con ${comprasUsuario} ${comprasUsuario === 1 ? 'registro de compra asociado' : 'registros de compra asociados'}. Solo puedes cambiar su estado a Inactivo.`
        );
        error.statusCode = 400;
        throw error;
      }
    }

    // 4. Intentar eliminación protegida
    try {
      if (UsuarioRol && typeof UsuarioRol.destroy === 'function') {
        await runWithUsuarioRolFallback(() => UsuarioRol.destroy({ where: { idUsuario: id } }), null);
      }
      if (cliente) {
        await cliente.destroy();
      }
      await user.destroy();
    } catch (err) {
      if (err.name === 'SequelizeForeignKeyConstraintError' || (err.message && err.message.toLowerCase().includes('foreign key constraint fails'))) {
        const error = new Error(
          `No es posible eliminar al usuario "${user.nombre}" porque tiene registros históricos vinculados en la base de datos (ventas, pedidos o compras). Por integridad de datos, cambia su estado a Inactivo para suspender su acceso.`
        );
        error.statusCode = 400;
        throw error;
      }
      throw err;
    }

    const { resetAutoIncrement } = require('../../infrastructure/utils/dbUtils');
    await resetAutoIncrement('usuario', 'idUsuario');

    return { message: 'Usuario eliminado exitosamente' };
  }
}

module.exports = UserService;
