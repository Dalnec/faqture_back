const { test } = require('node:test');
const assert = require('node:assert/strict');
const { toUnits, toText, toFixed2, parseAmount } = require('../../src/libs/reconciliation/amounts');
const { isDate, countDays, listDays } = require('../../src/libs/reconciliation/dates');
const { canonicalStatus } = require('../../src/libs/reconciliation/canonicalStatus');
const { createTokenCipher } = require('../../src/libs/reconciliation/tokenCipher');
const { normalizeProDocument, normalizeSalesDocument } = require('../../src/libs/reconciliation/normalizeDocument');
const { isPublicHttpsUrl, labelSources, salesLabel } = require('../../src/libs/reconciliation/salesSystems');
const { searchPattern } = require('../../src/libs/reconciliation/runs.repository');
const { readBlocks } = require('../../src/libs/reconciliation/salesApi');
const { TAX_ID, sale, faqture, pro } = require('./helpers');

test('los montos se operan sin errores de redondeo', () => {
    assert.equal(toText(toUnits('0.1') + toUnits('0.2')), '0.3');
    assert.equal(parseAmount(' 10.5000 '), '10.5');
    assert.equal(parseAmount(0), '0');
    for (const value of [null, undefined, '', 'abc', '1,5', NaN]) assert.equal(parseAmount(value), null);
    assert.equal(toFixed2(toUnits('1.005')), '1.01');
    assert.equal(toFixed2(toUnits('-0.001')), '0.00');
    assert.equal(toFixed2(toUnits('-2.5')), '-2.50');
});

test('las fechas imposibles no pasan', () => {
    assert.equal(isDate('2026-02-31'), false);
    assert.equal(isDate('2026-02-28'), true);
    assert.equal(isDate(undefined), false);
    assert.equal(countDays('2026-12-01', '2026-12-31'), 31);
    assert.deepEqual(listDays('2026-12-31', '2027-01-01'), ['2026-12-31', '2027-01-01']);
});

test('el mismo comprobante tiene la misma clave en las tres fuentes', () => {
    const keys = [sale({ series: 'b001', number: '0000001' }), faqture({ number: '1' }), pro()].map((d) => d.key);
    assert.deepEqual([...new Set(keys)], [`${TAX_ID}-03-B001-1`]);
});

test('lo que no se puede identificar se rechaza con su motivo', () => {
    const reason = (changes) => normalizeProDocument({ id: 7, documentType: '03', series: 'B001', number: 1, ...changes }, TAX_ID).rejected.reason;
    assert.equal(reason({ series: '' }), 'Serie inválida');
    assert.equal(reason({ number: 0 }), 'Número inválido');
    assert.equal(normalizeSalesDocument({ id: 1, issuer_ruc: 'x' }, 'SALE').rejected.reason, 'RUC emisor inválido');
});

test('cada fuente traduce sus estados y lo desconocido no se adivina', () => {
    assert.equal(canonicalStatus('FAQTURE', 'Y'), 'ESPERANDO');
    assert.equal(canonicalStatus('SALES', 'Y'), 'ERROR_ANULACION');
    assert.equal(canonicalStatus('PRO', '07'), 'ACEPTADO');
    assert.equal(canonicalStatus('PRO', '99'), 'DESCONOCIDO');
    assert.equal(canonicalStatus('FAQTURE', null), 'DESCONOCIDO');
});

test('la nota del PRO saca su afectado del JSON cuando no está enlazado', () => {
    const affectedJson = JSON.stringify({ document_type_id: '03', series: 'B001', number: 9 });
    const note = pro({ documentType: '07', series: 'BC01', affectedJson });
    assert.deepEqual(note.affected, { documentType: '03', series: 'B001', number: 9, issueDate: null });
});

test('el token se cifra, no se repite y no se abre con otra clave', () => {
    const cipher = createTokenCipher('a'.repeat(32));
    const value = cipher.encrypt('token-de-prueba-1234');
    assert.ok(!value.includes('token-de-prueba'));
    assert.notEqual(value, cipher.encrypt('token-de-prueba-1234'));
    assert.equal(cipher.decrypt(value), 'token-de-prueba-1234');
    assert.equal(createTokenCipher('b'.repeat(32)).decrypt(value), null);
    assert.equal(cipher.decrypt('basura'), null);
});

test('solo se registran solas las direcciones públicas con https', () => {
    assert.equal(isPublicHttpsUrl('https://demo.zenda.pe/api'), true);
    for (const url of ['http://demo.zenda.pe', 'https://127.0.0.1', 'https://[::1]/x', 'https://localhost', 'https://db.internal', 'https://u:p@zenda.pe', 'x']) {
        assert.equal(isPublicHttpsUrl(url), false, url);
    }
});

test('dos sistemas iguales se distinguen por su dominio', () => {
    const sources = [
        { id: 1, system: 'ZENDA', base_url: 'https://a.pe/x' }, { id: 2, system: 'ZENDA', base_url: 'https://b.pe/x' },
        { id: 3, system: 'FARMA', base_url: 'https://c.pe' },
    ];
    assert.deepEqual(labelSources(sources).map((s) => s.label), ['Zenda (a.pe)', 'Zenda (b.pe)', 'Farma']);
    assert.equal(salesLabel(sources), 'Zenda (2) + Farma');
    assert.equal(salesLabel([]), 'la venta');
});

test('la búsqueda acepta el número con ceros y no deja comodines', () => {
    assert.equal(searchPattern('f001-00012'), '%-F001-12');
    assert.equal(searchPattern('50%_'), '%50\\%\\_%');
});

test('hoy se lee aparte porque es el día que cambia', () => {
    assert.deepEqual(readBlocks('2026-12-01', '2026-12-28', '2026-12-28'), [['2026-12-28', '2026-12-28'], ['2026-12-01', '2026-12-27']]);
    assert.deepEqual(readBlocks('2026-12-01', '2026-12-10', '2026-12-28'), [['2026-12-01', '2026-12-10']]);
});
