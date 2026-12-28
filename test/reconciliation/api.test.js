/**
 * Recorrido completo por HTTP contra un PostgreSQL real. Solo corre si se indica una base de pruebas VACÍA:
 *   TEST_PG_URL=postgres://postgres@127.0.0.1:5599/conciliacion_test npm test
 * El nombre debe terminar en `_test`. El PRO, SUNAT y el sistema de venta son simulados: no sale nada a internet.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const target = process.env.TEST_PG_URL && new URL(process.env.TEST_PG_URL);
const skip = !target && 'defina TEST_PG_URL para ejecutarla';
if (target && !target.pathname.endsWith('_test')) throw new Error('TEST_PG_URL debe ser una base de pruebas: su nombre termina en _test');

const TAX_ID = '20123456786';
const SALES_TOKEN = 'token-de-lectura-de-prueba';
const SRC = path.join(__dirname, '../../src');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());

let pool;
let app;
let sales;
let salesUrl;
let salesRows = [];
let proRows = [];
let proDelay = null;
let admin;
let seller;

/** Reemplaza un módulo antes de que lo cargue la aplicación. */
const stub = (name, exports) => {
    const file = require.resolve(path.join(SRC, name));
    require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
const listen = (server) => new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
});
const call = async (method, url, { token = admin, bearer, body } = {}) => {
    const response = await fetch(`${app.url}${url}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token && { 'x-access-token': token }), ...(bearer && { Authorization: `Bearer ${bearer}` }) },
        body: body && JSON.stringify(body),
    });
    return { status: response.status, ...(await response.json()) };
};
const finish = async (id) => {
    for (let i = 0; i < 200; i++) {
        const { data } = await call('GET', `/reconciliation/runs/${id}`);
        if (['COMPLETED', 'FAILED'].includes(data.status)) return data;
        await new Promise((resolve) => { setTimeout(resolve, 20); });
    }
    throw new Error('La corrida no terminó');
};

before(async () => {
    if (skip) return;
    Object.assign(process.env, {
        DB_HOST: target.hostname, DB_PORT: target.port, DB_USER: target.username, DB_PASSWORD: target.password, DB_PASS: target.password,
        DB_NAME: target.pathname.slice(1), JWT_SECRET: 'secreto-solo-para-pruebas-0123456789', NODE_ENV: 'test',
    });
    stub('libs/logger.js', { notifyError: async () => { throw new Error('la conciliación no debe avisar por notifyError'); } });
    stub('libs/connection.js', {
        create_mysql_connection: async () => ({
            query({ sql }, done) {
                const send = (rows) => (proDelay ? proDelay.then(() => done(null, rows)) : done(null, rows));
                if (sql.startsWith('SET SESSION')) return done(null, []);
                if (sql.includes('MAX(id)')) return send([{ id: Math.max(0, ...proRows.map((row) => row.id)) }]);
                if (sql.includes('FROM companies')) return send([{ number: TAX_ID }]);
                return send(sql.includes('ORDER BY d.id') ? proRows : []);
            },
            end() {}, destroy() {},
        }),
    });
    const { arbitrate } = require(path.join(SRC, 'libs/reconciliation/sunatArbiter'));
    stub('libs/reconciliation/sunatArbiter.js', {
        arbitrate: (taxId, findings) => arbitrate(taxId, findings, { validate: async () => ({ data: { estadoCp: '1' } }) }),
    });

    pool = require(path.join(SRC, 'db'));
    const { rows } = await pool.query("SELECT COUNT(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'");
    assert.equal(rows[0].n, 0, 'la base de pruebas debe estar vacía');
    const documentTable = (tenant) => `CREATE SCHEMA ${tenant}; CREATE TABLE ${tenant}.document (
        id_document SERIAL PRIMARY KEY, created timestamp NOT NULL DEFAULT NOW(), modified timestamp NOT NULL DEFAULT NOW(), date timestamp NOT NULL,
        cod_sale VARCHAR(100) NOT NULL DEFAULT '', type VARCHAR(2), serie VARCHAR(5), numero bigint NOT NULL, customer_number VARCHAR(20) NOT NULL DEFAULT '',
        customer VARCHAR(255) NOT NULL DEFAULT '', amount numeric(10, 2) NOT NULL, states VARCHAR(1), json_format jsonb, external_id VARCHAR(50), UNIQUE (serie, numero));`;
    await pool.query(`CREATE TABLE public.company (id_company SERIAL PRIMARY KEY, company_number VARCHAR(20) NOT NULL, company VARCHAR(255) NOT NULL,
            tenant VARCHAR(150) NOT NULL UNIQUE, url VARCHAR(255), localtoken VARCHAR(255), source_type VARCHAR(20), state BOOLEAN NOT NULL DEFAULT TRUE);
        CREATE TABLE public.user (id_user SERIAL PRIMARY KEY, type VARCHAR(20));
        INSERT INTO public.user (type) VALUES ('ADMINISTRADOR'), ('USUARIO');
        INSERT INTO public.company (company_number, company, tenant, url, localtoken) VALUES
            ('${TAX_ID}', 'Empresa Uno', 'uno', 'https://uno.pse.pe', 'token-local-uno'),
            ('20999999991', 'Empresa Dos', 'dos', NULL, 'token-local-dos');
        ${documentTable('uno')} ${documentTable('dos')}`);
    const patch = fs.readFileSync(path.join(__dirname, '../../database/patch_reconciliation.sql'), 'utf8');
    await pool.query(patch);
    await pool.query(patch); // se puede ejecutar más de una vez

    const jwt = require('jsonwebtoken');
    admin = jwt.sign({ id: 1, username: 'admin' }, process.env.JWT_SECRET);
    seller = jwt.sign({ id: 2, username: 'vendedor' }, process.env.JWT_SECRET);

    sales = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://x');
        const ok = req.headers.authorization === `Bearer ${SALES_TOKEN}`;
        const results = url.pathname.endsWith('/ventas/') ? salesRows : [];
        res.writeHead(ok ? 200 : 401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(ok ? { total: results.length, results, next: null } : {}));
    });
    salesUrl = `${await listen(sales)}/api/conciliacion`;
    const express = require('express');
    const server = http.createServer(express().use(express.json()).use(require(path.join(SRC, 'routes/reconciliation.routes'))));
    app = { server, url: await listen(server) };
});
after(async () => {
    app?.server.close();
    sales?.close();
    await pool?.end();
});

const addDocument = (number, { tenant = 'uno', status = 'E', total = 118, date = `${today} 10:00`, serie = 'B001', type = '03', json = {} } = {}) => pool.query(
    `INSERT INTO ${tenant}.document (date, type, serie, numero, amount, states, json_format) VALUES ($1, $2, $3, $4, $5, $6, to_jsonb($7::text))`,
    [date, type, serie, number, total, status, JSON.stringify({ codigo_tipo_moneda: 'PEN', ...json })],
);
const saleRow = (number, changes = {}) => ({
    id: number, issuer_ruc: TAX_ID, document_type: '03', series: 'B001', number, issue_date: today, currency: 'PEN',
    amounts: { total: '118.00' }, status: 'E', customer: {}, ...changes,
});
const proRow = (number, changes = {}) => ({
    id: number, environment: '02', documentType: '03', series: 'B001', number, issueDate: today, currency: 'PEN', status: '05', total: '118.00', ...changes,
});

test('solo un administrador entra', { skip }, async () => {
    for (const [token, status] of [[null, 401], ['falso', 401], [seller, 403]]) {
        for (const url of ['/reconciliation/companies', '/reconciliation/companies/1/sources', '/reconciliation/runs/1', '/reconciliation/runs/1/report']) {
            assert.equal((await call('GET', url, { token })).status, status);
        }
        assert.equal((await call('POST', '/reconciliation/companies/1/runs', { token, body: {} })).status, status);
    }
});

test('sistema de venta: se registra solo, es idempotente y nunca muestra su token', { skip }, async () => {
    const body = { system: 'zenda', baseUrl: `${salesUrl}/`, token: SALES_TOKEN, ruc: TAX_ID, instanceId: 'instalacion-1' };
    const register = (changes, bearer = 'token-local-uno', tenant = 'uno') =>
        call('POST', `/documents/${tenant}/reconciliation-source`, { token: null, bearer, body: { ...body, ...changes } });
    assert.equal((await register({}, 'otro-token')).status, 403);
    assert.equal((await register({}, 'token-local-dos', 'dos')).status, 409, 'el RUC no es el de la empresa');
    assert.equal((await register({ token: 'token-equivocado-123' })).status, 422);
    assert.deepEqual((await register()).data, { status: 'REGISTERED', isActive: true });
    assert.deepEqual((await register()).data, { status: 'UNCHANGED', isActive: true });

    const list = await call('GET', '/reconciliation/companies/1/sources');
    assert.equal(list.data.length, 1);
    assert.deepEqual([list.data[0].label, list.data[0].lastTestOk, list.data[0].automatic], ['Zenda', true, true]);
    assert.ok(!JSON.stringify(list).includes(SALES_TOKEN));
    const { rows } = await pool.query('SELECT token_encrypted FROM public.reconciliation_sources');
    assert.ok(!rows[0].token_encrypted.includes(SALES_TOKEN));
});

test('sistema de venta: alta manual, cambio de URL con token y aislamiento entre empresas', { skip }, async () => {
    const base = '/reconciliation/companies/1/sources';
    const body = { system: 'FARMA', baseUrl: 'https://farma.example.com/api', token: 'token-manual-1234567' };
    assert.equal((await call('POST', base, { body: { ...body, system: '__proto__' } })).status, 400);
    const { data: created, status } = await call('POST', base, { body });
    assert.equal(status, 201);
    assert.equal((await call('POST', base, { body })).status, 409);
    const changed = { system: 'FARMA', baseUrl: 'https://otra.example.com/api' };
    assert.match((await call('PUT', `${base}/${created.id}`, { body: changed })).message, /escribir el token/);
    assert.equal((await call('PUT', `/reconciliation/companies/2/sources/${created.id}`, { body })).status, 404);
    assert.equal((await call('DELETE', `/reconciliation/companies/2/sources/${created.id}`)).status, 404);
    assert.equal((await call('DELETE', `${base}/${created.id}`)).status, 200);
    assert.equal((await call('GET', base)).data.length, 1);
});

test('corrida completa: hallazgos con SUNAT, detalle, búsqueda y reporte', { skip }, async () => {
    // 1 cuadra · 2 vendido y no emitido · 3 total distinto · 4 anulado en la venta · 5 no está en la venta
    salesRows = [saleRow(1), saleRow(2), saleRow(3), saleRow(4, { status: 'A' })];
    for (const number of [1, 3, 4, 5]) await addDocument(number);
    await addDocument(1, { serie: 'T001', type: '09' });
    proRows = [proRow(1), proRow(3, { total: '120.00' }), proRow(4), proRow(5)];
    const before = await pool.query('SELECT * FROM uno.document ORDER BY 1');

    const created = await call('POST', '/reconciliation/companies/1/runs', { body: { dateFrom: today, dateTo: today } });
    assert.equal(created.status, 202);
    const run = await finish(created.data.id);
    assert.equal(run.status, 'COMPLETED', run.errorReason);
    assert.deepEqual([run.salesLabel, run.requestedBy, run.findingsCount, run.criticalCount], ['Zenda', 'admin', 4, 2]);
    assert.deepEqual(run.coverage.FAQTURE.documents, 4);

    const { data } = await call('GET', `/reconciliation/runs/${run.id}/findings`);
    assert.deepEqual(data.items.map((f) => [f.number, f.rule, f.sunatVerdict]).sort((a, b) => a[0] - b[0]), [
        [2, 'EXISTENCE', 'Zenda está bien · Falta en FAQTURE y PRO'],
        [3, 'AMOUNT', null],
        [4, 'ANNULLED', 'FAQTURE y PRO están bien · Zenda está mal'],
        [5, 'EXISTENCE', 'FAQTURE y PRO están bien · Falta en Zenda'],
    ]);
    assert.equal((await call('GET', `/reconciliation/runs/${run.id}/findings?q=b001-0003&severity=HIGH`)).data.total, 1);
    assert.equal((await call('GET', `/reconciliation/runs/${run.id}/findings?q=%25`)).data.total, 0);

    const detail = (await call('GET', `/reconciliation/runs/${run.id}/documents/${TAX_ID}-03-B001-3`)).data;
    assert.deepEqual([detail.documents.length, detail.differences], [3, ['total']]);
    assert.equal((await call('GET', `/reconciliation/runs/${run.id}/documents/x`)).status, 400);

    const report = (await call('GET', `/reconciliation/runs/${run.id}/report`)).data;
    assert.deepEqual(report.days, [{ date: today, currency: 'PEN', totals: { SALES: '354.00', FAQTURE: '472.00', PRO: '474.00' }, difference: '-120.00' }]);
    assert.deepEqual(report.documents.map((d) => [d.number, d.matches]), [[1, true], [2, false], [3, false], [4, false], [5, false]]);

    const company = (await call('GET', '/reconciliation/companies/1')).data;
    assert.deepEqual([company.taxId, company.hasPro, company.runs.length, company.runs[0].summary.differences], [TAX_ID, true, 1, { PEN: '-120' }]);
    assert.ok(!('url' in company) && !('localtoken' in company));
    assert.equal((await call('GET', '/reconciliation/companies/99')).status, 404);
    const companies = (await call('GET', '/reconciliation/companies?q=uno')).data;
    assert.deepEqual([companies.total, companies.items[0].lastRun.id, companies.items[0].canReconcile], [1, run.id, true]);
    assert.deepEqual((await pool.query('SELECT * FROM uno.document ORDER BY 1')).rows, before.rows, 'los comprobantes no se tocan');
});

test('una sola corrida a la vez por empresa, y un reinicio libera el cupo', { skip }, async () => {
    let release;
    proDelay = new Promise((resolve) => { release = resolve; });
    const body = { dateFrom: today, dateTo: today };
    const first = await call('POST', '/reconciliation/companies/1/runs', { body });
    assert.equal((await call('POST', '/reconciliation/companies/1/runs', { body })).status, 409);
    release();
    assert.equal((await finish(first.data.id)).status, 'COMPLETED');
    proDelay = null;

    await pool.query("UPDATE public.reconciliation_runs SET status = 'COLLECTING' WHERE id = $1", [first.data.id]);
    await require(path.join(SRC, 'libs/reconciliation')).failInterruptedRuns();
    assert.match((await finish(first.data.id)).errorReason, /reinicio/);
});

test('si una fuente falla, falla la corrida y no deja hallazgos a medias', { skip }, async () => {
    salesRows = [saleRow(1, { issuer_ruc: '20999999991' })];
    const { data } = await call('POST', '/reconciliation/companies/1/runs', { body: { dateFrom: today, dateTo: today } });
    const run = await finish(data.id);
    assert.equal(run.status, 'FAILED');
    assert.match(run.errorReason, /RUC 20999999991/);
    assert.equal((await call('GET', `/reconciliation/runs/${run.id}/findings`)).data.total, 0);
    assert.equal((await call('GET', `/reconciliation/runs/${run.id}/report`)).status, 409);
});

test('lo que se registra mientras se lee no se reporta como faltante', { skip }, async () => {
    salesRows = [saleRow(1), saleRow(2), saleRow(3), saleRow(4)];
    await pool.query('DELETE FROM uno.document');
    for (const number of [1, 2, 3, 4]) await addDocument(number);
    let release;
    proDelay = new Promise((resolve) => { release = resolve; });
    proRows = [1, 2, 3, 4].map((number) => proRow(number));
    const { data } = await call('POST', '/reconciliation/companies/1/runs', { body: { dateFrom: today, dateTo: today } });
    await new Promise((resolve) => { setTimeout(resolve, 100); }); // la marca de FAQTURE ya se tomó
    await addDocument(5);
    release();
    const run = await finish(data.id);
    proDelay = null;
    assert.deepEqual([run.findingsCount, run.coverage.FAQTURE.duringRun], [0, 1]);
});

test('empresa sin PRO ni sistema de venta, rangos inválidos y empresa inexistente', { skip }, async () => {
    const create = (company, body) => call('POST', `/reconciliation/companies/${company}/runs`, { body: { dateFrom: today, dateTo: today, ...body } });
    assert.match((await create(2)).message, /Falta con qué comparar/);
    assert.equal((await create(99)).status, 404);
    for (const body of [{ dateFrom: '2026-02-31' }, { dateFrom: '2026-01-01' }, { dateTo: '2999-01-01' }, { tolerance: '-1' }, { tolerance: 'x' }]) {
        assert.equal((await create(1, body)).status, 400, JSON.stringify(body));
    }
});

test('al limpiar se conserva siempre la última corrida de cada periodo', { skip }, async () => {
    await pool.query('DELETE FROM public.reconciliation_runs');
    const add = (from, to, days, status = 'COMPLETED') => pool.query(
        `INSERT INTO public.reconciliation_runs (id_company, date_from, date_to, plan, tolerance, status, created_at)
         VALUES (1, $1, $2, '{"sources":["FAQTURE","PRO"]}', 0.01, $3, NOW() - $4 * INTERVAL '1 day') RETURNING id`,
        [from, to, status, days],
    );
    await add('2026-10-01', '2026-10-15', 70); // reemplazada por la siguiente
    await add('2026-10-01', '2026-10-31', 50);
    await add('2026-11-01', '2026-11-30', 45);
    const { createRunsRepository } = require(path.join(SRC, 'libs/reconciliation/runs.repository'));
    assert.equal(await createRunsRepository(pool).purgeSuperseded(1), 1);
    const { rows } = await pool.query('SELECT date_to::text AS d FROM public.reconciliation_runs ORDER BY 1');
    assert.deepEqual(rows.map((row) => row.d), ['2026-10-31', '2026-11-30']);
});
