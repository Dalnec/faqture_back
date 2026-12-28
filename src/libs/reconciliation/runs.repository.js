const ACTIVE = "('PENDING', 'COLLECTING', 'EVALUATING')";
const BATCH_SIZE = 1000;

const COLUMNS = `id, id_company AS "companyId", date_from::text AS "dateFrom", date_to::text AS "dateTo", plan,
    tolerance::text, status, coverage, summary, findings_count AS "findingsCount", critical_count AS "criticalCount",
    requested_by AS "requestedBy", error_reason AS "errorReason", created_at AS "createdAt", finished_at AS "finishedAt"`;

const FINDING_COLUMNS = `document_key AS "documentKey", document_type AS "documentType", series, number,
    issue_date::text AS "issueDate", rule, severity, message, sales_origin AS "salesOrigin",
    TRIM_SCALE(sales_total)::text AS "salesTotal", TRIM_SCALE(faqture_total)::text AS "faqtureTotal",
    TRIM_SCALE(pro_total)::text AS "proTotal", TRIM_SCALE(difference)::text AS difference,
    sales_status AS "salesStatus", faqture_status AS "faqtureStatus", pro_status AS "proStatus", sunat_status AS "sunatStatus"`;

const DOCUMENT_COLUMNS = `document_key AS "documentKey", source, sales_origin AS "salesOrigin", issue_date::text AS "issueDate",
    currency_code AS "currencyCode", TRIM_SCALE(total)::text AS total, canonical_status AS "canonicalStatus", data`;

const FINDING_ORDER = `CASE severity WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1 ELSE 2 END, issue_date DESC NULLS LAST, series, number, rule`;

const documentRow = (document) => ({
    document_key: document.key,
    source: document.source,
    sales_origin: document.salesOrigin ?? null,
    issue_date: document.issueDate,
    currency_code: document.currencyCode?.slice(0, 3) ?? null,
    total: document.amounts.total,
    canonical_status: document.canonicalStatus,
    data: {
        sourceId: document.sourceId, type: document.deducedType ?? document.declaredType, declaredType: document.declaredType,
        series: document.series, number: document.number, rawStatus: document.rawStatus?.slice(0, 40) ?? null,
        amounts: document.amounts, customer: document.customer, affected: document.affected,
    },
});

const findingRow = (finding) => ({
    document_key: finding.documentKey, document_type: finding.documentType, series: finding.series, number: finding.number,
    issue_date: finding.issueDate, rule: finding.rule, severity: finding.severity, message: finding.message,
    sales_origin: finding.salesOrigin, sales_total: finding.salesTotal, faqture_total: finding.faqtureTotal,
    pro_total: finding.proTotal, difference: finding.difference, sales_status: finding.salesStatus,
    faqture_status: finding.faqtureStatus, pro_status: finding.proStatus, sunat_status: finding.sunatStatus,
});

/** `F001-00012` busca ese comprobante exacto; otro texto, en cualquier parte de la clave. */
const searchPattern = (q) => {
    const match = /^([A-Z0-9]{1,10})-0*(\d{1,8})$/.exec(q.toUpperCase());
    return match ? `%-${match[1]}-${match[2]}` : `%${q.replace(/[\\%_]/g, '\\$&')}%`;
};

/** Corridas y su resultado: solo escribe en las tablas `reconciliation_*`. */
const createRunsRepository = (pool) => {
    const rows = async (sql, params) => (await pool.query(sql, params)).rows;

    const insertRows = async (client, table, runId, items) => {
        if (!items.length) return;
        const columns = Object.keys(items[0]).join(', ');
        for (let start = 0; start < items.length; start += BATCH_SIZE) {
            await client.query(
                `INSERT INTO public.${table} (id_run, ${columns})
                 SELECT $1, ${columns} FROM jsonb_populate_recordset(NULL::public.${table}, $2::jsonb)`,
                [runId, JSON.stringify(items.slice(start, start + BATCH_SIZE))],
            );
        }
    };

    return {
        insert: async ({ companyId, dateFrom, dateTo, plan, tolerance, requestedBy }) => (await rows(
            `INSERT INTO public.reconciliation_runs (id_company, date_from, date_to, plan, tolerance, requested_by)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLUMNS}`,
            [companyId, dateFrom, dateTo, JSON.stringify(plan), tolerance, requestedBy],
        ))[0],
        find: async (id) => (await rows(`SELECT ${COLUMNS} FROM public.reconciliation_runs WHERE id = $1`, [id]))[0] ?? null,
        listByCompany: (companyId) => rows(
            `SELECT ${COLUMNS} FROM public.reconciliation_runs WHERE id_company = $1 ORDER BY id DESC LIMIT 20`, [companyId],
        ),
        setStatus: (id, status, coverage = null) => rows(
            'UPDATE public.reconciliation_runs SET status = $2, coverage = COALESCE($3::jsonb, coverage) WHERE id = $1',
            [id, status, coverage && JSON.stringify(coverage)],
        ),
        fail: (id, reason) => rows(
            "UPDATE public.reconciliation_runs SET status = 'FAILED', error_reason = LEFT($2, 255), finished_at = NOW() WHERE id = $1",
            [id, reason],
        ),
        /** Al arrancar: una corrida que estaba en curso ya no terminará. */
        failActive: (reason) => rows(
            `UPDATE public.reconciliation_runs SET status = 'FAILED', error_reason = $1, finished_at = NOW() WHERE status IN ${ACTIVE}`,
            [reason],
        ),

        /** Todo o nada: una corrida fallida no deja hallazgos parciales. */
        complete: async (id, documents, findings, summary) => {
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                await insertRows(client, 'reconciliation_documents', id, documents.map(documentRow));
                await insertRows(client, 'reconciliation_findings', id, findings.map(findingRow));
                await client.query(
                    `UPDATE public.reconciliation_runs
                        SET status = 'COMPLETED', summary = $2, findings_count = $3, critical_count = $4, finished_at = NOW()
                      WHERE id = $1`,
                    [id, JSON.stringify(summary), findings.length, findings.filter(({ severity }) => severity === 'CRITICAL').length],
                );
                await client.query('COMMIT');
            } catch (error) {
                await client.query('ROLLBACK').catch(() => {});
                throw error;
            } finally {
                client.release();
            }
        },

        /**
         * Borra las corridas de hace más de 30 días que otra más nueva de la misma empresa e inicio ya
         * reemplazó. La última de cada periodo se conserva siempre.
         */
        purgeSuperseded: async (companyId) => (await rows(
            `DELETE FROM public.reconciliation_runs old
              WHERE old.id_company = $1 AND old.created_at < NOW() - INTERVAL '30 days' AND old.status NOT IN ${ACTIVE}
                AND EXISTS (
                    SELECT 1 FROM public.reconciliation_runs newer
                     WHERE newer.id_company = old.id_company AND newer.id > old.id AND newer.status = 'COMPLETED'
                       AND newer.date_from = old.date_from AND newer.date_to >= old.date_to
                       AND newer.plan->'sources' @> (old.plan->'sources'))
              RETURNING old.id`,
            [companyId],
        )).length,

        pageFindings: async (id, { rule, severity, q, date }, page, pageSize) => {
            const params = [id];
            const add = (value) => `$${params.push(value)}`;
            const where = ['id_run = $1'];
            if (rule) where.push(`rule = ${add(rule)}`);
            if (severity) where.push(`severity = ${add(severity)}`);
            if (date) where.push(`issue_date = ${add(date)}`);
            if (q) where.push(`document_key LIKE ${add(searchPattern(q))}`);
            const condition = where.join(' AND ');
            const [{ total }] = await rows(`SELECT COUNT(*)::int AS total FROM public.reconciliation_findings WHERE ${condition}`, params);
            const items = await rows(
                `SELECT ${FINDING_COLUMNS} FROM public.reconciliation_findings WHERE ${condition}
                  ORDER BY ${FINDING_ORDER} LIMIT ${add(pageSize)} OFFSET ${add((page - 1) * pageSize)}`,
                params,
            );
            return { total, items };
        },
        findings: (id, key = null) => rows(
            `SELECT ${FINDING_COLUMNS} FROM public.reconciliation_findings
              WHERE id_run = $1 AND ($2::text IS NULL OR document_key = $2) ORDER BY ${FINDING_ORDER}`,
            [id, key],
        ),
        documents: (id, key = null) => rows(
            `SELECT ${DOCUMENT_COLUMNS} FROM public.reconciliation_documents
              WHERE id_run = $1 AND ($2::text IS NULL OR document_key = $2) ORDER BY id`,
            [id, key],
        ),

        /** Empresas con sus fuentes y su última corrida; primero las que ya tienen sistema de venta. */
        pageCompanies: async (q, page, pageSize) => {
            const params = [`%${(q ?? '').replace(/[\\%_]/g, '\\$&')}%`];
            const where = '(c.company ILIKE $1 OR c.company_number ILIKE $1 OR c.tenant ILIKE $1)';
            const [{ total }] = await rows(`SELECT COUNT(*)::int AS total FROM public.company c WHERE ${where}`, params);
            const items = await rows(
                `SELECT c.id_company AS id, c.company AS name, c.company_number AS "taxId", c.tenant, c.source_type AS "sourceType",
                        c.state AS "isActive", COALESCE(NULLIF(c.url, ''), 'null') <> 'null' AS "hasPro",
                        run.id AS "runId", run.status AS "runStatus", run.date_from::text AS "runDateFrom",
                        run.date_to::text AS "runDateTo", run.findings_count AS "runFindings", run.critical_count AS "runCritical",
                        run.error_reason AS "runError", run.created_at AS "runCreatedAt"
                   FROM public.company c
                   LEFT JOIN LATERAL (SELECT * FROM public.reconciliation_runs r WHERE r.id_company = c.id_company
                                       ORDER BY r.id DESC LIMIT 1) run ON TRUE
                  WHERE ${where}
                  ORDER BY EXISTS (SELECT 1 FROM public.reconciliation_sources s WHERE s.id_company = c.id_company) DESC,
                           c.company, c.id_company
                  LIMIT $2 OFFSET $3`,
                [...params, pageSize, (page - 1) * pageSize],
            );
            return { total, items };
        },
    };
};

module.exports = { createRunsRepository, searchPattern };
