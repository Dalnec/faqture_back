const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const mysql = require('mysql2');
const { collectSales } = require('../../src/libs/reconciliation/salesApi');
const { createProDocuments } = require('../../src/libs/reconciliation/proDocuments');
const { TAX_ID } = require('./helpers');

const TOKEN = 'token-de-lectura-de-prueba';

// ---------- Sistema de venta: servidor HTTP real que responde el contrato ----------
let server;
let baseUrl;
let reply;
before(async () => {
    server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://x');
        const { status = 200, body } = reply({ path: url.pathname, page: Number(url.searchParams.get('page')), auth: req.headers.authorization });
        res.writeHead(status, { 'Content-Type': 'application/json', ...(status === 302 && { Location: '/robo' }) });
        res.end(JSON.stringify(body ?? {}));
    });
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    baseUrl = `http://127.0.0.1:${server.address().port}/api/conciliacion`;
});
after(() => server.close());

const row = (number, changes = {}) => ({
    id: number, issuer_ruc: TAX_ID, document_type: '03', series: 'B001', number, issue_date: '2026-12-01', currency: 'PEN',
    amounts: { total: '1' }, status: 'E', ...changes,
});
const pages = (...list) => ({ path, page }) => (path.endsWith('/ventas/')
    ? { body: { total: list.flat().length, results: list[page - 1], next: page < list.length ? page + 1 : null } }
    : { body: { total: 0, results: [], next: null } });
const collect = () => collectSales({ baseUrl, token: TOKEN }, TAX_ID, '2026-12-01', '2026-12-10');

test('venta: junta todas las páginas y aparta las de demostración', async () => {
    let auth;
    const answer = pages([row(1), row(2)], [row(3, { demo: true })]);
    reply = (request) => { auth = request.auth; return answer(request); };
    const { documents, coverage } = await collect();
    assert.equal(auth, `Bearer ${TOKEN}`);
    assert.deepEqual(documents.map((d) => d.number), [1, 2]);
    assert.equal(coverage.excludedDemo, 1);
});

test('venta: si entrega menos de lo que declara, falla en vez de reportar faltantes falsos', async () => {
    let reads = 0;
    reply = ({ path }) => {
        if (path.endsWith('/ventas/')) reads += 1;
        return { body: { total: 5, results: [row(1)], next: null } };
    };
    await assert.rejects(collect, /declaró 5 ventas y entregó 1/);
    assert.equal(reads, 3);
});

test('venta: comprobantes de otro RUC, token rechazado y redirecciones se explican sin mostrar el token', async () => {
    reply = pages([row(1, { issuer_ruc: '20999999991' })]);
    await assert.rejects(collect, /RUC 20999999991/);
    for (const [status, message] of [[401, /rechazó el token/], [302, /respondió 302/], [500, /respondió 500/]]) {
        reply = () => ({ status });
        await assert.rejects(collect, (error) => message.test(error.message) && !error.message.includes(TOKEN));
    }
});

// ---------- PRO 8: el SQL real, sobre SQLite en memoria ----------
let db;
let log;
let ended;
beforeEach(() => {
    log = [];
    ended = 0;
    db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE companies (number TEXT);
        CREATE TABLE documents (id INTEGER PRIMARY KEY, soap_type_id TEXT, document_type_id TEXT, series TEXT, number INTEGER, date_of_issue TEXT,
            currency_type_id TEXT, state_type_id TEXT, total_taxed TEXT, total_exonerated TEXT, total_unaffected TEXT, total_exportation TEXT,
            total_free TEXT, total_igv TEXT, total_plastic_bag_taxes TEXT, total TEXT);
        CREATE TABLE notes (id INTEGER PRIMARY KEY, document_id INTEGER, affected_document_id INTEGER, data_affected_document TEXT);
        INSERT INTO companies VALUES ('${TAX_ID}');`);
    const add = db.prepare(`INSERT INTO documents VALUES (?, ?, ?, ?, ?, ?, 'PEN', '05', '100', '0', '0', '0', '0', '18', '0', '118')`);
    add.run(1, '02', '03', 'B001', 1, '2026-12-05');
    add.run(2, '01', '03', 'B001', 2, '2026-12-05');
    add.run(3, '02', '09', 'T001', 1, '2026-12-05');
    add.run(4, '02', '03', 'B001', 3, '2026-11-30');
    add.run(5, '02', '07', 'BC01', 1, '2026-12-06');
    db.exec(`INSERT INTO notes VALUES (1, 5, NULL, '{"document_type_id":"03","series":"B001","number":1}')`);
});
const connect = async () => ({
    query({ sql, values }, done) {
        log.push(sql.trim());
        if (sql.startsWith('SET SESSION')) return done(null, []);
        try { return done(null, db.prepare(mysql.format(sql, values)).all()); } catch (error) { return done(error); }
    },
    end() { ended += 1; },
    destroy() { ended += 1; },
});

test('PRO: lee el rango sin demos ni guías y busca los de otra fecha', async () => {
    const pro = createProDocuments(connect);
    const missing = [2, 3, 8].map((number) => ({ key: `${TAX_ID}-03-B001-${number}`, series: 'B001', number }));
    const { documents, coverage, outOfRange } = await pro.collect({ url: 'x', taxId: TAX_ID }, '2026-12-01', '2026-12-31', () => missing);
    assert.deepEqual(documents.map((d) => d.key), [`${TAX_ID}-03-B001-1`, `${TAX_ID}-07-BC01-1`]);
    assert.equal(documents[1].affected.number, 1);
    assert.equal(coverage.excludedDemo, 1);
    assert.deepEqual([...outOfRange], [[`${TAX_ID}-03-B001-3`, '2026-11-30']]);
    assert.equal(await pro.lastId('x'), 5);
});

test('PRO: sesión de solo lectura, únicamente SELECT y conexión siempre cerrada', async () => {
    const pro = createProDocuments(connect);
    await pro.collect({ url: 'x', taxId: TAX_ID }, '2026-12-01', '2026-12-31');
    assert.equal(log[0], 'SET SESSION TRANSACTION READ ONLY');
    assert.ok(log.slice(1).every((sql) => /^SELECT\b/.test(sql)));
    assert.equal(ended, 1);
    db.exec('DROP TABLE notes');
    await assert.rejects(pro.collect({ url: 'x', taxId: TAX_ID }, '2026-12-01', '2026-12-31'), /No se pudo leer la base del PRO/);
    assert.equal(ended, 2);
});

test('PRO: si la base es de otra empresa, no se concilia', async () => {
    await assert.rejects(createProDocuments(connect).collect({ url: 'x', taxId: '20999999991' }, '2026-12-01', '2026-12-31'), /es del RUC 20123456786/);
    assert.equal(ended, 1);
});

test('PRO: un fallo de conexión nunca llama a notifyError, que apagaría el envío automático', async () => {
    const loggerPath = require.resolve('../../src/libs/logger');
    let notified = 0;
    require.cache[loggerPath] = { id: loggerPath, filename: loggerPath, loaded: true, exports: { notifyError: async () => { notified += 1; } } };
    const { create_mysql_connection } = require('../../src/libs/connection');
    await assert.rejects(createProDocuments(create_mysql_connection).lastId('https://empresa.desconocido.pe'), /No se pudo conectar con la base del PRO/);
    assert.equal(notified, 0);
    await assert.rejects(create_mysql_connection('https://empresa.desconocido.pe'));
    assert.equal(notified, 1, 'los demás usos siguen avisando como antes');
});
