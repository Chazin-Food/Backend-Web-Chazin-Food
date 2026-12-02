const { sequelize, Role, Permiso, RolPermiso, User, UsuarioRol } = require('../../persistence/models');
const { invalidateNamespaces } = require('../../infrastructure/utils/apiCache');
const { isMissingUsuarioRolTableError, ensureUsuarioRolTableOnDemand } = require('../../infrastructure/utils/userRoleUtils');

async function loadPivotUserIdsByRole(roleIdFilter = null) {
  const map = new Map();
  if (!UsuarioRol || typeof UsuarioRol.findAll !== 'function') return map;
  const query = () => UsuarioRol.findAll({
    ...(roleIdFilter ? { where: { idRol: Number(roleIdFilter) } } : {}),
    raw: true
  });
  let rows = [];
  try {
    rows = await query();
  } catch (err) {
    if (isMissingUsuarioRolTableError(err)) {
      const ok = await ensureUsuarioRolTableOnDemand(sequelize);
      if (ok) rows = await query().catch(() => []);
    }
  }
  for (const row of (rows || [])) {
    const rid = Number(row.idRol);
    const uid = Number(row.idUsuario);
    if (!rid || !uid) continue;
    if (!map.has(rid)) map.set(rid, new Set());
    map.get(rid).add(uid);
  }
  return map;
}

const isRoleEstadoActive = (estado) =>
  estado === 1 ||
  estado === '1' ||
  estado === true ||
  String(estado ?? '').trim().toLowerCase() === 'activo';

/**
 * Asegura que todos los nombres de permisos existan en la tabla `permiso`
 * y devuelve sus `idPermiso` reales re-consultados desde la base de datos.
 * (Evita el bug de Sequelize MySQL/TiDB donde `Permiso.bulkCreate` devuelve `idPermiso = null`.)
 */
async function resolvePermisoIds(cleanPermisos = [], transaction = undefined) {
  if (!Array.isArray(cleanPermisos) || cleanPermisos.length === 0) return [];

  const existingPermisos = await Permiso.findAll({
    where: { nombrePermiso: cleanPermisos },
    transaction
  });

  const existingByLower = new Map();
  for (const p of existingPermisos) {
    const key = String(p.nombrePermiso || '').trim().toLowerCase();
    if (key && p.idPermiso) {
      existingByLower.set(key, p.idPermiso);
    }
  }

  const missingPermNames = cleanPermisos.filter(
    (pName) => !existingByLower.has(pName.toLowerCase())
  );

  if (missingPermNames.length > 0) {
    await Permiso.bulkCreate(
      missingPermNames.map((pName) => ({ nombrePermiso: pName })),
      { ignoreDuplicates: true, transaction }
    );

    const refreshedPermisos = await Permiso.findAll({
      where: { nombrePermiso: cleanPermisos },
      transaction
    });
    for (const p of refreshedPermisos) {
      const key = String(p.nombrePermiso || '').trim().toLowerCase();
      if (key && p.idPermiso) {
        existingByLower.set(key, p.idPermiso);
      }
    }
  }

  // Respaldo individual ante cualquier diferencia de collation o concurrencia
  for (const pName of cleanPermisos) {
    const key = pName.toLowerCase();
    if (!existingByLower.has(key)) {
      const [permRecord] = await Permiso.findOrCreate({
        where: { nombrePermiso: pName },
        defaults: { nombrePermiso: pName },
        transaction
      });
      if (permRecord?.idPermiso) {
        existingByLower.set(key, permRecord.idPermiso);
      }
    }
  }

  const uniqueIds = new Set();
  for (const pName of cleanPermisos) {
    const idPermiso = existingByLower.get(pName.toLowerCase());
    if (idPermiso) {
      uniqueIds.add(idPermiso);
    }
  }

  return Array.from(uniqueIds);
}

class RoleService {
  static async getAllRoles() {
    const [roles, pivotByRole] = await Promise.all([
      Role.findAll({
        include: [
          { model: Permiso, as: 'permisos', through: { attributes: [] } },
          { model: User, attributes: ['idUsuario'] }
        ]
      }),
      loadPivotUserIdsByRole()
    ]);

    return roles.map(role => {
      const uidSet = new Set((role.usuarios || []).map((u) => Number(u.idUsuario)).filter(Boolean));
      const pivotSet = pivotByRole.get(Number(role.idRol));
      if (pivotSet) {
        for (const uid of pivotSet) uidSet.add(uid);
      }
      const userCount = uidSet.size;
      const permisos = role.permisos ? role.permisos.map(p => p.nombrePermiso) : [];
      return {
        id: role.idRol,
        nombre: role.nombre,
        descripcion: role.descripcion || '',
        usuarios: userCount,
        permisos,
        estado: isRoleEstadoActive(role.estado) ? 'Activo' : 'Inactivo'
      };
    });
  }

  static async getRoleById(id) {
    const [role, pivotByRole] = await Promise.all([
      Role.findByPk(id, {
        include: [
          { model: Permiso, as: 'permisos', through: { attributes: [] } },
          { model: User, attributes: ['idUsuario'] }
        ]
      }),
      loadPivotUserIdsByRole(id)
    ]);

    if (!role) {
      const error = new Error('Rol no encontrado');
      error.statusCode = 404;
      throw error;
    }

    const uidSet = new Set((role.usuarios || []).map((u) => Number(u.idUsuario)).filter(Boolean));
    const pivotSet = pivotByRole.get(Number(role.idRol));
    if (pivotSet) {
      for (const uid of pivotSet) uidSet.add(uid);
    }
    const userCount = uidSet.size;
    const permisos = role.permisos ? role.permisos.map(p => p.nombrePermiso) : [];

    return {
      id: role.idRol,
      nombre: role.nombre,
      descripcion: role.descripcion || '',
      usuarios: userCount,
      permisos,
      estado: isRoleEstadoActive(role.estado) ? 'Activo' : 'Inactivo'
    };
  }

  static async createRole({ nombre, descripcion, permisos }) {
    if (!nombre || !nombre.trim()) {
      const error = new Error('El nombre del rol es obligatorio');
      error.statusCode = 400;
      throw error;
    }

    const cleanNombre = nombre.trim();
    if (!/^[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ\s]{3,50}$/.test(cleanNombre)) {
      const error = new Error('El nombre del rol solo puede contener letras y espacios (sin puntos, números, guiones ni caracteres especiales como @ o -)');
      error.statusCode = 400;
      throw error;
    }

    if (!Array.isArray(permisos) || permisos.filter(Boolean).length === 0) {
      const error = new Error('Debes asignar al menos un permiso o privilegio al rol');
      error.statusCode = 400;
      throw error;
    }

    const cleanPermisos = [...new Set(permisos.map(p => String(p || '').trim()).filter(Boolean))];
    if (cleanPermisos.length === 0) {
      const error = new Error('Debes asignar al menos un permiso o privilegio al rol');
      error.statusCode = 400;
      throw error;
    }

    const sequelize = Role.sequelize;
    const role = await sequelize.transaction(async (transaction) => {
      const createdRole = await Role.create(
        {
          nombre: cleanNombre,
          descripcion: descripcion ? descripcion.trim() : '',
          estado: 1
        },
        { transaction }
      );

      const permisoIds = await resolvePermisoIds(cleanPermisos, transaction);
      const rolPermisoRecords = permisoIds.map((idPermiso) => ({
        idRol: createdRole.idRol,
        idPermiso
      }));

      if (rolPermisoRecords.length > 0) {
        await RolPermiso.bulkCreate(rolPermisoRecords, { transaction });
      }

      return createdRole;
    });

    invalidateNamespaces(['roles', 'usuarios']);
    return this.getRoleById(role.idRol);
  }

  static async updateRole(id, { nombre, descripcion, permisos, estado }) {
    const role = await Role.findByPk(id);
    if (!role) {
      const error = new Error('Rol no encontrado');
      error.statusCode = 404;
      throw error;
    }

    if (Number(id) === 1 || (role.nombre && role.nombre.toLowerCase() === 'administrador')) {
      const error = new Error('El rol Administrador es un rol del sistema y no se puede editar');
      error.statusCode = 400;
      throw error;
    }

    if (nombre) {
      const cleanNombre = nombre.trim();
      if (!/^[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ\s]{3,50}$/.test(cleanNombre)) {
        const error = new Error('El nombre del rol solo puede contener letras y espacios (sin puntos, números, guiones ni caracteres especiales como @ o -)');
        error.statusCode = 400;
        throw error;
      }
      role.nombre = cleanNombre;
    }

    if (descripcion !== undefined) role.descripcion = descripcion ? descripcion.trim() : '';
    if (estado !== undefined) role.estado = isRoleEstadoActive(estado) ? 1 : 0;

    if (permisos && Array.isArray(permisos)) {
      const cleanPermisos = [...new Set(permisos.map(p => String(p || '').trim()).filter(Boolean))];
      if (cleanPermisos.length === 0) {
        const error = new Error('El rol debe conservar al menos un permiso asignado');
        error.statusCode = 400;
        throw error;
      }

      const sequelize = Role.sequelize;
      await sequelize.transaction(async (transaction) => {
        await role.save({ transaction });

        const permisoIds = await resolvePermisoIds(cleanPermisos, transaction);
        if (permisoIds.length === 0) {
          const error = new Error('No se pudieron resolver los permisos seleccionados para el rol');
          error.statusCode = 400;
          throw error;
        }

        const rolPermisoRecords = permisoIds.map((idPermiso) => ({
          idRol: Number(id),
          idPermiso
        }));

        await RolPermiso.destroy({ where: { idRol: Number(id) }, transaction });
        await RolPermiso.bulkCreate(rolPermisoRecords, { transaction });
      });
    } else {
      await role.save();
    }

    invalidateNamespaces(['roles', 'usuarios']);
    return this.getRoleById(id);
  }

  static async deleteRole(id) {
    const role = await Role.findByPk(id);
    if (!role) {
      const error = new Error('Rol no encontrado');
      error.statusCode = 404;
      throw error;
    }

    if (Number(id) === 1 || (role.nombre && role.nombre.toLowerCase() === 'administrador')) {
      const error = new Error('El rol Administrador no se puede eliminar bajo ninguna circunstancia');
      error.statusCode = 400;
      throw error;
    }

    const [primaryUserCount, pivotByRole] = await Promise.all([
      User.count({ where: { idRol: id } }),
      loadPivotUserIdsByRole(id)
    ]);
    const secondaryUserCount = pivotByRole.get(Number(id))?.size || 0;
    if (primaryUserCount > 0 || secondaryUserCount > 0) {
      const error = new Error('No se puede eliminar el rol porque está asignado a usuarios');
      error.statusCode = 400;
      throw error;
    }

    await RolPermiso.destroy({ where: { idRol: id } });
    await role.destroy();

    const { resetAutoIncrement } = require('../../infrastructure/utils/dbUtils');
    await resetAutoIncrement('rol', 'idRol');

    invalidateNamespaces(['roles', 'usuarios']);
    return { message: 'Rol eliminado correctamente' };
  }
}

RoleService.resolvePermisoIds = resolvePermisoIds;

module.exports = RoleService;
