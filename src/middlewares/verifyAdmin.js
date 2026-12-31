const pool = require('../db');
const { verifyToken } = require('./verifyToken');
const { verifyLocalToken } = require('./verifyLocalToken');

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

// Rutas con :tenant que leen datos de una empresa: el administrador, o quien la tiene asignada.
// user.id_company es una lista: [{ id_company, company, ... }]
const empresaPropia = [verifyToken, permitirSi(async (req) => {
    const { rows: [user] } = await pool.query('SELECT type, id_company FROM public.user WHERE id_user = $1', [req.userId ?? null]);
    if (user?.type === 'ADMINISTRADOR') return true;
    const { rows: [company] } = await pool.query('SELECT id_company FROM public.company WHERE tenant = $1', [req.params.tenant]);
    return !!company && [].concat(user?.id_company ?? []).some((item) => Number(item?.id_company ?? item) === company.id_company);
})];

// La usan el sistema de venta, con su token local, y el panel, con la sesión de un administrador.
const tokenLocalOAdmin = (req, res, next) => {
    if (req.headers.authorization) return verifyLocalToken(req, res, next);
    return soloAdmin[0](req, res, () => soloAdmin[1](req, res, next));
};

module.exports = { soloAdmin, adminOPropio, empresaPropia, tokenLocalOAdmin };
