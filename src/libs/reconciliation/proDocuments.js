const { DOCUMENT_TYPES, keyOfRow } = require('./documentKey');
const { RunError } = require('./errors');
const { normalizeProDocument } = require('./normalizeDocument');
const { collectNormalized } = require('./coverage');

const QUERY_TIMEOUT_MS = 60000;
const LOOKUP_SIZE = 500;
const DEMO = '01'; // soap_types: 01 Demo, 02 Producción, 03 Interno

const CONNECTION_ERRORS = {
    ER_BAD_DB_ERROR: 'la base de la empresa no existe en el PRO',
    ER_ACCESS_DENIED_ERROR: 'usuario o contraseña rechazados',
    ER_DBACCESS_DENIED_ERROR: 'sin permiso sobre la base de la empresa',
};

/**
 * Lectura de la base del PRO 8 de una empresa. SOLO SELECT: además, la sesión se abre en modo de solo
 * lectura, así que el propio servidor rechazaría cualquier escritura.
 * @param {(url: string, notify: Function) => Promise<object>} connect `create_mysql_connection`
 */
const createProDocuments = (connect) => {
    /** Abre la conexión, ejecuta `work` y la cierra siempre (si no, queda una sesión SSH abierta). */
    const withConnection = async (url, work) => {
        let conn;
        try {
            // Sin `notifyError`: desactivaría el envío automático de la empresa si su base no existe.
            conn = await connect(url, ({ error }) => console.warn(`[Conciliación] PRO ${url}: ${error?.message}`));
        } catch (error) {
            const detail = CONNECTION_ERRORS[error.code] ?? error.code ?? 'sin respuesta';
            throw new RunError(`No se pudo conectar con la base del PRO (${detail})`);
        }
        let timedOut = false;
        const query = (sql, values = []) => new Promise((resolve, reject) => {
            conn.query({ sql, values, timeout: QUERY_TIMEOUT_MS }, (error, rows) => (error ? reject(error) : resolve(rows)));
        });
        try {
            await query('SET SESSION TRANSACTION READ ONLY');
            return await work(query);
        } catch (error) {
            if (error instanceof RunError) throw error;
            timedOut = error.code === 'PROTOCOL_SEQUENCE_TIMEOUT';
            console.error(`[Conciliación] Consulta al PRO ${url}: ${error.message}`);
            throw new RunError(timedOut ? 'El PRO tardó demasiado en responder' : 'No se pudo leer la base del PRO');
        } finally {
            try { if (timedOut) conn.destroy(); else conn.end(); } catch (e) { /* ya estaba cerrada */ }
        }
    };

    const lastId = (url) => withConnection(url, async (query) => {
        const rows = await query('SELECT MAX(id) AS id FROM documents');
        return Number(rows[0]?.id ?? 0);
    });

    const assertCompany = async (query, taxId) => {
        const rows = await query('SELECT number FROM companies LIMIT 1');
        const number = String(rows[0]?.number ?? '').trim();
        if (number !== taxId) throw new RunError(`El PRO configurado es del RUC ${number || 'vacío'}, no del ${taxId}: revise su URL`);
    };

    const readRange = async (query, taxId, dateFrom, dateTo) => {
        const rows = await query(
            `SELECT d.id, d.soap_type_id AS environment, d.document_type_id AS documentType, d.series, d.number,
                    CAST(d.date_of_issue AS CHAR) AS issueDate, d.currency_type_id AS currency, d.state_type_id AS status,
                    d.total_taxed AS taxable, d.total_exonerated AS exempt, d.total_unaffected AS unaffected,
                    d.total_exportation AS export, d.total_free AS free, d.total_igv AS igv,
                    d.total_plastic_bag_taxes AS icbper, d.total,
                    n.data_affected_document AS affectedJson, a.document_type_id AS affectedType, a.series AS affectedSeries,
                    a.number AS affectedNumber, CAST(a.date_of_issue AS CHAR) AS affectedDate
               FROM documents d
               LEFT JOIN notes n ON n.document_id = d.id
               LEFT JOIN documents a ON a.id = n.affected_document_id
              WHERE d.date_of_issue BETWEEN ? AND ? AND d.document_type_id IN (?)
              ORDER BY d.id`,
            [dateFrom, dateTo, DOCUMENT_TYPES],
        );
        const real = rows.filter((row) => row.environment !== DEMO);
        return collectNormalized(real.map((row) => normalizeProDocument(row, taxId)), { excludedDemo: rows.length - real.length });
    };

    /** Clave → fecha de los que sí existen, con cualquier fecha. Por serie: así usa el índice de `number`. */
    const findIssued = async (query, taxId, wanted) => {
        const found = new Map();
        const keys = new Set(wanted.map(({ key }) => key));
        const bySeries = new Map();
        for (const { series, number } of wanted) bySeries.set(series, [...(bySeries.get(series) ?? []), number]);
        for (const [series, numbers] of bySeries) {
            for (let start = 0; start < numbers.length; start += LOOKUP_SIZE) {
                const rows = await query(
                    `SELECT document_type_id AS documentType, series, number, CAST(date_of_issue AS CHAR) AS issueDate
                       FROM documents WHERE series = ? AND number IN (?) AND soap_type_id <> ?`,
                    [series, numbers.slice(start, start + LOOKUP_SIZE), DEMO],
                );
                for (const row of rows) {
                    const key = keyOfRow(taxId, row);
                    if (keys.has(key)) found.set(key, row.issueDate);
                }
            }
        }
        return found;
    };

    /**
     * Comprobantes del rango y, en la misma conexión, los que `missingFrom(collected)` diga que faltan y
     * que existen con otra fecha.
     */
    const collect = ({ url, taxId }, dateFrom, dateTo, missingFrom = () => []) => withConnection(url, async (query) => {
        await assertCompany(query, taxId);
        const collected = await readRange(query, taxId, dateFrom, dateTo);
        return { ...collected, outOfRange: await findIssued(query, taxId, missingFrom(collected)) };
    });

    return { lastId, collect };
};

module.exports = { createProDocuments };
