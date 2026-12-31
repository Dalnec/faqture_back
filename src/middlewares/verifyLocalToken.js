const pool = require('../db');
const { comparePassword } = require('../libs/auth');

/**
 * El token válido es el guardado en company.localtoken. Antes también servía cualquier bcrypt del nombre del
 * tenant, que cualquiera puede fabricar. Con LOCAL_TOKEN_STRICT=true se rechaza; sin ella se acepta, pero queda
 * en system_logs qué empresa lo usa, para corregirla antes de activar la variable.
 */
const isStrict = () => process.env.LOCAL_TOKEN_STRICT === 'true';
const reported = new Map(); // un aviso por empresa, día y token registrado: al corregirla deja de avisar

const reportUnregistered = ({ tenant, localtoken }, req) => {
    const key = `${new Date().toDateString()} ${localtoken}`;
    if (reported.get(tenant) === key) return;
    reported.set(tenant, key);
    pool.query('INSERT INTO public.system_logs (tenant, level, message, meta) VALUES ($1, $2, $3, $4)', [
        tenant, 'warn', 'Usa un token local distinto del registrado: dejará de funcionar con LOCAL_TOKEN_STRICT=true',
        { ip: req.ip, forwarded_for: req.headers['x-forwarded-for'], user_agent: req.headers['user-agent'] },
    ]).catch((error) => console.error('No se registró el uso de un token local no registrado:', error.message));
};

const verifyLocalToken = async (req, res, next) => {
    try {
        // console.log(req.headers.authorization);
        if (!req.headers.authorization) {
            return res.status(403).json({ error: 'No credentials!' });
        }
        const token = req.headers.authorization && req.headers.authorization.split(' ')[1]
        // console.log({ token });

        const tenant = req.params.tenant;
        const schema = await pool.query(`SELECT schema_name FROM information_schema.schemata WHERE schema_name = $1;`, [tenant]);
        if (!schema.rows.length) {
            return res.status(403).json({ error: 'Error credentials!' });
        }
        // console.log({ tenant });
        // console.log(schema.rows[0]);
        req.params.tenant = schema.rows[0].schema_name;

        // console.log(req.params.tenant);
        const company = await pool.query('SELECT * FROM public.company WHERE tenant = $1', [req.params.tenant]);
        if (!company.rows.length) {
            return res.status(403).json({ error: 'No company' });
        }
        req.params.company = company.rows[0].id_company
        req.params.company_number = company.rows[0].company_number

        if (!token || token !== company.rows[0].localtoken) {
            const forgeable = !isStrict() && token && await comparePassword(company.rows[0].tenant, token)
            if (!forgeable) {
                return res.status(403).json({ error: 'No valid crendentials' });
            }
            reportUnregistered(company.rows[0], req);
        }

        if (!company.rows[0].state) {
            return res.status(403).json({ error: 'Empresa Inactiva. Por favor!, Comuniquese con su proveedor' });
        }

        return next();

    } catch (error) {
        res.status(401).json({
            state: 'error',
            message: error.message,
        })
        // next();
    }
}

module.exports = { verifyLocalToken, isStrict };