// El tenant se usa como nombre de esquema dentro del SQL, donde no admite parámetros ($1).
const TENANT_PATTERN = /^[a-zA-Z0-9_]+$/;
const RESERVED_SCHEMA = /^(public|information_schema|pg_.*)$/i;

const isValidTenant = (tenant) => typeof tenant === 'string' && TENANT_PATTERN.test(tenant);

// Para crear, renombrar o borrar una empresa: su esquema nunca puede ser uno del sistema.
const isCompanyTenant = (tenant) => isValidTenant(tenant) && !RESERVED_SCHEMA.test(tenant);

// Uso: router.param('tenant', validateTenant). Corre antes que cualquier ruta del router con :tenant.
const validateTenant = (req, res, next, tenant) => {
    if (isValidTenant(tenant)) return next();
    res.status(400).json({ state: 'error', message: 'Tenant inválido' });
};

module.exports = { validateTenant, isCompanyTenant };
