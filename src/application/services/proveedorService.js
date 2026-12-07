const { Proveedor, TipoProveedor, TipoDocumento, Insumo, Compra } = require('../../persistence/models');
const { Sequelize, Op } = require('sequelize');

function normalizeTipoProveedorLabel(raw) {
  const low = String(raw || '').trim().toLowerCase();
  if (low.includes('distrib')) return 'Distribuidor';
  if (low.includes('fabri')) return 'Fabricante';
  if (low.includes('prov')) return 'Proveedor';
  if (low.includes('mayo')) return 'Mayorista';
  return 'Mayorista';
}

function resolveIdTipoProveedor(idTipoProveedor, tipoProveedorLabel) {
  const label = tipoProveedorLabel ? normalizeTipoProveedorLabel(tipoProveedorLabel) : null;
  if (label === 'Distribuidor') return 2;
  if (label === 'Fabricante') return 3;
  if (label === 'Mayorista') return 1;
  if (label === 'Proveedor') return 2; // Fallback seguro a FK existente si tipoproveedor solo tiene 1..3; el texto exacto se guarda en clasificacion
  const num = Number(idTipoProveedor);
  if (num === 1 || num === 2 || num === 3) return num;
  return 1;
}

class ProveedorService {
  static async getTipos() {
    const [tiposProveedor, tiposDocumento] = await Promise.all([
      TipoProveedor.findAll({ raw: true }),
      TipoDocumento.findAll({ raw: true })
    ]);
    return { tiposProveedor, tiposDocumento };
  }

  static async getAll() {
    const [proveedores, comprasCounts, insumosCounts] = await Promise.all([
      Proveedor.findAll({
        where: { eliminado: 0 },
        include: [
          { model: TipoProveedor, as: 'tipoProveedor' },
          { model: TipoDocumento, as: 'tipoDocumento' }
        ]
      }),
      Compra.findAll({
        attributes: ['idProveedor', [Sequelize.fn('COUNT', Sequelize.col('idCompra')), 'count']],
        group: ['idProveedor'],
        raw: true
      }).catch(() => []),
      Insumo.findAll({
        attributes: ['idProveedor', [Sequelize.fn('COUNT', Sequelize.col('idInsumo')), 'count']],
        group: ['idProveedor'],
        raw: true
      }).catch(() => [])
    ]);

    const comprasMap = {};
    comprasCounts.forEach(c => { comprasMap[c.idProveedor] = parseInt(c.count) || 0; });
    const insumosMap = {};
    insumosCounts.forEach(i => { insumosMap[i.idProveedor] = parseInt(i.count) || 0; });

    return proveedores.map(p => ({
      ...this._mapProveedor(p),
      comprasCount: comprasMap[p.idProveedor] || 0,
      tieneCompras: (comprasMap[p.idProveedor] || 0) > 0,
      insumosCount: insumosMap[p.idProveedor] || 0
    }));
  }

  static async getPapelera() {
    const [proveedores, comprasCounts, insumosCounts] = await Promise.all([
      Proveedor.findAll({
        where: { eliminado: 1 },
        include: [
          { model: TipoProveedor, as: 'tipoProveedor' },
          { model: TipoDocumento, as: 'tipoDocumento' }
        ]
      }),
      Compra.findAll({
        attributes: ['idProveedor', [Sequelize.fn('COUNT', Sequelize.col('idCompra')), 'count']],
        group: ['idProveedor'],
        raw: true
      }).catch(() => []),
      Insumo.findAll({
        attributes: ['idProveedor', [Sequelize.fn('COUNT', Sequelize.col('idInsumo')), 'count']],
        group: ['idProveedor'],
        raw: true
      }).catch(() => [])
    ]);

    const comprasMap = {};
    comprasCounts.forEach(c => { comprasMap[c.idProveedor] = parseInt(c.count) || 0; });
    const insumosMap = {};
    insumosCounts.forEach(i => { insumosMap[i.idProveedor] = parseInt(i.count) || 0; });

    return proveedores.map(p => ({
      ...this._mapProveedor(p),
      comprasCount: comprasMap[p.idProveedor] || 0,
      tieneCompras: (comprasMap[p.idProveedor] || 0) > 0,
      insumosCount: insumosMap[p.idProveedor] || 0
    }));
  }

  static async getById(idProveedor) {
    const p = await Proveedor.findByPk(idProveedor, {
      include: [
        { model: TipoProveedor, as: 'tipoProveedor' },
        { model: TipoDocumento, as: 'tipoDocumento' }
      ]
    });
    if (!p) {
      const error = new Error('Proveedor no encontrado');
      error.statusCode = 404;
      throw error;
    }
    const [comprasCount, insumosCount, ultimasCompras] = await Promise.all([
      Compra.count({ where: { idProveedor } }).catch(() => 0),
      Insumo.count({ where: { idProveedor } }).catch(() => 0),
      Compra.findAll({
        where: { idProveedor },
        limit: 10,
        order: [['idCompra', 'DESC']],
        attributes: ['idCompra', 'numeroFactura', 'fechaFactura', 'total', 'estado'],
        raw: true
      }).catch(() => [])
    ]);

    const mapped = this._mapProveedor(p);
    return {
      ...mapped,
      comprasCount,
      tieneCompras: comprasCount > 0,
      insumosCount,
      ultimasCompras
    };
  }

  static _mapProveedor(p) {
    const docNombre = p.tipoDocumento ? p.tipoDocumento.nombre : (p.idTipoDocumento === 3 ? 'NIT' : 'CC');
    const isJuridica = p.idTipoDocumento === 3 || docNombre === 'NIT';

    let clasificacionArr = [];
    if (p.clasificacion) {
      try {
        if (typeof p.clasificacion === 'string' && (p.clasificacion.startsWith('[') || p.clasificacion.startsWith('{'))) {
          clasificacionArr = JSON.parse(p.clasificacion);
        } else if (typeof p.clasificacion === 'string') {
          clasificacionArr = p.clasificacion.split(',').map(s => s.trim()).filter(Boolean);
        }
      } catch (_) {
        clasificacionArr = [String(p.clasificacion).trim()];
      }
    }
    if (!Array.isArray(clasificacionArr) || clasificacionArr.length === 0) {
      const defaultTipo = p.tipoProveedor
        ? normalizeTipoProveedorLabel(p.tipoProveedor.nombre)
        : (p.idTipoProveedor === 2 ? 'Distribuidor' : p.idTipoProveedor === 3 ? 'Fabricante' : p.idTipoProveedor === 4 ? 'Proveedor' : 'Mayorista');
      clasificacionArr = [defaultTipo];
    }
    clasificacionArr = [...new Set(clasificacionArr.map(normalizeTipoProveedorLabel))];

    const tipoProvNombre = clasificacionArr.join(', ');

    return {
      idProveedor: p.idProveedor,
      id: p.idProveedor,
      nombre: p.nombre,
      idTipoProveedor: p.idTipoProveedor || 1,
      clasificacion: clasificacionArr,
      tiposProveedor: clasificacionArr,
      tipoProveedor: tipoProvNombre,
      tipoProveedorNombre: tipoProvNombre,
      esMayorista: clasificacionArr.includes('Mayorista'),
      esDistribuidor: clasificacionArr.includes('Distribuidor'),
      esProveedor: clasificacionArr.includes('Proveedor'),
      esFabricante: clasificacionArr.includes('Fabricante'),
      idTipoDocumento: p.idTipoDocumento || (isJuridica ? 3 : 1),
      tipoDocumento: docNombre,
      tipoPersona: isJuridica ? 'Jurídica' : 'Natural',
      numeroDocumento: p.numeroDocumento || '',
      nit: p.numeroDocumento || '',
      documento: p.numeroDocumento || '',
      telefono: p.telefono || '',
      correo: p.correo || '',
      email: p.correo || '',
      direccion: p.direccion || '',
      nombreContacto: p.nombreContacto || '',
      contacto: p.nombreContacto || '',
      estado: p.estado === 1 ? 'Activo' : 'Inactivo',
      eliminado: p.eliminado || 0
    };
  }

  static async create(data) {
    let {
      nombre, numeroDocumento, nit, documento, telefono, correo, email,
      direccion, tipoPersona, idTipoProveedor, tipoProveedor,
      idTipoDocumento, estado, nombreContacto, contacto
    } = data;

    let cleanNumeroDocumento = (numeroDocumento || nit || documento || '').toString().replace(/\D/g, '');
    let cleanTelefono = (telefono || '').toString().replace(/\D/g, '');
    const finalCorreo = correo || email || '';
    let finalNombreContacto = nombreContacto || contacto || '';

    // Validaciones estructuradas
    const errores = [];

    if (!nombre || !String(nombre).trim())
      errores.push({ campo: 'nombre', mensaje: 'El nombre del proveedor es requerido.' });

    if (!cleanNumeroDocumento || !String(cleanNumeroDocumento).trim())
      errores.push({ campo: 'numeroDocumento', mensaje: 'El número de documento es obligatorio.' });

    if (!cleanTelefono || !String(cleanTelefono).trim())
      errores.push({ campo: 'telefono', mensaje: 'El teléfono es obligatorio.' });
    else if (!/^\d{7,10}$/.test(cleanTelefono))
      errores.push({ campo: 'telefono', mensaje: 'El teléfono debe tener entre 7 y 10 dígitos numéricos.' });

    if (!finalNombreContacto || !String(finalNombreContacto).trim())
      errores.push({ campo: 'nombreContacto', mensaje: 'La persona de contacto es obligatoria.' });
    else if (/\d/.test(String(finalNombreContacto)))
      errores.push({ campo: 'nombreContacto', mensaje: 'El nombre de contacto no puede contener números.' });

    if (errores.length > 0) {
      const error = new Error('Error de validación');
      error.statusCode = 400;
      error.errores = errores;
      throw error;
    }

    // Nombres homónimos permitidos (especialmente en Persona Natural):
    // la unicidad del proveedor se garantiza por su número de documento / NIT.
    if (cleanNumeroDocumento) {
      const existingDoc = await Proveedor.findOne({
        where: { numeroDocumento: cleanNumeroDocumento }
      });
      if (existingDoc) {
        const error = new Error(`Ya existe un proveedor registrado con el número de documento / NIT: ${cleanNumeroDocumento}`);
        error.statusCode = 400;
        throw error;
      }
    }

    // Determinar idTipoProveedor y clasificación exacta (Mayorista, Distribuidor, Fabricante, Proveedor)
    const rawClasif = data.tiposProveedor || data.clasificacion;
    let clasifList = [];
    if (Array.isArray(rawClasif) && rawClasif.length > 0) {
      clasifList = rawClasif.map(normalizeTipoProveedorLabel);
    } else if (typeof rawClasif === 'string' && rawClasif.trim()) {
      clasifList = rawClasif.split(',').map(s => normalizeTipoProveedorLabel(s)).filter(Boolean);
    } else if (tipoProveedor) {
      clasifList = [normalizeTipoProveedorLabel(tipoProveedor)];
    } else if (Number(idTipoProveedor)) {
      const fallbackMap = { 1: 'Mayorista', 2: 'Distribuidor', 3: 'Fabricante', 4: 'Proveedor' };
      clasifList = [fallbackMap[Number(idTipoProveedor)] || 'Mayorista'];
    } else {
      clasifList = ['Mayorista'];
    }
    clasifList = [...new Set(clasifList)];
    const parsedTipoProv = resolveIdTipoProveedor(idTipoProveedor, clasifList[0] || tipoProveedor);

    // Determinar idTipoDocumento y tipoPersona
    let parsedTipoDoc = Number(idTipoDocumento);
    const esJuridica = tipoPersona === 'Jurídica' || parsedTipoDoc === 3;
    if (esJuridica) {
      parsedTipoDoc = 3; // NIT
    } else {
      if (!parsedTipoDoc || parsedTipoDoc === 3) parsedTipoDoc = 1; // CC por defecto para Natural
    }

    // Si es Persona Natural y no viene nombre de contacto, autocompletar con el nombre principal
    if (!esJuridica && (!finalNombreContacto || !String(finalNombreContacto).trim())) {
      finalNombreContacto = nombre.trim();
    }

    const estadoInt = (estado === undefined || estado === 'Activo' || estado === 1 || estado === '1' || estado === true) ? 1 : 0;
    const clasificacionStr = JSON.stringify(clasifList);

    const proveedor = await Proveedor.create({
      nombre: nombre.trim(),
      idTipoProveedor: parsedTipoProv,
      clasificacion: clasificacionStr,
      idTipoDocumento: parsedTipoDoc,
      numeroDocumento: cleanNumeroDocumento,
      telefono: cleanTelefono,
      correo: finalCorreo,
      direccion: direccion || '',
      nombreContacto: finalNombreContacto,
      estado: estadoInt
    });

    const TrazabilidadService = require('./trazabilidadService');
    await TrazabilidadService.create({
      tipo: 'Creado',
      entidadNombre: proveedor.nombre,
      detalle: `Se registró el proveedor en el sistema: ${proveedor.nombre}`,
      motivo: 'Registro inicial de proveedor',
      usuarioId: data.usuarioId || null
    }).catch(() => { });

    return this.getById(proveedor.idProveedor);
  }

  static async update(idProveedor, data) {
    const p = await Proveedor.findByPk(idProveedor);
    if (!p) {
      const error = new Error('Proveedor no encontrado');
      error.statusCode = 404;
      throw error;
    }

    const esJuridica = p.idTipoDocumento === 3;

    let {
      nombre, numeroDocumento, nit, documento, telefono, correo, email,
      direccion, tipoPersona, idTipoProveedor, tipoProveedor,
      idTipoDocumento, estado, nombreContacto, contacto
    } = data;

    // Sanitizar teléfono a sólo dígitos
    let cleanTelefono = telefono !== undefined ? String(telefono).replace(/\D/g, '') : undefined;

    const finalCorreo = correo !== undefined ? correo : email;
    const finalNombreContacto = nombreContacto !== undefined ? nombreContacto : contacto;

    const errores = [];

    if (cleanTelefono !== undefined && cleanTelefono !== '') {
      if (!/^\d{7,10}$/.test(cleanTelefono))
        errores.push({ campo: 'telefono', mensaje: 'El teléfono debe tener entre 7 y 10 dígitos numéricos.' });
    }

    if (finalNombreContacto !== undefined && String(finalNombreContacto).trim() !== '') {
      if (/\d/.test(String(finalNombreContacto)))
        errores.push({ campo: 'nombreContacto', mensaje: 'El nombre de contacto no puede contener números.' });
    }

    if (errores.length > 0) {
      const error = new Error('Error de validación');
      error.statusCode = 400;
      error.errores = errores;
      throw error;
    }

    // Reglas de inmutabilidad estrictas:
    // Persona Natural: CC y Nombre inmutables; Teléfono, Tipo de Proveedor, Correo, Dirección editables.
    // Persona Jurídica: Razón Social, NIT y Correo inmutables; Teléfono, Tipo de Proveedor, Contacto, Dirección editables.
    if (esJuridica) {
      // Inmutables: p.nombre, p.numeroDocumento, p.correo (se mantienen inalterados)
      if (cleanTelefono !== undefined) p.telefono = cleanTelefono;
      if (finalNombreContacto !== undefined) p.nombreContacto = finalNombreContacto || '';
      if (direccion !== undefined) p.direccion = direccion || '';
    } else {
      // Natural:
      // Inmutables: p.nombre, p.numeroDocumento (se mantienen inalterados)
      if (cleanTelefono !== undefined) p.telefono = cleanTelefono;
      if (finalCorreo !== undefined) p.correo = finalCorreo || '';
      if (finalNombreContacto !== undefined) p.nombreContacto = finalNombreContacto || '';
      if (direccion !== undefined) p.direccion = direccion || '';
    }

    // También limpiar el numeroDocumento existente en BD si contenía caracteres antiguos no numéricos
    if (p.numeroDocumento && /\D/.test(p.numeroDocumento)) {
      p.numeroDocumento = p.numeroDocumento.replace(/\D/g, '');
    }

    // Actualizar tipo de proveedor y clasificacion (siempre editable)
    const rawClasif = data.tiposProveedor || data.clasificacion;
    let updatedClasifList = null;
    if (rawClasif !== undefined) {
      if (Array.isArray(rawClasif) && rawClasif.length > 0) {
        updatedClasifList = [...new Set(rawClasif.map(normalizeTipoProveedorLabel))];
      } else if (typeof rawClasif === 'string' && rawClasif.trim()) {
        updatedClasifList = [...new Set(rawClasif.split(',').map(s => normalizeTipoProveedorLabel(s)).filter(Boolean))];
      }
    } else if (tipoProveedor !== undefined && String(tipoProveedor).trim()) {
      updatedClasifList = [normalizeTipoProveedorLabel(tipoProveedor)];
    } else if (idTipoProveedor !== undefined && Number(idTipoProveedor)) {
      const idMap = { 1: 'Mayorista', 2: 'Distribuidor', 3: 'Fabricante', 4: 'Proveedor' };
      updatedClasifList = [idMap[Number(idTipoProveedor)] || 'Mayorista'];
    }

    if (updatedClasifList && updatedClasifList.length > 0) {
      p.clasificacion = JSON.stringify(updatedClasifList);
    }

    if (tipoProveedor !== undefined || idTipoProveedor !== undefined || updatedClasifList) {
      p.idTipoProveedor = resolveIdTipoProveedor(
        idTipoProveedor,
        (updatedClasifList && updatedClasifList[0]) || tipoProveedor
      );
    }

    if (estado !== undefined) {
      p.estado = (estado === 'Activo' || estado === 1 || estado === '1' || estado === true) ? 1 : 0;
    }

    await p.save();

    const TrazabilidadService = require('./trazabilidadService');
    await TrazabilidadService.create({
      tipo: 'Editado',
      entidadNombre: p.nombre,
      detalle: `Se actualizaron los datos del proveedor: ${p.nombre}`,
      motivo: 'Actualización de datos',
      usuarioId: data.usuarioId || null
    }).catch(() => { });

    return this.getById(idProveedor);
  }

  static async toggleEstado(idProveedor, estado, options = {}) {
    const p = await Proveedor.findByPk(idProveedor);
    if (!p) {
      const error = new Error('Proveedor no encontrado');
      error.statusCode = 404;
      throw error;
    }

    let nuevoEstado = 1;
    if (estado !== undefined) {
      nuevoEstado = (estado === 'Activo' || estado === 1 || estado === '1' || estado === true) ? 1 : 0;
    } else {
      nuevoEstado = p.estado === 1 ? 0 : 1;
    }

    p.estado = nuevoEstado;
    await p.save();

    const TrazabilidadService = require('./trazabilidadService');
    await TrazabilidadService.create({
      tipo: 'Estado Cambiado',
      entidadNombre: p.nombre,
      detalle: `El proveedor ${p.nombre} cambió su estado a ${nuevoEstado === 1 ? 'Activo' : 'Inactivo'}`,
      motivo: 'Cambio de estado',
      usuarioId: options.usuarioId || null
    }).catch(() => { });

    return this.getById(idProveedor);
  }

  static async delete(idProveedor, options = {}) {
    const p = await Proveedor.findByPk(idProveedor);
    if (!p) {
      const error = new Error('Proveedor no encontrado');
      error.statusCode = 404;
      throw error;
    }

    const comprasAsociadas = await Compra.count({ where: { idProveedor } });
    if (comprasAsociadas > 0) {
      const error = new Error(`No se puede eliminar el proveedor "${p.nombre}" porque tiene ${comprasAsociadas} compra(s) registrada(s) en el sistema.`);
      error.statusCode = 400;
      throw error;
    }

    p.eliminado = 1;
    await p.save();

    const TrazabilidadService = require('./trazabilidadService');
    await TrazabilidadService.create({
      tipo: 'Eliminado',
      entidadNombre: p.nombre,
      detalle: `Se envió a la papelera el proveedor: ${p.nombre}`,
      motivo: 'Papelera de reciclaje',
      usuarioId: options.usuarioId || null
    }).catch(() => { });

    return { message: 'Proveedor enviado a la papelera exitosamente' };
  }

  static async restore(idProveedor, options = {}) {
    const p = await Proveedor.findByPk(idProveedor);
    if (!p) {
      const error = new Error('Proveedor no encontrado');
      error.statusCode = 404;
      throw error;
    }
    p.eliminado = 0;
    await p.save();

    const TrazabilidadService = require('./trazabilidadService');
    await TrazabilidadService.create({
      tipo: 'Restaurado',
      entidadNombre: p.nombre,
      detalle: `Se restauró el proveedor desde la papelera: ${p.nombre}`,
      motivo: 'Restauración desde papelera',
      usuarioId: options.usuarioId || null
    }).catch(() => { });

    return this.getById(idProveedor);
  }

  static async deletePermanente(idProveedor, options = {}) {
    const p = await Proveedor.findByPk(idProveedor);
    if (!p) {
      const error = new Error('Proveedor no encontrado');
      error.statusCode = 404;
      throw error;
    }

    const comprasAsociadas = await Compra.count({ where: { idProveedor } });
    if (comprasAsociadas > 0) {
      const error = new Error(`No se puede eliminar el proveedor "${p.nombre}" porque tiene ${comprasAsociadas} compra(s) registrada(s) en el sistema.`);
      error.statusCode = 400;
      throw error;
    }

    const insumosAsociados = await Insumo.count({ where: { idProveedor } });
    if (insumosAsociados > 0) {
      const error = new Error(`No se puede eliminar el proveedor "${p.nombre}" porque tiene ${insumosAsociados} insumo(s) asociado(s).`);
      error.statusCode = 400;
      throw error;
    }

    const nombreProv = p.nombre;
    await p.destroy();

    const TrazabilidadService = require('./trazabilidadService');
    await TrazabilidadService.create({
      tipo: 'Eliminado permanente',
      entidadNombre: nombreProv,
      detalle: `Se eliminó permanentemente el proveedor: ${nombreProv}`,
      motivo: 'Eliminación física definitiva',
      usuarioId: options.usuarioId || null
    }).catch(() => { });

    const { resequenceTableIds } = require('../../infrastructure/utils/dbUtils');
    await resequenceTableIds('proveedor', 'idProveedor', ['insumo', 'compra']);

    return { message: 'Proveedor eliminado permanentemente' };
  }
}

module.exports = ProveedorService;
