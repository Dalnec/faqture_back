/**
 * Borrados y tenant de la URL, por HTTP contra un PostgreSQL real y VACÍO:
 *   TEST_PG_URL=postgres://postgres@127.0.0.1:5599/borrados_test node --test test/security/*.test.js
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const target = process.env.TEST_PG_URL && new URL(process.env.TEST_PG_URL);
const skip = !target && 'defina TEST_PG_URL para ejecutarla';
if (target && !target.pathname.endsWith('_test')) throw new Error('TEST_PG_URL debe ser una base de pruebas: su nombre termina en _test');

const SRC = path.join(__dirname, '../../src');
const INJECTION = encodeURIComponent('uno.document; DROP SCHEMA uno CASCADE; --');
let pool;
let server;
let url;
let admin;
let user;

const call = async (method, route, { token, bearer, body } = {}) => {
    const response = await fetch(url + route, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token && { 'x-access-token': token }), ...(bearer && { Authorization: `Bearer ${bearer}` }) },
        body: body && JSON.stringify(body),
    });
    const text = await response.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* respuesta sin JSON */ }
    return { status: response.status, data };
};
const hasSchema = async (name) => (await pool.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [name])).rowCount === 1;
const count = async (table) => (await pool.query(`SELECT COUNT(*)::int AS n FROM ${table}`)).rows[0].n;
const companyId = async (tenant) => (await pool.query('SELECT id_company FROM public.company WHERE tenant = $1', [tenant])).rows[0]?.id_company;

before(async () => {
    if (skip) return;
    Object.assign(process.env, {
        DB_HOST: target.hostname, DB_PORT: target.port, DB_USER: target.username, DB_PASS: target.password,
        DB_NAME: target.pathname.slice(1), JWT_SECRET: 'secreto-solo-para-pruebas-0123456789', NODE_ENV: 'test',
    });
    const logger = require.resolve(path.join(SRC, 'libs/logger.js'));
    require.cache[logger] = { id: logger, filename: logger, loaded: true, exports: { notifyError: async () => { }, logger: {} } };
    pool = require(path.join(SRC, 'db'));
    const { rows } = await pool.query("SELECT COUNT(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'");
    assert.equal(rows[0].n, 0, 'la base de pruebas debe estar vacía');

    const { createTenantCompany } = require(path.join(SRC, 'controllers/tenant.controllers'));
    await pool.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'faqture') THEN CREATE ROLE faqture; END IF; END $$;
        CREATE TABLE public.company (id_company SERIAL PRIMARY KEY, created timestamptz, modified timestamptz, company_number VARCHAR(20), company VARCHAR(255),
            tenant VARCHAR(150) NOT NULL UNIQUE, url VARCHAR(255), token VARCHAR(255), localtoken VARCHAR(255), autosend BOOLEAN, state BOOLEAN DEFAULT TRUE, web_url TEXT, source_type TEXT, external_api jsonb);
        CREATE TABLE public.user (id_user SERIAL PRIMARY KEY, type VARCHAR(20), id_company jsonb);
        CREATE TABLE public.tasks (id_task SERIAL PRIMARY KEY, name TEXT);
        INSERT INTO public.user (type, id_company) VALUES ('ADMINISTRADOR', NULL), ('CONTADOR', '[{"id_company": 2, "company": "Dos"}]');
        CREATE TABLE public.settings (id_settings SERIAL PRIMARY KEY, name TEXT, value TEXT);
        INSERT INTO public.settings (name, value) VALUES ('envio', 'true');
        ${fs.readFileSync(path.join(__dirname, '../../database/faqture_monitoring.sql'), 'utf8')}
        INSERT INTO public.tasks (name) VALUES ('envio');
        INSERT INTO public.company (company_number, company, tenant, localtoken, autosend) VALUES
            ('20123456786', 'Uno', 'uno', 'local-uno', false), ('20999999991', 'Dos', 'dos', 'local-dos', false), ('20888888881', 'Reservada', 'public', 'x', false);
        ${fs.readFileSync(path.join(__dirname, '../../database/patch_system_logs.sql'), 'utf8')}`);
    for (const tenant of ['uno', 'dos']) {
        assert.equal(await createTenantCompany(tenant), true);
        await pool.query(`INSERT INTO ${tenant}.document (created, modified, date, cod_sale, serie, numero, customer_number, customer, amount, states)
            VALUES (NOW(), NOW(), NOW(), '1', 'B001', 1, '1', 'Cliente', 10, 'E'), (NOW(), NOW(), NOW(), '2', 'B001', 2, '1', 'Cliente', 10, 'E')`);
    }

    const jwt = require('jsonwebtoken');
    admin = jwt.sign({ id: 1, username: 'admin' }, process.env.JWT_SECRET);
    user = jwt.sign({ id: 2, username: 'vendedor' }, process.env.JWT_SECRET);
    const express = require('express');
    const app = express().use(express.json());
    for (const name of ['documents.routes', 'companies.routes', 'api.routes', 'tasks.routes', 'whatsapp.router', 'reconciliation.routes', 'faqture.routes', 'settings.routes']) {
        app.use(require(path.join(SRC, 'routes', name)));
    }
    server = http.createServer(app);
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    url = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
    server?.close();
    await pool?.end();
    // tasks.controllers deja temporizadores abiertos
    if (!skip) setTimeout(() => process.exit(), 200).unref();
});

test('sin sesión responde 401, un usuario normal 403, y nada cambia', { skip }, async () => {
    const id = await companyId('uno');
    const routes = [
        ['DELETE', `/companies/${id}`], ['POST', `/companies/clear/${id}`], ['POST', '/companies', { tenant: 'tres' }],
        ['PUT', `/companies/${id}`, { company: 'Otra' }], ['POST', `/companies/${id}/localtoken`], ['POST', '/companies-excel', { ruta: 'x' }],
        ['POST', '/companies/disable-auto-send/all', { autosend: 'true' }],
        ['DELETE', '/documents/uno/1'], ['POST', '/documents/clear/uno'], ['DELETE', '/tasks/1'],
    ];
    for (const [method, route, body] of routes) {
        assert.equal((await call(method, route, { body })).status, 401, `${method} ${route} sin sesión`);
        assert.equal((await call(method, route, { body, token: user })).status, 403, `${method} ${route} usuario normal`);
    }
    assert.equal(await count('uno.document'), 2);
    assert.equal(await count('public.tasks'), 1);
    assert.equal(await count('public.company'), 3);
    assert.equal((await pool.query('SELECT company FROM public.company WHERE id_company = $1', [id])).rows[0].company, 'Uno');
});

test('un tenant con SQL se rechaza en todos los routers, con o sin sesión', { skip }, async () => {
    const routes = [
        ['GET', `/documents-customers/${INJECTION}`], ['GET', `/documents/${INJECTION}/xml/`], ['PUT', `/documents/${INJECTION}/1`],
        ['POST', `/documents/update/${INJECTION}/json`], ['DELETE', `/documents/${INJECTION}/1`], ['GET', `/api/documents/report/${INJECTION}`],
        ['POST', `/sales/${INJECTION}/validate-range`], ['POST', `/documents/${INJECTION}/wsp`], ['POST', `/documents/${INJECTION}/reconciliation-source`],
    ];
    for (const [method, route] of routes) {
        assert.equal((await call(method, route, { token: admin, body: method === 'GET' ? undefined : {} })).status, 400, `${method} ${route}`);
    }
    for (const tenant of ['x; DROP SCHEMA uno CASCADE', 'public', 'pg_catalog', '', undefined]) {
        assert.equal((await call('POST', '/companies', { token: admin, body: { tenant } })).status, 400, `crear ${tenant}`);
    }
    const id = await companyId('uno');
    assert.equal((await call('PUT', `/companies/${id}`, { token: admin, body: { tenant: 'uno; DROP' } })).status, 400);
    assert.equal(await hasSchema('uno'), true);
    assert.equal(await count('uno.document'), 2);
});

test('un tenant válido sigue consultando y emitiendo con su token local', { skip }, async () => {
    assert.equal((await call('GET', '/documents-customers/uno', { token: admin })).status, 200);
    const body = {
        codigo_tipo_documento: '03', id_venta: '9', fecha_de_emision: '2026-12-31', hora_de_emision: '10:00:00', serie_documento: 'B001', numero_documento: 9,
        datos_del_cliente_o_receptor: { numero_documento: '1', apellidos_y_nombres_o_razon_social: 'Cliente' }, totales: { total_venta: 10 },
    };
    assert.equal((await call('POST', '/documents/uno', { body })).status, 403);
    const sent = await call('POST', '/documents/uno', { body, bearer: 'local-uno' });
    assert.equal(sent.data?.success, true, JSON.stringify(sent));
    assert.equal(await count('uno.document'), 3);
});

test('toda ruta exige sesión o token, salvo las públicas conocidas', () => {
    const PUBLIC = [
        'post /signin', 'get /wsp/countries', 'get /api/ruc/:ruc',
        // Enlaces de descarga que los sistemas de venta entregan al cliente final
        'get /documents/:tenant/xml/', 'get /documents/:tenant/cdr/', 'get /api/documents/:tenant/xml/:external_id', 'get /downloads/document/xml',
        // Las llama faqture-api desde la PC del cliente; las de backups comprueban X-Client-Key
        'post /faqture-errors', 'get /config-updates/pending', 'put /config-updates/:id/apply', 'get /faqture-config',
        'post /faqture-backups/subida', 'post /faqture-backups/confirmar',
    ];
    const open = [];
    for (const file of fs.readdirSync(path.join(SRC, 'routes'))) {
        for (const { route } of require(path.join(SRC, 'routes', file)).stack) {
            if (!route || route.stack.some(({ name }) => ['verifyToken', 'verifyLocalToken', 'tokenLocalOAdmin'].includes(name))) continue;
            open.push(`${Object.keys(route.methods)[0]} ${[].concat(route.path)[0]}`);
        }
    }
    assert.deepEqual(open.sort(), PUBLIC.sort());
});

test('enviar, corregir y configurar es solo del administrador', { skip }, async () => {
    const routes = [
        ['POST', '/api-documents'], ['POST', '/api-documents-all'], ['POST', '/api-documents/voided'], ['POST', '/api-documents/force-send-sunat-pro'],
        ['POST', '/api-documents/repair-bad-gateways'], ['PUT', '/documents/uno/1'], ['POST', '/documents/update/uno/json'], ['GET', '/documents/rejected'],
        ['PUT', '/settings/1'], ['GET', '/tasks'], ['POST', '/tasks/send-all'], ['POST', '/tasks/createbk'], ['POST', '/wsp/upload'], ['POST', '/wsp/send_files'],
        ['POST', '/api/config-updates'], ['PUT', '/api/faqture-config/pause'], ['GET', '/faqture-clients/'], ['GET', '/faqture-errors'],
        ['POST', '/documents/uno/dispatch/status-ticket'],
    ];
    for (const [method, route] of routes) {
        const body = method === 'GET' ? undefined : { client_id: 'pc-1', states: 'N', value: 'false' };
        assert.equal((await call(method, route, { body })).status, 401, `${method} ${route} sin sesión`);
        assert.equal((await call(method, route, { body, token: user })).status, 403, `${method} ${route} usuario normal`);
    }
    assert.equal(await count('public.config_updates') + await count('public.faqture_config'), 0);
    assert.equal((await pool.query('SELECT value FROM public.settings')).rows[0].value, 'true');
    assert.equal((await call('GET', '/settings', { token: user })).status, 200);
    assert.equal((await call('PUT', '/documents/uno/1/', { token: admin, body: { customer: 'Nuevo' } })).data.success, true);
});

test('cada usuario consulta solo los comprobantes de sus empresas', { skip }, async () => {
    for (const route of ['/documents-filters/T?page=1&itemsPerPage=5', '/documents-customers/T']) {
        assert.equal((await call('GET', route.replace('/T', '/dos'))).status, 401, route);
        assert.equal((await call('GET', route.replace('/T', '/uno'), { token: user })).status, 403, route);
        assert.equal((await call('GET', route.replace('/T', '/dos'), { token: user })).status, 200, route);
        assert.equal((await call('GET', route.replace('/T', '/uno'), { token: admin })).status, 200, route);
    }
    for (const route of ['/api/documents/report/uno', '/api/documents/reports/uno', '/api/documents/report/accountant/uno', '/api/documents/report/concar/sale/uno', '/documents/uno/1']) {
        assert.equal((await call('GET', route)).status, 401, route);
        assert.equal((await call('GET', route, { token: user })).status, 403, route);
    }
});

test('faqture-api (legacy) sigue emitiendo, reportando y recibiendo credenciales', { skip }, async () => {
    const saved = await call('POST', '/config-updates/', { token: admin, body: { client_id: 'pc-1', new_token: 'nuevo', new_url: 'https://x/documents/uno' } });
    assert.equal(saved.status, 201);
    assert.equal((await call('GET', '/api/config-updates/pending')).status, 400); // antes listaba los tokens de todos
    assert.deepEqual((await call('GET', '/api/config-updates/pending?client_id=pc-2')).data.updates, []);
    const { updates } = (await call('GET', '/api/config-updates/pending?client_id=pc-1')).data;
    assert.equal(updates[0].new_token, 'nuevo');
    assert.equal((await call('PUT', `/api/config-updates/${updates[0].id}/apply`)).status, 200);
    assert.equal((await call('POST', '/api/faqture-errors', { body: { client_id: 'pc-1', error_type: 'credential' } })).status, 201);
    assert.equal((await call('PUT', '/faqture-config/pause/', { token: admin, body: { client_id: 'pc-1' } })).status, 200);
    assert.equal((await call('GET', '/api/faqture-config?client_id=pc-1')).data.paused, true);

    // Credencial mala: 403, que el cliente trata como reintento y no como rechazo del comprobante.
    assert.equal((await call('PUT', '/documents/uno/api/1', { bearer: 'malo' })).status, 403);
    assert.notEqual((await call('PUT', '/documents/uno/api/999', { bearer: 'local-uno' })).status, 403);
    // Farma consulta el ticket de sus guías con el token local.
    const ticket = await call('POST', '/documents/uno/dispatch/status-ticket/', { bearer: 'local-uno', body: { serie: 'T001', number: 1 } });
    assert.deepEqual([ticket.status, ticket.data.message], [404, 'Documento no encontrado']);
});

test('los datos de empresas exigen sesión y cada usuario ve solo las suyas, sin credenciales del PRO', { skip }, async () => {
    await pool.query("UPDATE public.company SET token = 'secreto-pro', external_api = '{\"apisunat\": \"secreto-sunat\"}'");
    for (const route of ['/companies/2/', '/companies', '/companies-list']) assert.equal((await call('GET', route)).status, 401, route);
    assert.equal((await call('GET', '/companies', { token: user })).status, 403);
    assert.equal((await call('GET', '/companies/1/', { token: user })).status, 403);
    const own = await call('GET', '/companies/2/', { token: user });
    assert.equal(own.data[0].localtoken, 'local-dos');
    assert.doesNotMatch(JSON.stringify(own.data), /secreto/);
    assert.equal((await call('GET', '/companies/2/', { token: admin })).data[0].token, 'secreto-pro');
});

test('un token fabricado con el nombre del tenant se avisa y, en modo estricto, se rechaza', { skip }, async () => {
    const forged = await require('bcryptjs').hash('dos', 4);
    const use = (bearer) => call('GET', '/api/documents/dos?page=1&itemsPerPage=5', { bearer });
    const denied = 'No valid crendentials';
    assert.notEqual((await use(forged)).data?.error, denied);
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    const { rows } = await pool.query("DELETE FROM public.system_logs WHERE level = 'warn' RETURNING tenant, message, meta");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].tenant, 'dos');
    assert.ok(!JSON.stringify(rows).includes(forged));
    process.env.LOCAL_TOKEN_STRICT = 'true';
    try {
        assert.deepEqual([(await use(forged)).status, (await use(forged)).data.error], [403, denied]);
        assert.equal((await use('otro')).status, 403);
        assert.equal((await use('local-dos')).status, 200);
    } finally { delete process.env.LOCAL_TOKEN_STRICT; }
    assert.equal((await use('otro')).status, 403);
});

test('cambiar el token local lo guarda y deja de valer el anterior', { skip }, async () => {
    const use = async (bearer) => (await call('GET', '/api/documents/dos?page=1&itemsPerPage=5', { bearer })).status;
    const rotate = () => call('POST', '/companies/2/localtoken/', { token: admin });
    const legacy = await require('bcryptjs').hash('dos', 4);
    const first = await rotate();
    assert.match(first.data.localtoken, /^[0-9a-f]{64}$/);
    assert.deepEqual([first.data.previous_valid, await use('local-dos'), await use(first.data.localtoken)], [false, 403, 200]);

    // Un token antiguo, derivado del tenant, sigue sirviendo hasta el modo estricto, y se avisa.
    await pool.query('UPDATE public.company SET localtoken = $1 WHERE id_company = 2', [legacy]);
    const second = await rotate();
    assert.deepEqual([second.data.previous_valid, await use(legacy), await use(second.data.localtoken)], [true, 200, 200]);
    process.env.LOCAL_TOKEN_STRICT = 'true';
    try {
        assert.deepEqual([await use(legacy), await use(second.data.localtoken)], [403, 200]);
        assert.equal((await rotate()).data.previous_valid, false);
    } finally { delete process.env.LOCAL_TOKEN_STRICT; }

    await new Promise((resolve) => { setTimeout(resolve, 100); });
    const { rows } = await pool.query('DELETE FROM public.system_logs RETURNING level, message, meta');
    assert.equal(rows.filter((row) => row.level === 'warn').length, 1);
    assert.equal(rows.filter((row) => /cambiado por admin/.test(row.message)).length, 3);
    for (const token of [legacy, first.data.localtoken, second.data.localtoken]) assert.ok(!JSON.stringify(rows).includes(token));
    assert.equal(await use('local-uno'), 403);
    assert.equal((await call('POST', '/companies/999/localtoken', { token: admin })).status, 404);
    assert.equal((await call('POST', '/companies/generateToken', { token: admin })).status, 404);
});

test('el administrador edita la empresa y elimina comprobantes y tareas', { skip }, async () => {
    assert.equal((await call('PUT', `/companies/${await companyId('uno')}`, { token: admin, body: { company: 'Uno SAC' } })).status, 200);
    assert.equal((await call('DELETE', '/documents/uno/1', { token: admin })).data.success, true);
    assert.equal(await count('uno.document'), 2);
    assert.equal((await call('POST', '/documents/clear/uno', { token: admin })).status, 200);
    assert.equal(await count('uno.document'), 0);
    assert.equal(await count('dos.document'), 2);
    assert.equal((await call('DELETE', '/documents/noexiste/1', { token: admin })).status, 500);
    assert.equal((await call('DELETE', '/tasks/1', { token: admin })).data.success, true);
});

test('si el esquema no se puede borrar, la empresa se conserva', { skip }, async () => {
    // Un bloqueo ajeno hace fallar el DROP SCHEMA por tiempo de espera.
    const other = await pool.connect();
    await pool.query(`ALTER DATABASE ${target.pathname.slice(1)} SET lock_timeout = '300ms'`);
    const { Pool } = require('pg');
    const original = pool.connect;
    const short = new Pool({ connectionString: process.env.TEST_PG_URL });
    pool.connect = (...args) => short.connect(...args); // pool.query también lo usa, con callback
    try {
        await other.query('BEGIN; LOCK TABLE uno.document IN ACCESS EXCLUSIVE MODE');
        assert.equal((await call('DELETE', `/companies/${await companyId('uno')}`, { token: admin })).status, 500);
    } finally {
        pool.connect = original;
        await other.query('ROLLBACK');
        other.release();
        await short.end();
    }
    assert.ok(await companyId('uno'));
    assert.equal(await hasSchema('uno'), true);
});

test('el administrador elimina una empresa con su esquema, queda registrado y no toca otras', { skip }, async () => {
    const id = await companyId('uno');
    const deleted = await call('DELETE', `/companies/${id}/`, { token: admin }); // el panel llama con barra final
    assert.deepEqual([deleted.status, deleted.data.state], [200, 'success']);
    assert.equal(await companyId('uno'), undefined);
    assert.equal(await hasSchema('uno'), false);
    assert.equal(await count('dos.document'), 2);
    const { rows: [log] } = await pool.query('SELECT tenant, message, meta FROM public.system_logs');
    assert.equal(log.tenant, 'uno');
    assert.match(log.message, /admin/);
    assert.equal(log.meta.id_user, 1);
    assert.equal((await call('DELETE', `/companies/${id}`, { token: admin })).status, 404);
    assert.equal((await call('DELETE', `/companies/${await companyId('public')}`, { token: admin })).status, 400);
    assert.equal(await hasSchema('public'), true);
});

test('las rutas /tenants ya no existen', () => {
    assert.equal(fs.existsSync(path.join(SRC, 'routes/tenants.routes.js')), false);
    assert.doesNotMatch(fs.readFileSync(path.join(SRC, 'index.js'), 'utf8'), /tenants/i);
});
