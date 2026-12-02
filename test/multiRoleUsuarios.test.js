const test = require('node:test');
const assert = require('node:assert/strict');

const {
  parseRequestedRoleIds,
  choosePrimaryRoleId,
  mergeActiveRolePermissions,
  userHasAnyRole,
  userHasClienteRole,
  userHasSalesStaffRole
} = require('../src/infrastructure/utils/userRoleUtils');
const { authorize, userHasPrivilege } = require('../src/infrastructure/middlewares/authMiddleware');
const UserService = require('../src/application/services/userService');
const EmailService = require('../src/application/services/emailService');
const { User, Role, Cliente, UsuarioRol } = require('../src/persistence/models');

const ROLE_FIXTURES = {
  1: { idRol: 1, nombre: 'Administrador', estado: 1, permisos: [] },
  2: {
    idRol: 2,
    nombre: 'Cocinero',
    estado: 1,
    permisos: [
      { nombrePermiso: 'Gestión de Producción:Ver' },
      { nombrePermiso: 'Gestión de Producción:Editar' }
    ]
  },
  3: {
    idRol: 3,
    nombre: 'Vendedor',
    estado: 1,
    permisos: [
      { nombrePermiso: 'Gestión de Ventas:Ver' },
      { nombrePermiso: 'Gestión de Ventas:Crear' },
      { nombrePermiso: 'Clientes:Ver' }
    ]
  },
  4: {
    idRol: 4,
    nombre: 'Cliente',
    estado: 1,
    permisos: []
  }
};

function stubModel(target, method, impl) {
  const original = target[method];
  target[method] = impl;
  return () => {
    target[method] = original;
  };
}

test('userRoleUtils: normaliza idRoles y prioriza el rol operativo como principal junto a Cliente', () => {
  assert.deepEqual(parseRequestedRoleIds({ idRoles: ['4', 2, 2] }), [4, 2]);
  assert.deepEqual(parseRequestedRoleIds({ idRol: 3 }), [3]);
  assert.equal(parseRequestedRoleIds({ nombre: 'Sin cambio de rol' }), null);

  assert.equal(choosePrimaryRoleId([ROLE_FIXTURES[4], ROLE_FIXTURES[2]]), 2);
  assert.equal(choosePrimaryRoleId([ROLE_FIXTURES[4], ROLE_FIXTURES[3]]), 3);
  assert.equal(choosePrimaryRoleId([ROLE_FIXTURES[4]]), 4);
});

test('userRoleUtils: une permisos de todos los roles activos y reconoce roles múltiples', () => {
  const permisos = mergeActiveRolePermissions([ROLE_FIXTURES[2], ROLE_FIXTURES[3], ROLE_FIXTURES[4]]);
  assert.deepEqual(permisos, [
    'Gestión de Producción:Ver',
    'Gestión de Producción:Editar',
    'Gestión de Ventas:Ver',
    'Gestión de Ventas:Crear',
    'Clientes:Ver'
  ]);

  const dualCook = {
    idRol: 2,
    rol: 'Cocinero',
    idRoles: [2, 4],
    roles: [
      { idRol: 2, nombre: 'Cocinero', estado: 1 },
      { idRol: 4, nombre: 'Cliente', estado: 1 }
    ]
  };
  assert.equal(userHasClienteRole(dualCook), true);
  assert.equal(userHasAnyRole(dualCook, ['cocinero']), true);
  assert.equal(userHasSalesStaffRole(dualCook), false);

  const dualSeller = {
    idRol: 3,
    rol: 'Vendedor',
    idRoles: [3, 4],
    roles: [
      { idRol: 3, nombre: 'Vendedor', estado: 1 },
      { idRol: 4, nombre: 'Cliente', estado: 1 }
    ]
  };
  assert.equal(userHasClienteRole(dualSeller), true);
  assert.equal(userHasSalesStaffRole(dualSeller), true);
});

test('authMiddleware: authorize y userHasPrivilege respetan ambos roles asignados', () => {
  const dualCocineroCliente = {
    idUsuario: 25,
    idRol: 2,
    rol: 'Cocinero',
    idRoles: [2, 4],
    roles: [
      { idRol: 2, nombre: 'Cocinero', estado: 1 },
      { idRol: 4, nombre: 'Cliente', estado: 1 }
    ],
    permisos: ['Gestión de Producción:Ver', 'Gestión de Producción:Editar']
  };

  let passedClientAuth = false;
  authorize('Cliente')({ user: dualCocineroCliente }, { status: () => ({ json: () => {} }) }, () => {
    passedClientAuth = true;
  });
  assert.equal(passedClientAuth, true);

  let passedCookAuth = false;
  authorize('Cocinero')({ user: dualCocineroCliente }, { status: () => ({ json: () => {} }) }, () => {
    passedCookAuth = true;
  });
  assert.equal(passedCookAuth, true);

  let blockedAdminStatus = null;
  authorize('Administrador')(
    { user: dualCocineroCliente },
    { status: (code) => ({ json: () => { blockedAdminStatus = code; } }) },
    () => {}
  );
  assert.equal(blockedAdminStatus, 403);

  assert.equal(userHasPrivilege(dualCocineroCliente, 'Gestión de Producción', 'Editar'), true);
  assert.equal(userHasPrivilege(dualCocineroCliente, 'Productos', 'Ver'), true);
  assert.equal(userHasPrivilege(dualCocineroCliente, 'Productos', 'Editar'), false);
});

test('UserService.updateUser: permite asignar 2 roles (Cocinero + Cliente) y crea perfil Cliente automáticamente', async () => {
  const pivotStore = new Map([[12, [2]]]);
  let createdClienteRecord = null;

  const userRecord = {
    idUsuario: 12,
    nombre: 'Carlos',
    apellidos: 'Parrilla',
    email: 'carlos@chazinfood.com',
    tipoDocumento: 'C.C.',
    numeroDocumento: '1020304050',
    telefono: '3001234567',
    idRol: 2,
    estado: 'ACTIVO',
    foto: null,
    rolInfo: ROLE_FIXTURES[2],
    clienteInfo: null,
    toJSON() { return { ...this }; },
    async save() {
      this.rolInfo = ROLE_FIXTURES[this.idRol];
      return this;
    }
  };

  const restores = [
    stubModel(User, 'findByPk', async () => userRecord),
    stubModel(Role, 'findByPk', async (rid) => ROLE_FIXTURES[Number(rid)] || null),
    stubModel(Role, 'findAll', async (opts) => {
      const ids = opts?.where?.idRol?.[Object.getOwnPropertySymbols(opts.where.idRol)[0]] || [];
      return ids.map((id) => ROLE_FIXTURES[Number(id)]).filter(Boolean);
    }),
    stubModel(UsuarioRol, 'findAll', async () => {
      return (pivotStore.get(12) || []).map((idRol) => ({ idUsuario: 12, idRol }));
    }),
    stubModel(UsuarioRol, 'destroy', async () => {
      pivotStore.set(12, []);
      return 1;
    }),
    stubModel(UsuarioRol, 'bulkCreate', async (rows) => {
      pivotStore.set(12, rows.map((r) => Number(r.idRol)));
      return rows;
    }),
    stubModel(Cliente, 'findOne', async () => createdClienteRecord),
    stubModel(Cliente, 'create', async (data) => {
      createdClienteRecord = { idCliente: 99, ...data };
      userRecord.clienteInfo = createdClienteRecord;
      return createdClienteRecord;
    }),
    stubModel(EmailService, 'sendUserUpdatedEmail', async () => true)
  ];

  try {
    const updated = await UserService.updateUser(12, { idRoles: [4, 2], notificarEmail: false }, { idUsuario: 1 });
    assert.equal(updated.idRol, 2);
    assert.equal(updated.rol, 'Cocinero');
    assert.deepEqual(updated.idRoles, [2, 4]);
    assert.deepEqual(updated.rolesNombres, ['Cocinero', 'Cliente']);
    assert.equal(updated.tieneRolCliente, true);
    assert.ok(createdClienteRecord, 'Debe crearse el registro en tabla cliente al asignar rol secundario Cliente');
    assert.equal(createdClienteRecord.idUsuario, 12);
  } finally {
    restores.reverse().forEach((r) => r());
  }
});

test('UserService.updateUser: rechaza asignar más de 2 roles (400) y bloquea asignar Administrador como rol secundario (403)', async () => {
  const userRecord = {
    idUsuario: 15,
    nombre: 'Laura',
    apellidos: 'Caja',
    email: 'laura@chazinfood.com',
    idRol: 3,
    estado: 'ACTIVO',
    async save() { return this; }
  };

  const restores = [
    stubModel(User, 'findByPk', async () => userRecord),
    stubModel(Role, 'findByPk', async (rid) => ROLE_FIXTURES[Number(rid)] || null),
    stubModel(Role, 'findAll', async (opts) => {
      const ids = opts?.where?.idRol?.[Object.getOwnPropertySymbols(opts.where.idRol)[0]] || [];
      return ids.map((id) => ROLE_FIXTURES[Number(id)]).filter(Boolean);
    }),
    stubModel(UsuarioRol, 'findAll', async () => [{ idUsuario: 15, idRol: 3 }])
  ];

  try {
    await assert.rejects(
      () => UserService.updateUser(15, { idRoles: [2, 3, 4], notificarEmail: false }, { idUsuario: 1 }),
      (err) => err.statusCode === 400 && /máximo 2 roles/i.test(err.message)
    );

    await assert.rejects(
      () => UserService.updateUser(15, { idRoles: [], notificarEmail: false }, { idUsuario: 1 }),
      (err) => err.statusCode === 400
    );

    await assert.rejects(
      () => UserService.updateUser(15, { idRoles: [3, 1], notificarEmail: false }, { idUsuario: 1 }),
      (err) => err.statusCode === 403 && /Administrador/i.test(err.message)
    );
  } finally {
    restores.reverse().forEach((r) => r());
  }
});
