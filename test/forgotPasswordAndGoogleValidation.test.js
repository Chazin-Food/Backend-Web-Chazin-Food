const assert = require('node:assert/strict');
const { OAuth2Client } = require('google-auth-library');
const { User } = require('../src/persistence/models');
const EmailService = require('../src/application/services/emailService');
const AuthService = require('../src/application/services/authService');

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS: ${name}`);
  } catch (err) {
    console.error(`  FAIL: ${name}\n   -> ${err.message}`);
    process.exitCode = 1;
  }
}

(async () => {
  console.log('=== Pruebas Unitarias: Validación de correo no registrado (Recuperar Contraseña y Google Acceder) ===');

  const origFindOne = User.findOne;
  const origCreate = User.create;
  const origSendReset = EmailService.sendPasswordResetEmail;
  const origSendWelcome = EmailService.sendWelcomeEmail;
  const origVerifyIdToken = OAuth2Client.prototype.verifyIdToken;
  const origGoogleClientId = process.env.GOOGLE_CLIENT_ID;

  try {
    await test('forgotPassword rechaza con 404 EMAIL_NOT_REGISTERED y NO envía correo si el email no existe', async () => {
      let emailCalls = 0;
      User.findOne = async () => null;
      EmailService.sendPasswordResetEmail = async () => {
        emailCalls += 1;
        return true;
      };

      await assert.rejects(
        () => AuthService.forgotPassword({ email: 'no.registrado@gmail.com' }),
        (err) => {
          assert.equal(err.statusCode, 404);
          assert.equal(err.code, 'EMAIL_NOT_REGISTERED');
          assert.match(err.message, /no está registrado en el sistema/i);
          return true;
        }
      );
      assert.equal(emailCalls, 0, 'No debe enviarse ningún correo a direcciones no registradas');
    });

    await test('forgotPassword rechaza formato inválido con 400 INVALID_EMAIL y NO envía correo', async () => {
      let emailCalls = 0;
      EmailService.sendPasswordResetEmail = async () => {
        emailCalls += 1;
        return true;
      };

      await assert.rejects(
        () => AuthService.forgotPassword({ email: 'correo-invalido' }),
        (err) => {
          assert.equal(err.statusCode, 400);
          assert.equal(err.code, 'INVALID_EMAIL');
          return true;
        }
      );
      assert.equal(emailCalls, 0);
    });

    await test('forgotPassword rechaza cuentas inactivas con 403 ACCOUNT_INACTIVE y NO envía correo', async () => {
      let emailCalls = 0;
      User.findOne = async () => ({
        idUsuario: 99,
        email: 'inactivo@chazinfood.com',
        nombre: 'Usuario',
        apellidos: 'Inactivo',
        contrasena: '$2a$10$dummyhashfortesting1234567890123456789012345678901234',
        estado: 'INACTIVO'
      });
      EmailService.sendPasswordResetEmail = async () => {
        emailCalls += 1;
        return true;
      };

      await assert.rejects(
        () => AuthService.forgotPassword({ email: 'inactivo@chazinfood.com' }),
        (err) => {
          assert.equal(err.statusCode, 403);
          assert.equal(err.code, 'ACCOUNT_INACTIVE');
          return true;
        }
      );
      assert.equal(emailCalls, 0);
    });

    await test('forgotPassword envía exactamente 1 correo para cuentas registradas (página o Google)', async () => {
      let emailCalls = 0;
      let sentTo = '';
      User.findOne = async () => ({
        idUsuario: 42,
        email: 'cliente.google@gmail.com',
        nombre: 'Samuel',
        apellidos: 'Gutiérrez',
        contrasena: 'OAUTH_GOOGLE_UNSET_abcdef1234567890',
        estado: 'ACTIVO'
      });
      EmailService.sendPasswordResetEmail = async (payload) => {
        emailCalls += 1;
        sentTo = payload.email;
        return true;
      };

      const res = await AuthService.forgotPassword({ email: 'Cliente.Google@gmail.com' });
      assert.equal(res.success, true);
      assert.equal(emailCalls, 1);
      assert.equal(sentTo, 'cliente.google@gmail.com');
    });

    await test('googleLogin en modo Acceder (login) rechaza con 404 EMAIL_NOT_REGISTERED sin crear usuario ni enviar correo', async () => {
      let createCalls = 0;
      let welcomeCalls = 0;
      process.env.GOOGLE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
      OAuth2Client.prototype.verifyIdToken = async () => ({
        getPayload: () => ({
          email: 'nuevo.google@gmail.com',
          email_verified: true,
          given_name: 'Nuevo',
          family_name: 'Usuario'
        })
      });
      User.findOne = async () => null;
      User.create = async () => {
        createCalls += 1;
        throw new Error('No debía crear usuario en modo login');
      };
      EmailService.sendWelcomeEmail = async () => {
        welcomeCalls += 1;
        return true;
      };

      await assert.rejects(
        () => AuthService.googleLogin('aaa.bbb.ccc', { mode: 'login', allowRegister: false }),
        (err) => {
          assert.equal(err.statusCode, 404);
          assert.equal(err.code, 'EMAIL_NOT_REGISTERED');
          assert.match(err.message, /no está registrado en el sistema/i);
          return true;
        }
      );
      assert.equal(createCalls, 0);
      assert.equal(welcomeCalls, 0);
    });
  } finally {
    User.findOne = origFindOne;
    User.create = origCreate;
    EmailService.sendPasswordResetEmail = origSendReset;
    EmailService.sendWelcomeEmail = origSendWelcome;
    OAuth2Client.prototype.verifyIdToken = origVerifyIdToken;
    if (origGoogleClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = origGoogleClientId;
  }

  if (!process.exitCode) {
    console.log(`\nOK: ${passed}/5 pruebas de validación de correo no registrado pasaron.`);
  }
})();
