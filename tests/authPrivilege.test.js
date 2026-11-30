const assert = require('node:assert/strict');
const { userHasPrivilege } = require('../src/infrastructure/middlewares/authMiddleware');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

console.log('=== Backend authPrivilege.test.js ===');

test('1. Administrador tiene acceso total', () => {
  assert.equal(userHasPrivilege({ idRol: 1, rol: 'Administrador', permisos: [] }, 'Roles', 'Eliminar'), true);
  assert.equal(userHasPrivilege({ idRol: 9, rol: 'admin', permisos: [] }, 'Devoluciones', 'Editar'), true);
});

test('2. Cocinero conserva acceso KDS sin escritura en Productos/Insumos ni acceso a Devoluciones', () => {
  const cocinero = { idRol: 2, rol: 'Cocinero', permisos: [] };
  assert.equal(userHasPrivilege(cocinero, 'Gestión de Producción', 'Ver'), true);
  assert.equal(userHasPrivilege(cocinero, 'Gestión de Producción', 'Editar'), true);
  assert.equal(userHasPrivilege(cocinero, 'Productos', 'Ver'), true);
  assert.equal(userHasPrivilege(cocinero, 'Productos', 'Editar'), false);
  assert.equal(userHasPrivilege(cocinero, 'Devoluciones', 'Ver'), false);
});

test('3. Vendedor respeta estrictamente sus permisos asignados sin fugas entre módulos', () => {
  const vendedor = {
    idRol: 3,
    rol: 'Vendedor',
    permisos: ['Gestión de Ventas', 'Gestión de Ventas:Ver']
  };

  assert.equal(userHasPrivilege(vendedor, 'Gestión de Ventas', 'Ver'), true);
  assert.equal(userHasPrivilege(vendedor, 'Gestión de Ventas', 'Crear'), false);
  assert.equal(userHasPrivilege(vendedor, 'Gestión de Ventas', 'Editar'), false);
  assert.equal(userHasPrivilege(vendedor, 'Devoluciones', 'Ver'), false);
  assert.equal(userHasPrivilege(vendedor, 'Categoría Productos', 'Crear'), false);
  assert.equal(userHasPrivilege(vendedor, 'Proveedores', 'Crear'), false);
});

test('4. Otorgar Proveedores o Categoría Productos al Vendedor habilita solo las acciones marcadas', () => {
  const vendedor = {
    idRol: 3,
    rol: 'Vendedor',
    permisos: [
      'Proveedores',
      'Proveedores:Ver',
      'Proveedores:Crear',
      'Categoría Productos',
      'Categoría Productos:Ver'
    ]
  };

  assert.equal(userHasPrivilege(vendedor, 'Proveedores', 'Ver'), true);
  assert.equal(userHasPrivilege(vendedor, 'Proveedores', 'Crear'), true);
  assert.equal(userHasPrivilege(vendedor, 'Proveedores', 'Editar'), false);
  assert.equal(userHasPrivilege(vendedor, 'Proveedores', 'Eliminar'), false);
  assert.equal(userHasPrivilege(vendedor, 'Categoría Productos', 'Ver'), true);
  assert.equal(userHasPrivilege(vendedor, 'Categoría Productos', 'Crear'), false);
});

test('5. Alias bidireccionales Empleados <-> Gestión de Empleados y Gestión de Ventas <-> Punto de Venta', () => {
  const empUser = {
    idRol: 5,
    rol: 'Coordinador',
    permisos: ['Empleados', 'Empleados:Ver', 'Empleados:Editar']
  };
  assert.equal(userHasPrivilege(empUser, 'Gestión de Empleados', 'Ver'), true);
  assert.equal(userHasPrivilege(empUser, 'Gestión de Empleados', 'Editar'), true);
  assert.equal(userHasPrivilege(empUser, 'Gestión de Empleados', 'Eliminar'), false);

  const empLegacy = {
    idRol: 5,
    rol: 'Coordinador',
    permisos: ['Gestión de Empleados', 'Gestión de Empleados:Ver']
  };
  assert.equal(userHasPrivilege(empLegacy, 'Empleados', 'Ver'), true);
  assert.equal(userHasPrivilege(empLegacy, 'Empleados', 'Crear'), false);

  const posUser = {
    idRol: 3,
    rol: 'Vendedor',
    permisos: ['Gestión de Ventas', 'Gestión de Ventas:Ver', 'Gestión de Ventas:Crear']
  };
  assert.equal(userHasPrivilege(posUser, ['Gestión de Ventas', 'Punto de Venta'], 'Crear'), true);
  assert.equal(userHasPrivilege(posUser, 'Punto de Venta', 'Crear'), true);
  assert.equal(userHasPrivilege(posUser, 'Punto de Venta', 'Editar'), false);
});

test('6. Permisos solo granulares y comparación insensible a mayúsculas en acción', () => {
  const user = {
    idRol: 6,
    rol: 'Auditor',
    permisos: ['Devoluciones:ver', 'Clientes:Ver']
  };

  assert.equal(userHasPrivilege(user, 'Devoluciones', 'Ver'), true);
  assert.equal(userHasPrivilege(user, 'Devoluciones', 'Editar'), false);
  assert.equal(userHasPrivilege(user, 'Clientes', 'ver'), true);
  assert.equal(userHasPrivilege(user, 'Clientes', 'Crear'), false);
});

async function runAsyncTests() {
  const { Permiso } = require('../src/persistence/models');
  const RoleService = require('../src/application/services/roleService');

  // Simular MySQL/TiDB Cloud donde Sequelize bulkCreate devuelve idPermiso = null
  const dbRows = [
    { idPermiso: 13, nombrePermiso: 'Clientes' },
    { idPermiso: 14, nombrePermiso: 'Gestión de Ventas' }
  ];
  let nextId = 30001;

  const origFindAll = Permiso.findAll;
  const origBulkCreate = Permiso.bulkCreate;
  const origFindOrCreate = Permiso.findOrCreate;

  try {
    Permiso.findAll = async ({ where }) => {
      const wanted = new Set((where?.nombrePermiso || []).map((n) => String(n).toLowerCase()));
      return dbRows.filter((r) => wanted.has(r.nombrePermiso.toLowerCase()));
    };
    Permiso.bulkCreate = async (records) => {
      return records.map((rec) => {
        if (!dbRows.some((r) => r.nombrePermiso.toLowerCase() === rec.nombrePermiso.toLowerCase())) {
          dbRows.push({ idPermiso: nextId++, nombrePermiso: rec.nombrePermiso });
        }
        // Reproduce el bug real de Sequelize MySQL/TiDB: idPermiso viene en null en bulkCreate
        return { idPermiso: null, nombrePermiso: rec.nombrePermiso };
      });
    };
    Permiso.findOrCreate = async ({ where }) => {
      const existing = dbRows.find((r) => r.nombrePermiso.toLowerCase() === where.nombrePermiso.toLowerCase());
      if (existing) return [existing, false];
      const created = { idPermiso: nextId++, nombrePermiso: where.nombrePermiso };
      dbRows.push(created);
      return [created, true];
    };

    const ids = await RoleService.resolvePermisoIds([
      'Clientes',
      'Gestión de Ventas',
      'Devoluciones',
      'Devoluciones:Ver',
      'Devoluciones:Crear',
      'Devoluciones:Editar'
    ]);

    assert.equal(ids.length, 6, 'Debe resolver los 6 IDs reales sin perder permisos recién creados');
    assert.equal(ids.includes(13), true);
    assert.equal(ids.includes(14), true);
    assert.equal(ids.every((id) => Number.isInteger(id) && id > 0), true);
    console.log('  ✓ 7. resolvePermisoIds recupera IDs reales tras bulkCreate aunque Sequelize devuelva idPermiso=null (MySQL/TiDB)');
    passed++;
  } catch (err) {
    console.error('  ✗ 7. resolvePermisoIds recupera IDs reales tras bulkCreate');
    console.error(err);
    process.exitCode = 1;
  } finally {
    Permiso.findAll = origFindAll;
    Permiso.bulkCreate = origBulkCreate;
    Permiso.findOrCreate = origFindOrCreate;
  }

  // ── Protección de rol Administrador en UserService (P0.1) ──
  const { User, Role } = require('../src/persistence/models');
  const UserService = require('../src/application/services/userService');
  const origUserFindByPk = User.findByPk;
  const origRoleFindByPk = Role.findByPk;

  try {
    Role.findByPk = async (id) => ({
      idRol: Number(id),
      nombre: Number(id) === 1 ? 'Administrador' : Number(id) === 2 ? 'Cocinero' : 'Vendedor'
    });
    User.findByPk = async (id) => {
      if (Number(id) === 1) {
        return { idUsuario: 1, idRol: 1, nombre: 'Admin Principal', email: 'admin@chazinfood.com', estado: 'ACTIVO' };
      }
      if (Number(id) === 10) {
        return { idUsuario: 10, idRol: 3, nombre: 'Vendedor Demo', email: 'vendedor@chazinfood.com', estado: 'ACTIVO' };
      }
      return null;
    };

    await assert.rejects(
      () => UserService.createUser({ nombre: 'Nuevo', email: 'nuevo@chazinfood.com', idRol: 1 }),
      (err) => err && err.statusCode === 403
    );
    await assert.rejects(
      () => UserService.updateUser(10, { idRol: 1 }, { id: 1, idUsuario: 1 }),
      (err) => err && err.statusCode === 403
    );
    await assert.rejects(
      () => UserService.updateUser(1, { idRol: 3 }, { id: 1, idUsuario: 1 }),
      (err) => err && err.statusCode === 403
    );
    await assert.rejects(
      () => UserService.updateUser(1, { estado: 'INACTIVO' }, { id: 1, idUsuario: 1 }),
      (err) => err && err.statusCode === 403
    );
    await assert.rejects(
      () => UserService.updateUser(1, { nombre: 'Tercero' }, { id: 10, idUsuario: 10 }),
      (err) => err && err.statusCode === 403
    );
    await assert.rejects(
      () => UserService.toggleStatus(1, 'INACTIVO'),
      (err) => err && err.statusCode === 403
    );
    await assert.rejects(
      () => UserService.deleteUser(1),
      (err) => err && err.statusCode === 403
    );
    console.log('  ✓ 8. UserService bloquea asignar idRol=1, editar por terceros, degradar, inactivar o eliminar cuenta Administrador (HTTP 403)');
    passed++;
  } catch (err) {
    console.error('  ✗ 8. Protección de cuenta Administrador en UserService');
    console.error(err);
    process.exitCode = 1;
  } finally {
    User.findByPk = origUserFindByPk;
    Role.findByPk = origRoleFindByPk;
  }

  if (!process.exitCode) {
    console.log(`\n✅ ${passed}/${passed} pruebas de authMiddleware, RoleService y UserService pasaron correctamente.`);
  }
}

runAsyncTests();
