const crypto = require('crypto');
const pool = require('../db');
const drive = require('../libs/driveBackups.libs');

const MAX_PENDIENTES = 200;            // en total: el registro es abierto, no debe crecer sin límite
const MAX_PENDIENTES_POR_CLIENTE = 3;
const MAX_BYTES = 50 * 1024 ** 3;

const COLUMNAS = `id, client_id, client_name, estado, LEFT(clave_hash, 8) AS huella,
    subido_1_en, subido_1_bytes::float8, subido_2_en, subido_2_bytes::float8,
    creado_en, ultimo_contacto, decidido_en, decidido_por`;

// ------------------------------------------------------------------ instalaciones (faqture-api)

const leerSolicitud = (req) => {
    const clave = req.headers['x-client-key'];
    const { client_id, client_name, horario, tamano } = req.body || {};
    if (typeof clave !== 'string' || !/^[\w-]{43}$/.test(clave)) return { error: 'Falta la clave de la instalación' };
    if (typeof client_id !== 'string' || !/^[\w-]{8,100}$/.test(client_id)) return { error: 'client_id no es válido' };
    if (horario !== 1 && horario !== 2) return { error: 'horario debe ser 1 o 2' };
    if (!Number.isSafeInteger(tamano) || tamano < 1 || tamano > MAX_BYTES) return { error: 'tamano no es válido' };
    return {
        client_id, horario, tamano,
        client_name: typeof client_name === 'string' ? client_name.trim().slice(0, 200) : '',
        // Clave aleatoria de 256 bits: basta SHA-256, y buscar por el hash no revela nada por tiempo.
        clave_hash: crypto.createHash('sha256').update(clave).digest('hex'),
    };
};

const buscarInstalacion = async ({ client_id, clave_hash, client_name }) => {
    const { rows } = await pool.query(
        `UPDATE faqture_backups_clientes
         SET ultimo_contacto = NOW(), client_name = COALESCE(NULLIF($3, ''), client_name)
         WHERE client_id = $1 AND clave_hash = $2 RETURNING *`,
        [client_id, clave_hash, client_name]
    );
    return rows[0] || null;
};

const registrarInstalacion = async ({ client_id, clave_hash, client_name }) => {
    const { rowCount } = await pool.query(
        `INSERT INTO faqture_backups_clientes (client_id, clave_hash, client_name)
         SELECT $1::varchar, $2::char(64), NULLIF($3, '')
         WHERE (SELECT COUNT(*) FROM faqture_backups_clientes WHERE estado = 'PENDIENTE') < $4
           AND (SELECT COUNT(*) FROM faqture_backups_clientes WHERE estado = 'PENDIENTE' AND client_id = $1::varchar) < $5
         ON CONFLICT (client_id, clave_hash) DO NOTHING`,
        [client_id, clave_hash, client_name, MAX_PENDIENTES, MAX_PENDIENTES_POR_CLIENTE]
    );
    return rowCount > 0;
};

// Responde y devuelve false si la instalación no puede continuar.
const exigirAprobada = (instalacion, res) => {
    if (instalacion.estado === 'APROBADO') return true;
    if (instalacion.estado === 'PENDIENTE') res.status(202).json({ estado: 'PENDIENTE' });
    else res.status(403).json({ estado: 'REVOCADO', message: 'TSI revocó los backups de esta instalación' });
    return false;
};

const fallaDrive = (res, error) => {
    // Solo el mensaje: el objeto de error de Google incluye los tokens de la petición.
    console.error('[BACKUPS] Google Drive:', error.message);
    res.status(502).json({ message: 'El servidor no pudo comunicarse con Google Drive' });
};

const pedirSubida = async (req, res) => {
    const solicitud = leerSolicitud(req);
    if (solicitud.error) return res.status(400).json({ message: solicitud.error });
    const { nombre } = req.body;
    if (typeof nombre !== 'string' || !/^[^\\/\x00-\x1f]{1,150}$/.test(nombre)) {
        return res.status(400).json({ message: 'nombre no es válido' });
    }
    let instalacion;
    try {
        instalacion = await buscarInstalacion(solicitud);
        if (!instalacion) {
            const registrada = await registrarInstalacion(solicitud);
            return registrada
                ? res.status(202).json({ estado: 'PENDIENTE' })
                : res.status(429).json({ message: 'Hay demasiadas solicitudes pendientes de aprobación' });
        }
    } catch (error) {
        console.error('[BACKUPS]', error.message);
        return res.status(500).json({ message: 'Error interno' });
    }
    if (!exigirAprobada(instalacion, res)) return;
    if (!drive.driveConfigurado()) return res.status(503).json({ message: 'Falta configurar Google Drive en el servidor' });

    try {
        const nombreCarpeta = `${instalacion.client_name || 'Sin nombre'} - ${instalacion.client_id.slice(0, 8)}`;
        const carpetaId = await drive.asegurarCarpeta(instalacion.carpeta_id, nombreCarpeta);
        if (carpetaId !== instalacion.carpeta_id) {
            await pool.query('UPDATE faqture_backups_clientes SET carpeta_id = $1 WHERE id = $2', [carpetaId, instalacion.id]);
        }
        const url = await drive.abrirSubida({ carpetaId, horario: solicitud.horario, nombre, tamano: solicitud.tamano });
        res.json({ estado: 'APROBADO', url });
    } catch (error) {
        fallaDrive(res, error);
    }
};

const confirmarSubida = async (req, res) => {
    const solicitud = leerSolicitud(req);
    if (solicitud.error) return res.status(400).json({ message: solicitud.error });
    const { horario, tamano } = solicitud;
    const { md5 } = req.body;
    if (typeof md5 !== 'string' || !/^[0-9a-f]{32}$/.test(md5)) return res.status(400).json({ message: 'md5 no es válido' });
    try {
        const instalacion = await buscarInstalacion(solicitud);
        if (!instalacion) return res.status(403).json({ message: 'Instalación no registrada' });
        if (!exigirAprobada(instalacion, res)) return;
        const archivo = instalacion.carpeta_id && await drive.buscarBackup(instalacion.carpeta_id, horario);
        if (!archivo || archivo.md5Checksum !== md5 || Number(archivo.size) !== tamano) {
            return res.status(409).json({ message: 'El archivo en Google Drive no coincide con el enviado' });
        }
        await pool.query(
            `UPDATE faqture_backups_clientes SET subido_${horario}_en = NOW(), subido_${horario}_bytes = $1 WHERE id = $2`,
            [tamano, instalacion.id]
        );
        res.json({ ok: true });
    } catch (error) {
        fallaDrive(res, error);
    }
};

// ------------------------------------------------------------------ panel (ADMINISTRADOR)

const listarInstalaciones = async (req, res) => {
    try {
        const { rows } = await pool.query(
            `SELECT ${COLUMNAS} FROM faqture_backups_clientes
             ORDER BY (estado = 'PENDIENTE') DESC, client_name NULLS LAST, id`
        );
        res.json({ drive_configurado: drive.driveConfigurado(), instalaciones: rows });
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

const cambiarEstado = (estado) => async (req, res) => {
    try {
        const { rows } = await pool.query(
            `UPDATE faqture_backups_clientes SET estado = $1, decidido_en = NOW(), decidido_por = $2
             WHERE id = $3 RETURNING ${COLUMNAS}`,
            [estado, req.userName || null, Number(req.params.id)]
        );
        if (!rows.length) return res.status(404).json({ message: 'Instalación no encontrada' });
        res.json(rows[0]);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

module.exports = {
    pedirSubida,
    confirmarSubida,
    listarInstalaciones,
    aprobar: cambiarEstado('APROBADO'),
    revocar: cambiarEstado('REVOCADO'),
};
