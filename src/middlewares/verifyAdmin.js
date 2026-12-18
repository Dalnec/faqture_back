const pool = require('../db');
const { verifyToken } = require('./verifyToken');

// El tipo se lee de la BD, no del token: un usuario degradado pierde el acceso de inmediato.
const esAdministrador = async (id) => {
    const { rows } = await pool.query('SELECT type FROM public.user WHERE id_user = $1', [id ?? null]);
    return rows[0]?.type === 'ADMINISTRADOR';
};

const permitirSi = (condicion) => async (req, res, next) => {
    try {
        if (await condicion(req)) return next();
        res.status(403).json({ state: 'error', message: 'No autorizado' });
    } catch (error) {
        res.status(500).json({ state: 'error', message: error.message });
    }
};

// Usar siempre completos: verifyToken valida la sesión y deja req.userId.
const soloAdmin = [verifyToken, permitirSi((req) => esAdministrador(req.userId))];
const adminOPropio = [verifyToken, permitirSi(async (req) =>
    (req.userId != null && String(req.userId) === String(req.body.id)) || esAdministrador(req.userId))];

module.exports = { soloAdmin, adminOPropio };
