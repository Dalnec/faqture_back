const { parseJsonField } = require('../json.libs');
const { DOCUMENT_TYPES, keyOfRow, isNoteType } = require('./documentKey');
const { RunError } = require('./errors');
const { normalizeFaqtureDocument } = require('./normalizeDocument');
const { collectNormalized } = require('./coverage');

/** El JSON de cada comprobante pesa varios KB: se lee por páginas para no cargar el mes entero en memoria. */
const PAGE_SIZE = 500;

/** Lectura de `${tenant}.document`. Solo SELECT. */
const createFaqtureDocuments = (pool) => {
    const table = (tenant) => {
        if (!/^[a-zA-Z0-9_]+$/.test(tenant)) throw new RunError('El tenant de la empresa no es válido');
        return `"${tenant}".document`;
    };

    /** Último id registrado: lo posterior llegó durante la corrida. */
    const lastId = async (tenant) => {
        const { rows } = await pool.query(`SELECT COALESCE(MAX(id_document), 0) AS id FROM ${table(tenant)}`);
        return Number(rows[0].id);
    };

    /** Comprobantes que las notas citan solo por `external_id`: { external_id → afectado }. */
    const resolveAffected = async (tenant, rows) => {
        const ids = rows.filter((row) => isNoteType(row.documentType)).map((row) => {
            const cited = parseJsonField(row.json_format, {}).documento_afectado;
            return cited?.external_id && !cited.serie_documento ? cited.external_id : null;
        }).filter(Boolean);
        if (!ids.length) return new Map();
        const found = await pool.query(
            `SELECT external_id, type AS "documentType", serie AS series, numero AS number,
                    TO_CHAR(date, 'YYYY-MM-DD') AS "issueDate"
               FROM ${table(tenant)} WHERE external_id = ANY($1::text[])`,
            [ids],
        );
        return new Map(found.rows.map((row) => [row.external_id, row]));
    };

    const collect = async ({ tenant, taxId }, dateFrom, dateTo) => {
        const results = [];
        for (let after = 0; ;) {
            const { rows } = await pool.query(
                `SELECT id_document AS id, type AS "documentType", serie AS series, numero AS number,
                        TO_CHAR(date, 'YYYY-MM-DD') AS "issueDate", amount AS total, states AS status, json_format,
                        customer_number AS "customerNumber", customer AS "customerName"
                   FROM ${table(tenant)}
                  WHERE id_document > $1 AND date >= $2::date AND date < $3::date + 1 AND type = ANY($4::text[])
                  ORDER BY id_document
                  LIMIT ${PAGE_SIZE}`,
                [after, dateFrom, dateTo, DOCUMENT_TYPES],
            );
            const affected = await resolveAffected(tenant, rows);
            for (const row of rows) {
                const citedId = parseJsonField(row.json_format, {}).documento_afectado?.external_id;
                results.push(normalizeFaqtureDocument(row, taxId, affected.get(citedId)));
            }
            if (rows.length < PAGE_SIZE) return collectNormalized(results);
            after = rows[rows.length - 1].id;
        }
    };

    /** Los que sí existen con cualquier fecha: clave → fecha de emisión. */
    const findIssued = async ({ tenant, taxId }, wanted) => {
        const found = new Map();
        if (!wanted.length) return found;
        const keys = new Set(wanted.map(({ key }) => key));
        const { rows } = await pool.query(
            `SELECT d.type AS "documentType", d.serie AS series, d.numero AS number, TO_CHAR(d.date, 'YYYY-MM-DD') AS "issueDate"
               FROM ${table(tenant)} d
               JOIN UNNEST($1::text[], $2::bigint[]) AS w(series, number) ON UPPER(d.serie) = w.series AND d.numero = w.number`,
            [wanted.map(({ series }) => series), wanted.map(({ number }) => number)],
        );
        for (const row of rows) {
            const key = keyOfRow(taxId, row);
            if (keys.has(key)) found.set(key, row.issueDate);
        }
        return found;
    };

    return { lastId, collect, findIssued };
};

module.exports = { createFaqtureDocuments };
