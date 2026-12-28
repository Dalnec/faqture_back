/** Empresas y sus sistemas de venta. Una fuente siempre se busca junto con su empresa. */
const createSourcesRepository = (pool) => {
    const first = async (sql, params) => (await pool.query(sql, params)).rows[0] ?? null;
    const connection = (values) => [values.system, values.baseUrl, values.instanceId, values.tokenEncrypted, values.tokenLast4, values.isActive];

    return {
        findCompany: (id) => first(
            `SELECT id_company AS id, company AS name, TRIM(company_number) AS "taxId", tenant, url, state
               FROM public.company WHERE id_company = $1`,
            [id],
        ),
        list: async (companyIds) => (await pool.query(
            'SELECT * FROM public.reconciliation_sources WHERE id_company = ANY($1::int[]) ORDER BY id', [companyIds],
        )).rows,
        find: (companyId, id) => first(
            'SELECT * FROM public.reconciliation_sources WHERE id_company = $1 AND id = $2', [companyId, id],
        ),
        insert: (companyId, values) => first(
            `INSERT INTO public.reconciliation_sources
                (id_company, system, base_url, instance_id, token_encrypted, token_last4, is_active)
             VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
            [companyId, ...connection(values)],
        ),
        /** Al cambiar la conexión, la prueba anterior deja de valer. */
        update: (companyId, id, values) => first(
            `UPDATE public.reconciliation_sources
                SET system = $3, base_url = $4, instance_id = $5, token_encrypted = $6, token_last4 = $7, is_active = $8,
                    updated_at = NOW(),
                    last_tested_at = CASE WHEN $9 THEN NULL ELSE last_tested_at END,
                    last_test_ok = CASE WHEN $9 THEN NULL ELSE last_test_ok END,
                    last_test_message = CASE WHEN $9 THEN NULL ELSE last_test_message END
              WHERE id_company = $1 AND id = $2 RETURNING *`,
            [companyId, id, ...connection(values), !!values.connectionChanged],
        ),
        remove: (companyId, id) => first(
            'DELETE FROM public.reconciliation_sources WHERE id_company = $1 AND id = $2 RETURNING id', [companyId, id],
        ),
        saveTest: (companyId, id, { ok, message }) => first(
            `UPDATE public.reconciliation_sources
                SET last_tested_at = NOW(), last_test_ok = $3, last_test_message = LEFT($4, 255)
              WHERE id_company = $1 AND id = $2 RETURNING *`,
            [companyId, id, ok, message],
        ),
    };
};

module.exports = { createSourcesRepository };
