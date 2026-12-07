const connectDB = require('../config/db');
const { DataTypes } = require('sequelize');

const sequelize = connectDB.sequelize;

// Model Definitions
const Role = sequelize.define('rol', {
  idRol: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    field: 'idRol'
  },
  nombre: {
    type: DataTypes.STRING,
    allowNull: false
  },
  descripcion: {
    type: DataTypes.STRING
  },
  estado: {
    type: DataTypes.TINYINT,
    defaultValue: 1
  }
}, { tableName: 'rol', timestamps: false });

const Permiso = sequelize.define('permiso', {
  idPermiso: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  nombrePermiso: {
    type: DataTypes.STRING,
    allowNull: false
  }
}, { tableName: 'permiso', timestamps: false });

const RolPermiso = sequelize.define('rolpermiso', {
  idRolPermiso: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  idRol: {
    type: DataTypes.INTEGER
  },
  idPermiso: {
    type: DataTypes.INTEGER
  }
}, { tableName: 'rolpermiso', timestamps: false });

const UsuarioRol = sequelize.define('usuariorol', {
  idUsuarioRol: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  idUsuario: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  idRol: {
    type: DataTypes.INTEGER,
    allowNull: false
  }
}, { tableName: 'usuariorol', timestamps: false });

const User = sequelize.define('usuario', {
  idUsuario: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  nombre: {
    type: DataTypes.STRING,
    allowNull: false
  },
  apellidos: {
    type: DataTypes.STRING
  },
  tipoDocumento: {
    type: DataTypes.STRING
  },
  numeroDocumento: {
    type: DataTypes.STRING
  },
  telefono: {
    type: DataTypes.STRING
  },
  email: {
    type: DataTypes.STRING,
    allowNull: false,
    unique: true
  },
  contrasena: {
    type: DataTypes.STRING,
    allowNull: false
  },
  idRol: {
    type: DataTypes.INTEGER,
    defaultValue: 4
  },
  estado: {
    type: DataTypes.STRING,
    defaultValue: 'ACTIVO'
  },
  fechaRegistro: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW
  },
  foto: {
    type: DataTypes.TEXT,
    allowNull: true
  }
}, { tableName: 'usuario', timestamps: false });

const Cliente = sequelize.define('cliente', {
  idCliente: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  idUsuario: {
    type: DataTypes.INTEGER,
    allowNull: true
  },
  direccion: {
    type: DataTypes.TEXT
  },
  estado: {
    type: DataTypes.TINYINT,
    defaultValue: 1
  }
}, { tableName: 'cliente', timestamps: false });

const CategoriaInsumo = sequelize.define('categoriainsumo', {
  idCategoriaInsumo: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    field: 'idCategoriaInsumo'
  },
  id: {
    type: DataTypes.VIRTUAL,
    get() {
      return this.idCategoriaInsumo;
    }
  },
  nombre: {
    type: DataTypes.STRING,
    allowNull: false
  },
  descripcion: {
    type: DataTypes.STRING
  },
  estado: {
    type: DataTypes.TINYINT,
    defaultValue: 1
  },
  icon: {
    type: DataTypes.STRING(255)
  }
}, { tableName: 'categoriainsumo', timestamps: false });

const TipoProveedor = sequelize.define('tipoproveedor', {
  idTipoProveedor: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  nombre: {
    type: DataTypes.STRING,
    allowNull: false
  }
}, { tableName: 'tipoproveedor', timestamps: false });

const TipoDocumento = sequelize.define('tipodocumento', {
  idTipoDocumento: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  nombre: {
    type: DataTypes.STRING,
    allowNull: false
  }
}, { tableName: 'tipodocumento', timestamps: false });

const Proveedor = sequelize.define('proveedor', {
  idProveedor: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  idTipoProveedor: {
    type: DataTypes.INTEGER
  },
  clasificacion: {
    type: DataTypes.STRING(255),
    allowNull: true
  },
  idTipoDocumento: {
    type: DataTypes.INTEGER
  },
  nombre: {
    type: DataTypes.STRING,
    allowNull: false
  },
  numeroDocumento: {
    type: DataTypes.STRING
  },
  telefono: {
    type: DataTypes.STRING
  },
  correo: {
    type: DataTypes.STRING
  },
  direccion: {
    type: DataTypes.STRING
  },
  nombreContacto: {
    type: DataTypes.STRING
  },
  estado: {
    type: DataTypes.TINYINT,
    defaultValue: 1
  },
  eliminado: {
    type: DataTypes.TINYINT,
    defaultValue: 0
  }
}, { tableName: 'proveedor', timestamps: false });

const Insumo = sequelize.define('insumo', {
  idInsumo: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  nombre: {
    type: DataTypes.STRING,
    allowNull: false
  },
  idCategoriaInsumo: {
    type: DataTypes.INTEGER
  },
  stock: {
    type: DataTypes.DECIMAL(10, 2),
    defaultValue: 0
  },
  stockMinimo: {
    type: DataTypes.DECIMAL(10, 2),
    defaultValue: 0
  },
  stockMaximo: {
    type: DataTypes.DECIMAL(10, 2),
    defaultValue: 100
  },
  fechaExpedicion: {
    type: DataTypes.DATEONLY
  },
  fechaVencimiento: {
    type: DataTypes.DATEONLY
  },
  unidadMedida: {
    type: DataTypes.STRING
  },
  precioUnitario: {
    type: DataTypes.DECIMAL(10, 2),
    defaultValue: 0
  },
  precioVenta: {
    type: DataTypes.DECIMAL(10, 2),
    defaultValue: 0
  },
  esProducto: {
    type: DataTypes.TINYINT,
    defaultValue: 0
  },
  costoPreparacion: {
    type: DataTypes.DECIMAL(10, 2),
    defaultValue: 0
  },
  idProveedor: {
    type: DataTypes.INTEGER
  },
  descripcion: {
    type: DataTypes.STRING
  },
  estado: {
    type: DataTypes.TINYINT,
    defaultValue: 1
  },
  esAdicion: {
    type: DataTypes.TINYINT,
    defaultValue: 0
  },
  precioAdicion: {
    type: DataTypes.DECIMAL(10, 2),
    defaultValue: 0
  },
  porcionMinimaCantidad: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: true,
    defaultValue: null
  },
  porcionMinimaUnidad: {
    type: DataTypes.STRING(50),
    allowNull: true,
    defaultValue: null
  },
  tamanioPaquete: {
    type: DataTypes.STRING(50),
    allowNull: true,
    defaultValue: null
  },
  imagen: {
    type: DataTypes.STRING(255),
    allowNull: true
  },
  idAdicion: {
    type: DataTypes.VIRTUAL,
    get() {
      return this.idInsumo;
    }
  },
  eliminado: {
    type: DataTypes.TINYINT,
    defaultValue: 0
  },
  incluyeIva: {
    type: DataTypes.TINYINT,
    defaultValue: 0
  },
  porcentajeIva: {
    type: DataTypes.DECIMAL(5, 2),
    defaultValue: 0.00
  }
}, { tableName: 'insumo', timestamps: false });

const InsumoPreparado = sequelize.define('insumopreparado', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  nombre: {
    type: DataTypes.STRING,
    allowNull: false
  },
  descripcion: {
    type: DataTypes.STRING
  },
  unidadMedida: {
    type: DataTypes.STRING(20),
    defaultValue: 'und'
  },
  estado: {
    type: DataTypes.TINYINT,
    defaultValue: 1
  },
  eliminado: {
    type: DataTypes.TINYINT,
    defaultValue: 0
  },
  rendimiento: {
    type: DataTypes.DECIMAL(10, 2),
    defaultValue: 1
  },
  unidadRendimiento: {
    type: DataTypes.STRING,
    defaultValue: 'und'
  },
  precioVenta: {
    type: DataTypes.DECIMAL(10, 2),
    defaultValue: 0
  },
  costoTotal: {
    type: DataTypes.DECIMAL(10, 2),
    defaultValue: 0
  },
  esAdicion: {
    type: DataTypes.TINYINT,
    defaultValue: 0
  },
  precioAdicion: {
    type: DataTypes.DECIMAL(10, 2),
    defaultValue: 0
  },
  imagen: {
    type: DataTypes.STRING(255),
    allowNull: true
  },
  porcionMinimaCantidad: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: true,
    defaultValue: 1
  },
  porcionMinimaUnidad: {
    type: DataTypes.STRING(50),
    allowNull: true,
    defaultValue: 'und'
  },
  porcionMinimaPrecio: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: true,
    defaultValue: 0
  },
  fechaCreacion: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW
  }
}, { tableName: 'insumopreparado', timestamps: false });

const DetalleInsumoPreparadoInsumo = sequelize.define('detalleinsumopreparadoinsumo', {
  idDetalle: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  idPreparado: {
    type: DataTypes.INTEGER
  },
  idInsumo: {
    type: DataTypes.INTEGER
  },
  cantidad: {
    type: DataTypes.DECIMAL(10, 2)
  },
  unidadMedida: {
    type: DataTypes.STRING
  },
  precioUnitario: {
    type: DataTypes.DECIMAL(10, 2)
  }
}, { tableName: 'detalleinsumopreparadoinsumo', timestamps: false });

const Trazabilidad = sequelize.define('trazabilidad', {
  idTrazabilidad: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    field: 'idTrazabilidad'
  },
  id: {
    type: DataTypes.VIRTUAL,
    get() {
      return this.idTrazabilidad;
    }
  },
  tipo: {
    type: DataTypes.STRING(50)
  },
  entidadNombre: {
    type: DataTypes.STRING(150)
  },
  detalle: {
    type: DataTypes.STRING(255)
  },
  leido: {
    type: DataTypes.TINYINT,
    defaultValue: 0
  },
  idInsumo: {
    type: DataTypes.INTEGER
  },
  tipoMovimiento: {
    type: DataTypes.STRING(50)
  },
  cantidad: {
    type: DataTypes.DECIMAL(10, 2)
  },
  motivo: {
    type: DataTypes.STRING(255)
  },
  usuarioId: {
    type: DataTypes.INTEGER
  },
  fecha: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW
  }
}, { tableName: 'trazabilidad', timestamps: false });

const Product = sequelize.define('producto', {
  idProducto: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    field: 'idProducto'
  },
  id: {
    type: DataTypes.VIRTUAL,
    get() {
      return this.idProducto;
    }
  },
  idCategoriaProducto: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  nombre: {
    type: DataTypes.STRING(120),
    allowNull: false
  },
  precio: {
    type: DataTypes.DECIMAL(10, 2),
    defaultValue: 0
  },
  descripcion: {
    type: DataTypes.TEXT
  },
  imagen: {
    type: DataTypes.STRING(255)
  },
  categoria: {
    type: DataTypes.STRING(100)
  },
  adiciones: {
    type: DataTypes.TEXT
  },
  configuracionCombo: {
    type: DataTypes.TEXT
  },
  tipoProducto: {
    type: DataTypes.STRING(20),
    defaultValue: 'ELABORADO'
  },
  idInsumoInventario: {
    type: DataTypes.INTEGER,
    allowNull: true,
    defaultValue: null
  },
  estado: {
    type: DataTypes.TINYINT,
    defaultValue: 1
  },
  eliminado: {
    type: DataTypes.TINYINT,
    defaultValue: 0
  },
  fechaEliminacion: {
    type: DataTypes.DATE,
    allowNull: true
  }
}, { tableName: 'producto', timestamps: false });

const CategoriaProducto = sequelize.define('categoriaproducto', {
  idCategoriaProducto: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    field: 'idCategoriaProducto'
  },
  id: {
    type: DataTypes.VIRTUAL,
    get() {
      return this.idCategoriaProducto;
    }
  },
  nombre: {
    type: DataTypes.STRING(100),
    allowNull: false,
    unique: true
  },
  descripcion: {
    type: DataTypes.STRING(255)
  },
  icon: {
    type: DataTypes.STRING(255)
  },
  estado: {
    type: DataTypes.TINYINT,
    defaultValue: 1
  }
}, { tableName: 'categoriaproducto', timestamps: false });

const Venta = sequelize.define('venta', {
  idVenta: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    field: 'idVenta'
  },
  id: {
    type: DataTypes.VIRTUAL,
    get() {
      return this.idVenta;
    }
  },
  idCliente: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  idUsuario: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  idDescuento: {
    type: DataTypes.INTEGER
  },
  fechaVenta: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW
  },
  tipoVenta: {
    type: DataTypes.STRING(50),
    defaultValue: 'PUNTO_DE_VENTA'
  },
  subtotal: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false
  },
  iva: {
    type: DataTypes.VIRTUAL,
    get() {
      return 0.00;
    }
  },
  descuentoAplicado: {
    type: DataTypes.DECIMAL(12, 2),
    defaultValue: 0
  },
  total: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false
  },
  estadoEntrega: {
    type: DataTypes.ENUM('PENDIENTE', 'PREPARANDO', 'LISTO', 'EN_CAMINO', 'ENTREGADO', 'CANCELADO'),
    defaultValue: 'PENDIENTE'
  },
  observaciones: {
    type: DataTypes.TEXT
  },
  origen: {
    type: DataTypes.STRING(30),
    allowNull: true
  },
  tiempoEstimadoEntrega: {
    type: DataTypes.STRING(60),
    allowNull: true
  },
  estadoAprobacion: {
    type: DataTypes.ENUM('PENDIENTE', 'APROBADO', 'RECHAZADO'),
    defaultValue: 'PENDIENTE'
  }
}, { tableName: 'venta', timestamps: false });

const DetalleVentaProducto = sequelize.define('detalleventaproducto', {
  idDetalleVenta: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  idVenta: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  idVariante: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  cantidad: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 1
  },
  precioUnitario: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false
  },
  subtotal: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false
  },
  observaciones: {
    type: DataTypes.STRING(255)
  }
}, { tableName: 'detalleventaproducto', timestamps: false });

const FichaTecnica = sequelize.define('fichatecnica', {
  idFichaTecnica: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    field: 'idFichaTecnica'
  },
  id: {
    type: DataTypes.VIRTUAL,
    get() {
      return this.idFichaTecnica;
    }
  },
  idProducto: {
    type: DataTypes.INTEGER,
    allowNull: true,
    defaultValue: null
  },
  idInsumo: {
    type: DataTypes.INTEGER,
    allowNull: true,
    defaultValue: null
  },
  idVariante: {
    type: DataTypes.INTEGER,
    allowNull: true
  },
  tipo: {
    type: DataTypes.STRING(20),
    defaultValue: 'PRODUCTO'
  },
  descripcion: {
    type: DataTypes.TEXT
  },
  procedimiento: {
    type: DataTypes.TEXT
  },
  tiempoPreparacion: {
    type: DataTypes.INTEGER,
    defaultValue: 0
  },
  rendimiento: {
    type: DataTypes.STRING(100)
  },
  especificaciones: {
    type: DataTypes.TEXT
  },
  caracteristicas: {
    type: DataTypes.TEXT
  },
  informacionNutricional: {
    type: DataTypes.TEXT
  },
  condicionesAlmacenamiento: {
    type: DataTypes.TEXT
  },
  vidaUtil: {
    type: DataTypes.STRING(100)
  },
  observaciones: {
    type: DataTypes.TEXT
  },
  versionActual: {
    type: DataTypes.INTEGER,
    defaultValue: 1
  },
  fechaInicioVigencia: {
    type: DataTypes.DATE,
    allowNull: true
  },
  versionesAnteriores: {
    type: DataTypes.TEXT('long'),
    allowNull: true
  },
  estado: {
    type: DataTypes.TINYINT,
    defaultValue: 1
  },
  fechaCreacion: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW
  }
}, { tableName: 'fichatecnica', timestamps: false });

const DetalleFichaInsumo = sequelize.define('detallefichainsumo', {
  idDetalleFicha: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  idFichaTecnica: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  idInsumo: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  cantidad: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false
  },
  unidadMedida: {
    type: DataTypes.STRING(30),
    allowNull: true
  }
}, { tableName: 'detallefichainsumo', timestamps: false });

const Compra = sequelize.define('compra', {
  idCompra: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    field: 'idCompra'
  },
  id: {
    type: DataTypes.VIRTUAL,
    get() {
      return this.idCompra;
    }
  },
  idProveedor: {
    type: DataTypes.INTEGER,
    allowNull: true
  },
  numeroFactura: {
    type: DataTypes.STRING(100),
    allowNull: true
  },
  fechaFactura: {
    type: DataTypes.DATEONLY,
    allowNull: true
  },
  fechaCompra: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW
  },
  subtotal: {
    type: DataTypes.DECIMAL(12, 2),
    defaultValue: 0
  },
  iva: {
    type: DataTypes.DECIMAL(12, 2),
    defaultValue: 0
  },
  total: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false
  },
  incluyeIva: {
    type: DataTypes.TINYINT,
    defaultValue: 0
  },
  estado: {
    type: DataTypes.STRING(30),
    defaultValue: 'RECIBIDA'
  },
  motivoCancelacion: {
    type: DataTypes.STRING(500)
  },
  detallesCancelacion: {
    type: DataTypes.TEXT
  },
  usuarioCancelacionId: {
    type: DataTypes.INTEGER
  },
  fechaCancelacion: {
    type: DataTypes.DATE
  }
}, { tableName: 'compra', timestamps: false });

const DetalleCompraInsumo = sequelize.define('detallecomprainsumo', {
  idDetalleCompra: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  idCompra: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  idInsumo: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  cantidad: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false
  },
  precioUnitario: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false
  },
  subtotal: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false
  },
  iva: {
    type: DataTypes.DECIMAL(12, 2),
    defaultValue: 0.00
  },
  porcentajeIva: {
    type: DataTypes.DECIMAL(5, 2),
    defaultValue: 0.00
  },
  incluyeIva: {
    type: DataTypes.TINYINT,
    defaultValue: 0
  },
  lotes: {
    type: DataTypes.TEXT
  },
  numeroLote: {
    type: DataTypes.STRING(100)
  },
  fechaVencimiento: {
    type: DataTypes.DATEONLY
  }
}, { tableName: 'detallecomprainsumo', timestamps: false });

const LoteInsumo = sequelize.define('loteinsumo', {
  idLote: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    field: 'idLote'
  },
  id: {
    type: DataTypes.VIRTUAL,
    get() {
      return this.idLote;
    }
  },
  idInsumo: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  idCompra: {
    type: DataTypes.INTEGER,
    allowNull: true
  },
  numeroLote: {
    type: DataTypes.STRING(100),
    allowNull: false
  },
  cantidad: {
    type: DataTypes.DECIMAL(10, 2),
    defaultValue: 0
  },
  cantidadDisponible: {
    type: DataTypes.DECIMAL(10, 2),
    defaultValue: 0
  },
  fechaVencimiento: {
    type: DataTypes.DATEONLY,
    allowNull: true
  },
  fechaCreacion: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW
  },
  estado: {
    type: DataTypes.STRING(30),
    defaultValue: 'ACTIVO'
  }
}, { tableName: 'loteinsumo', timestamps: false });


// Relationships / Associations
User.belongsTo(Role, { foreignKey: 'idRol', as: 'rolInfo' });
Role.hasMany(User, { foreignKey: 'idRol' });

User.belongsToMany(Role, { through: UsuarioRol, foreignKey: 'idUsuario', otherKey: 'idRol', as: 'rolesAsignados' });
Role.belongsToMany(User, { through: UsuarioRol, foreignKey: 'idRol', otherKey: 'idUsuario', as: 'usuariosAsignados' });

User.hasOne(Cliente, { foreignKey: 'idUsuario', as: 'clienteInfo' });
Cliente.belongsTo(User, { foreignKey: 'idUsuario', as: 'usuario' });

Role.belongsToMany(Permiso, { through: RolPermiso, foreignKey: 'idRol', otherKey: 'idPermiso', as: 'permisos' });
Permiso.belongsToMany(Role, { through: RolPermiso, foreignKey: 'idPermiso', otherKey: 'idRol' });

Insumo.belongsTo(CategoriaInsumo, { foreignKey: 'idCategoriaInsumo', as: 'categoria' });
CategoriaInsumo.hasMany(Insumo, { foreignKey: 'idCategoriaInsumo' });

Insumo.belongsTo(Proveedor, { foreignKey: 'idProveedor', as: 'proveedor' });
Proveedor.hasMany(Insumo, { foreignKey: 'idProveedor' });

Proveedor.belongsTo(TipoProveedor, { foreignKey: 'idTipoProveedor', as: 'tipoProveedor' });
Proveedor.belongsTo(TipoDocumento, { foreignKey: 'idTipoDocumento', as: 'tipoDocumento' });

InsumoPreparado.hasMany(DetalleInsumoPreparadoInsumo, { foreignKey: 'idPreparado', as: 'detalles' });
DetalleInsumoPreparadoInsumo.belongsTo(InsumoPreparado, { foreignKey: 'idPreparado' });
DetalleInsumoPreparadoInsumo.belongsTo(Insumo, { foreignKey: 'idInsumo', as: 'insumo' });

Trazabilidad.belongsTo(Insumo, { foreignKey: 'idInsumo', as: 'insumo' });
Trazabilidad.belongsTo(User, { foreignKey: 'usuarioId', as: 'usuario' });

Product.belongsTo(CategoriaProducto, { foreignKey: 'idCategoriaProducto', as: 'categoriaProducto' });
CategoriaProducto.hasMany(Product, { foreignKey: 'idCategoriaProducto' });
Product.belongsTo(Insumo, { foreignKey: 'idInsumoInventario', as: 'insumoInventario' });
Insumo.hasMany(Product, { foreignKey: 'idInsumoInventario', as: 'productosReventa' });

Venta.belongsTo(Cliente, { foreignKey: 'idCliente', as: 'cliente' });
Venta.belongsTo(User, { foreignKey: 'idUsuario', as: 'usuario' });
Venta.hasMany(DetalleVentaProducto, { foreignKey: 'idVenta', as: 'detalles' });
DetalleVentaProducto.belongsTo(Venta, { foreignKey: 'idVenta' });

FichaTecnica.hasMany(DetalleFichaInsumo, { foreignKey: 'idFichaTecnica', as: 'detalles', onDelete: 'CASCADE' });
DetalleFichaInsumo.belongsTo(FichaTecnica, { foreignKey: 'idFichaTecnica', onDelete: 'CASCADE' });
DetalleFichaInsumo.belongsTo(Insumo, { foreignKey: 'idInsumo', as: 'insumo', onDelete: 'CASCADE' });
FichaTecnica.belongsTo(Product, { foreignKey: 'idProducto', as: 'producto' });
Product.hasOne(FichaTecnica, { foreignKey: 'idProducto', as: 'fichaTecnica' });
FichaTecnica.belongsTo(Insumo, { foreignKey: 'idInsumo', as: 'insumoInfo', onDelete: 'CASCADE' });
Insumo.hasMany(FichaTecnica, { foreignKey: 'idInsumo', as: 'fichasTecnicas', onDelete: 'CASCADE' });
Insumo.hasMany(DetalleFichaInsumo, { foreignKey: 'idInsumo', as: 'usosEnFichas', onDelete: 'CASCADE' });
FichaTecnica.belongsTo(InsumoPreparado, { foreignKey: 'idInsumo', as: 'insumoPreparado' });
InsumoPreparado.hasOne(FichaTecnica, { foreignKey: 'idInsumo', as: 'fichaTecnica' });

Compra.belongsTo(Proveedor, { foreignKey: 'idProveedor', as: 'proveedor' });
Proveedor.hasMany(Compra, { foreignKey: 'idProveedor' });
Compra.hasMany(DetalleCompraInsumo, { foreignKey: 'idCompra', as: 'detalles' });
DetalleCompraInsumo.belongsTo(Compra, { foreignKey: 'idCompra' });
DetalleCompraInsumo.belongsTo(Insumo, { foreignKey: 'idInsumo', as: 'insumo' });

Compra.belongsTo(User, { foreignKey: 'usuarioCancelacionId', as: 'usuarioCancelacion' });
Compra.hasMany(LoteInsumo, { foreignKey: 'idCompra', as: 'lotes' });
LoteInsumo.belongsTo(Compra, { foreignKey: 'idCompra', as: 'compra' });
Insumo.hasMany(LoteInsumo, { foreignKey: 'idInsumo', as: 'lotes' });
LoteInsumo.belongsTo(Insumo, { foreignKey: 'idInsumo', as: 'insumo' });


const Evento = sequelize.define('evento', {
  idEvento: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    field: 'idEvento'
  },
  id: {
    type: DataTypes.VIRTUAL,
    get() {
      return this.idEvento;
    }
  },
  idProducto: {
    type: DataTypes.INTEGER,
    allowNull: true
  },
  tipoEvento: {
    type: DataTypes.STRING(50)
  },
  descuento: {
    type: DataTypes.DECIMAL(10, 2)
  },
  nuevoPrecio: {
    type: DataTypes.DECIMAL(10, 2)
  },
  accionInsumo: {
    type: DataTypes.STRING(20)
  },
  insumosAsociados: {
    type: DataTypes.TEXT // JSON stringified array of insumos
  },
  productosAsociados: {
    type: DataTypes.TEXT // JSON stringified array of products with individual prices
  },
  icono: {
    type: DataTypes.STRING(50),
    allowNull: true
  },
  imagen: {
    type: DataTypes.STRING(500),
    allowNull: true
  },
  nombreEvento: {
    type: DataTypes.STRING(120),
    allowNull: false
  },
  descripcion: {
    type: DataTypes.TEXT
  },
  fechaInicio: {
    type: DataTypes.DATEONLY,
    allowNull: true
  },
  fechaFin: {
    type: DataTypes.DATEONLY,
    allowNull: true
  },
  estado: {
    type: DataTypes.TINYINT,
    defaultValue: 1
  }
}, { tableName: 'evento', timestamps: false });

// Adicion está unificada directamente en la tabla insumo
const Adicion = Insumo;

const Variante = sequelize.define('variante', {
  idVariante: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    field: 'idVariante'
  },
  id: {
    type: DataTypes.VIRTUAL,
    get() {
      return this.idVariante;
    }
  },
  idProducto: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  nombre: {
    type: DataTypes.STRING(80),
    allowNull: false
  },
  descripcion: {
    type: DataTypes.TEXT,
    allowNull: true
  },
  precio: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false
  },
  imagen: {
    type: DataTypes.STRING(255),
    allowNull: true
  },
  estado: {
    type: DataTypes.TINYINT,
    defaultValue: 1
  },
  idEvento: {
    type: DataTypes.INTEGER,
    allowNull: true,
    defaultValue: null
  },
  creadaPorEvento: {
    type: DataTypes.TINYINT,
    allowNull: false,
    defaultValue: 0
  }
}, { tableName: 'variante', timestamps: false });

const VarianteInsumo = sequelize.define('varianteinsumo', {
  idVarianteInsumo: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    field: 'idVarianteInsumo'
  },
  id: {
    type: DataTypes.VIRTUAL,
    get() {
      return this.idVarianteInsumo;
    }
  },
  idVariante: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  tipoAccion: {
    type: DataTypes.ENUM('AGREGAR', 'REEMPLAZAR', 'MODIFICAR_CANTIDAD', 'QUITAR'),
    defaultValue: 'AGREGAR',
    allowNull: false
  },
  idInsumo: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  idInsumoReemplazado: {
    type: DataTypes.INTEGER,
    allowNull: true
  },
  cantidad: {
    type: DataTypes.DECIMAL(10, 3),
    allowNull: false,
    defaultValue: 1.000
  },
  unidadMedida: {
    type: DataTypes.STRING(20),
    allowNull: false,
    defaultValue: 'und'
  },
  observaciones: {
    type: DataTypes.STRING(255),
    allowNull: true
  }
}, { tableName: 'variante_insumo', timestamps: false });

const Descuento = sequelize.define('descuento', {
  idDescuento: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    field: 'idDescuento'
  },
  id: {
    type: DataTypes.VIRTUAL,
    get() {
      return this.idDescuento;
    }
  },
  idEvento: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  nombreDescuento: {
    type: DataTypes.STRING(120),
    allowNull: false
  },
  tipoDescuento: {
    type: DataTypes.ENUM('PORCENTAJE', 'VALOR FIJO'),
    allowNull: false
  },
  porcentaje: {
    type: DataTypes.DECIMAL(5, 2)
  },
  valorFijo: {
    type: DataTypes.DECIMAL(10, 2)
  },
  estado: {
    type: DataTypes.TINYINT,
    defaultValue: 1
  }
}, { tableName: 'descuento', timestamps: false });

const Pago = sequelize.define('pago', {
  idPago: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    field: 'idPago'
  },
  id: {
    type: DataTypes.VIRTUAL,
    get() {
      return this.idPago;
    }
  },
  idVenta: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  metodoPago: {
    type: DataTypes.STRING(50),
    allowNull: false
  },
  referenciaExterna: {
    type: DataTypes.STRING(120)
  },
  monto: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false
  },
  fechaPago: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW
  },
  estado: {
    type: DataTypes.ENUM('PENDIENTE', 'APROBADO', 'RECHAZADO'),
    defaultValue: 'APROBADO'
  }
}, { tableName: 'pago', timestamps: false });

const Devolucion = sequelize.define('devolucion', {
  datosReembolso: {
    type: DataTypes.TEXT,
    allowNull: true
  },
  estadoReembolso: {
    type: DataTypes.STRING(40),
    allowNull: true
  },
  referenciaReembolso: {
    type: DataTypes.STRING(150),
    allowNull: true
  },
  idVentaReemplazo: {
    type: DataTypes.INTEGER,
    allowNull: true
  },
  codigoVentaReemplazo: {
    type: DataTypes.STRING(60),
    allowNull: true
  },
  idDevolucion: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    field: 'idDevolucion'
  },
  id: {
    type: DataTypes.VIRTUAL,
    get() {
      return this.idDevolucion;
    }
  },
  idVenta: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  idCliente: {
    type: DataTypes.INTEGER,
    allowNull: true
  },
  motivo: {
    type: DataTypes.STRING(255),
    allowNull: false
  },
  tipoResolucion: {
    type: DataTypes.STRING(50),
    defaultValue: 'CAMBIO_PRODUCTO'
  },
  productosDevueltos: {
    type: DataTypes.TEXT,
    allowNull: true
  },
  productosReemplazo: {
    type: DataTypes.TEXT('long'),
    allowNull: true
  },
  ajusteValor: {
    type: DataTypes.TEXT,
    allowNull: true
  },
  valorDevuelto: {
    type: DataTypes.DECIMAL(12, 2),
    defaultValue: 0
  },
  descripcion: {
    type: DataTypes.TEXT,
    allowNull: true
  },
  evidencia: {
    type: DataTypes.STRING(500),
    allowNull: true
  },
  fecha: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW
  },
  estado: {
    type: DataTypes.STRING(50),
    defaultValue: 'PENDIENTE'
  },
  motivoRechazo: {
    type: DataTypes.TEXT,
    allowNull: true
  },
  accionRealizada: {
    type: DataTypes.TEXT,
    allowNull: true
  },
  fechaResolucion: {
    type: DataTypes.DATE,
    allowNull: true
  },
  usuarioResolucionId: {
    type: DataTypes.INTEGER,
    allowNull: true
  }
}, { tableName: 'devolucion', timestamps: false });

const DetalleVentaAdicion = sequelize.define('detalleventaadicion', {
  idDetalleVentaAdicion: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  idDetalleVenta: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  idAdicion: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  cantidad: {
    type: DataTypes.INTEGER,
    defaultValue: 1
  },
  precio: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false
  },
  subtotal: {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: false
  }
}, { tableName: 'detalleventaadicion', timestamps: false });

const Pedido = sequelize.define('pedido', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  clienteId: {
    type: DataTypes.INTEGER
  },
  items: {
    type: DataTypes.TEXT
  },
  total: {
    type: DataTypes.DECIMAL(10, 2),
    allowNull: false
  },
  estado: {
    type: DataTypes.STRING,
    defaultValue: 'pendiente'
  },
  metodoPago: {
    type: DataTypes.STRING,
    defaultValue: 'efectivo'
  },
  fechaCreacion: {
    type: DataTypes.DATE
  }
}, { tableName: 'pedido', timestamps: false });

const Resena = sequelize.define('resena', {
  idResena: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    field: 'idResena'
  },
  idProducto: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  idUsuario: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  puntuacion: {
    type: DataTypes.TINYINT,
    allowNull: false,
    defaultValue: 5
  },
  comentario: {
    type: DataTypes.TEXT
  },
  fechaResena: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW
  },
  estado: {
    type: DataTypes.TINYINT,
    defaultValue: 1
  }
}, { tableName: 'resena', timestamps: false });

// Additional Relationships
Insumo.hasMany(DetalleVentaAdicion, { foreignKey: 'idAdicion', as: 'ventasAdiciones' });

Variante.belongsTo(Product, { foreignKey: 'idProducto', as: 'producto' });
Product.hasMany(Variante, { foreignKey: 'idProducto', as: 'variantes' });

Variante.belongsTo(Evento, { foreignKey: 'idEvento', as: 'evento', onDelete: 'SET NULL' });
Evento.hasMany(Variante, { foreignKey: 'idEvento', as: 'variantesCreadas' });

FichaTecnica.belongsTo(Variante, { foreignKey: 'idVariante', as: 'variante' });
Variante.hasMany(FichaTecnica, { foreignKey: 'idVariante', as: 'fichasTecnicas' });

Descuento.belongsTo(Evento, { foreignKey: 'idEvento', as: 'evento' });
Evento.hasMany(Descuento, { foreignKey: 'idEvento' });

Evento.belongsTo(Product, { foreignKey: 'idProducto', as: 'producto' });
Product.hasMany(Evento, { foreignKey: 'idProducto', as: 'eventos' });

Venta.belongsTo(Descuento, { foreignKey: 'idDescuento', as: 'descuento' });

Pago.belongsTo(Venta, { foreignKey: 'idVenta', as: 'venta' });
Venta.hasMany(Pago, { foreignKey: 'idVenta', as: 'pagos' });

Devolucion.belongsTo(Venta, { foreignKey: 'idVenta', as: 'venta' });
Venta.hasMany(Devolucion, { foreignKey: 'idVenta', as: 'devoluciones' });
Devolucion.belongsTo(Cliente, { foreignKey: 'idCliente', as: 'cliente' });
Cliente.hasMany(Devolucion, { foreignKey: 'idCliente', as: 'devoluciones' });
Devolucion.belongsTo(User, { foreignKey: 'usuarioResolucionId', as: 'usuarioResolucion' });

DetalleVentaAdicion.belongsTo(DetalleVentaProducto, { foreignKey: 'idDetalleVenta', as: 'detalleVenta' });
DetalleVentaProducto.hasMany(DetalleVentaAdicion, { foreignKey: 'idDetalleVenta', as: 'adiciones' });
DetalleVentaAdicion.belongsTo(Insumo, { foreignKey: 'idAdicion', as: 'insumo' });
DetalleVentaAdicion.belongsTo(Insumo, { foreignKey: 'idAdicion', as: 'adicion' });

DetalleVentaProducto.belongsTo(Variante, { foreignKey: 'idVariante', as: 'variante' });

Variante.hasMany(VarianteInsumo, { foreignKey: 'idVariante', as: 'insumosModificados' });
VarianteInsumo.belongsTo(Variante, { foreignKey: 'idVariante', as: 'variante' });
VarianteInsumo.belongsTo(Insumo, { foreignKey: 'idInsumo', as: 'insumo' });
VarianteInsumo.belongsTo(Insumo, { foreignKey: 'idInsumoReemplazado', as: 'insumoReemplazado' });

Pedido.belongsTo(Cliente, { foreignKey: 'clienteId', as: 'cliente' });

// Resena associations
Resena.belongsTo(Product, { foreignKey: 'idProducto', as: 'producto' });
Product.hasMany(Resena, { foreignKey: 'idProducto', as: 'resenas' });
Resena.belongsTo(User, { foreignKey: 'idUsuario', as: 'usuario' });
User.hasMany(Resena, { foreignKey: 'idUsuario', as: 'resenas' });

// Modelo relacional diferenciado para Combos (Ítems 97 y 106)
const ComboProducto = sequelize.define('detallecombo', {
  idDetalleCombo: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    field: 'idDetalleCombo'
  },
  idCombo: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  idProducto: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  cantidad: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 1
  },
  esOpcional: {
    type: DataTypes.TINYINT,
    defaultValue: 0
  },
  grupoSeleccion: {
    type: DataTypes.STRING(80),
    allowNull: true
  }
}, { tableName: 'detallecombo', timestamps: false });

Product.hasMany(ComboProducto, { foreignKey: 'idCombo', as: 'itemsCombo', onDelete: 'CASCADE' });
ComboProducto.belongsTo(Product, { foreignKey: 'idCombo', as: 'combo' });
ComboProducto.belongsTo(Product, { foreignKey: 'idProducto', as: 'productoComponente' });

// Modelo Empleado para Subproceso Gestión de Empleados
const Empleado = sequelize.define('empleado', {
  idEmpleado: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  nombre: {
    type: DataTypes.STRING(100),
    allowNull: false
  },
  apellidos: {
    type: DataTypes.STRING(100),
    allowNull: false
  },
  tipoDocumento: {
    type: DataTypes.STRING(20),
    defaultValue: 'C.C.'
  },
  numeroDocumento: {
    type: DataTypes.STRING(50),
    allowNull: false,
    unique: true
  },
  telefono: {
    type: DataTypes.STRING(30)
  },
  correo: {
    type: DataTypes.STRING(150)
  },
  direccion: {
    type: DataTypes.STRING(255)
  },
  cargo: {
    type: DataTypes.STRING(100),
    allowNull: false
  },
  fechaContratacion: {
    type: DataTypes.DATEONLY
  },
  fechaInicio: {
    type: DataTypes.DATEONLY
  },
  fechaFin: {
    type: DataTypes.DATEONLY
  },
  tipoContrato: {
    type: DataTypes.STRING(50),
    defaultValue: 'Término Fijo'
  },
  salario: {
    type: DataTypes.DECIMAL(12, 2),
    defaultValue: 0.00
  },
  turno: {
    type: DataTypes.STRING(50),
    defaultValue: 'Completo'
  },
  estado: {
    type: DataTypes.STRING(20),
    defaultValue: 'Activo'
  },
  eliminado: {
    type: DataTypes.TINYINT,
    defaultValue: 0
  },
  idUsuario: {
    type: DataTypes.INTEGER,
    allowNull: true
  },
  foto: {
    type: DataTypes.TEXT,
    allowNull: true
  }
}, { tableName: 'empleado', timestamps: false });

Empleado.belongsTo(User, { foreignKey: 'idUsuario', as: 'usuario' });
User.hasOne(Empleado, { foreignKey: 'idUsuario', as: 'empleadoInfo' });

module.exports = {
  sequelize,
  Role,
  Permiso,
  RolPermiso,
  UsuarioRol,
  User,
  Cliente,
  Empleado,
  CategoriaInsumo,
  TipoProveedor,
  TipoDocumento,
  Proveedor,
  Insumo,
  InsumoPreparado,
  DetalleInsumoPreparadoInsumo,
  Trazabilidad,
  Product,
  ComboProducto,
  CategoriaProducto,
  Venta,
  DetalleVentaProducto,
  FichaTecnica,
  DetalleFichaInsumo,
  Compra,
  DetalleCompraInsumo,
  LoteInsumo,
  Evento,
  Adicion,
  Variante,
  VarianteInsumo,
  Descuento,
  Pago,
  Devolucion,
  DetalleVentaAdicion,
  Pedido,
  Resena
};
