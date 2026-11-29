const AuthService = require('../../application/services/authService');
const { revokeToken } = require('../../infrastructure/config/jwtConfig');

const registerUser = async (req, res, next) => {
  try {
    const result = await AuthService.register(req.body);
    res.status(201).json(result);
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

const loginUser = async (req, res, next) => {
  try {
    const { email, correo, contrasena, contraseña, password } = req.body;
    const finalEmail = email || correo;
    const finalPassword = password || contrasena || contraseña;

    const result = await AuthService.login(finalEmail, finalPassword);
    res.json(result);
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

const getUserProfile = async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    const result = await AuthService.getUserProfile(req.user._id || req.user.id);
    res.json(result);
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

const updateUserProfile = async (req, res, next) => {
  try {
    const userId = req.user._id || req.user.id || req.user.idUsuario;
    const result = await AuthService.updateProfile(userId, req.body);
    res.json(result);
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

const forgotPassword = async (req, res, next) => {
  try {
    const result = await AuthService.forgotPassword(req.body, {
      requestOrigin: req.headers?.origin
    });
    res.json(result);
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

const resetPassword = async (req, res, next) => {
  try {
    const result = await AuthService.resetPassword(req.body);
    res.json(result);
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

const googleAuth = async (req, res, next) => {
  try {
    const { credential, token, mode, allowRegister } = req.body || {};
    const finalToken = typeof credential === 'string' && credential.trim()
      ? credential.trim()
      : (typeof token === 'string' && token.trim() ? token.trim() : null);
    if (!finalToken) {
      return res.status(400).json({ message: 'Token JWT de Google no proporcionado' });
    }
    const result = await AuthService.googleLogin(finalToken, { mode, allowRegister });
    res.json(result);
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

const logoutUser = async (req, res, next) => {
  try {
    if (req.authToken) {
      revokeToken(req.authToken, req.authDecoded);
    }
    res.json({ success: true, message: 'Sesión cerrada correctamente' });
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

const verifyActivation = async (req, res, next) => {
  try {
    const token = req.query.token || req.body?.token;
    const result = await AuthService.verifyActivationToken(token);
    res.json(result);
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

const activateAccount = async (req, res, next) => {
  try {
    const result = await AuthService.activateAccount(req.body);
    res.json(result);
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

const verifyEmail = async (req, res, next) => {
  try {
    const email = req.body?.email || req.body?.correo || req.query?.email || req.query?.correo;
    const result = await AuthService.checkEmail(email);
    res.json(result);
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

const verifyDocument = async (req, res, next) => {
  try {
    const documento =
      req.body?.numeroDocumento ||
      req.body?.documento ||
      req.query?.numeroDocumento ||
      req.query?.documento;
    const currentUserId = req.user ? (req.user.idUsuario || req.user.id || req.user._id) : null;
    const result = await AuthService.checkDocument(documento, currentUserId);
    res.json(result);
  } catch (error) {
    if (error.statusCode) res.status(error.statusCode);
    next(error);
  }
};

module.exports = {
  registerUser,
  loginUser,
  getUserProfile,
  updateUserProfile,
  forgotPassword,
  resetPassword,
  googleAuth,
  logoutUser,
  verifyActivation,
  activateAccount,
  verifyEmail,
  verifyDocument,
};
