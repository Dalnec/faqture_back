const { test } = require('node:test');
const assert = require('node:assert/strict');
const { arbitrate } = require('../../src/libs/reconciliation/sunatArbiter');
const { sunatVerdict } = require('../../src/libs/reconciliation/sunatVerdict');

const sides = (sales, faqture, pro) => [
    { source: 'SALES', label: 'Zenda', status: sales }, { source: 'FAQTURE', label: 'FAQTURE', status: faqture }, { source: 'PRO', label: 'PRO', status: pro },
];
const finding = (number, changes = {}) => ({
    documentKey: `k${number}`, documentType: '03', series: 'B001', number, issueDate: '2026-12-10', rule: 'EXISTENCE', severity: 'CRITICAL',
    salesStatus: 'ACEPTADO', salesTotal: '10', faqtureTotal: null, proTotal: null, ...changes,
});

test('el veredicto dice quién tiene razón según SUNAT', () => {
    const verdict = (sunat, ...statuses) => sunatVerdict(sunat, sides(...statuses));
    assert.equal(verdict('ACCEPTED', 'ANULADO', 'ACEPTADO', 'ACEPTADO'), 'FAQTURE y PRO están bien · Zenda está mal');
    assert.equal(verdict('ANNULLED', 'ANULADO', 'ACEPTADO', 'ANULADO'), 'Zenda y PRO están bien · FAQTURE está mal');
    assert.equal(verdict('ACCEPTED', 'ACEPTADO', null, 'ACEPTADO'), 'Zenda y PRO están bien · Falta en FAQTURE');
    assert.equal(verdict('NOT_FOUND', 'ACEPTADO', null, null), 'No está en SUNAT: falta emitirlo');
    assert.equal(verdict('NOT_FOUND', 'ACEPTADO', 'ACEPTADO', 'ACEPTADO'), 'SUNAT no lo encuentra: revisar su CDR en PRO');
    assert.equal(verdict('NOT_FOUND', 'ACEPTADO', 'ACEPTADO', 'RECHAZADO'), 'PRO está bien · Zenda y FAQTURE están mal');
    assert.equal(verdict('NOT_FOUND', 'ACEPTADO', 'ACEPTADO', 'SIN_ENVIAR'), 'No está en SUNAT: falta emitirlo');
    assert.equal(verdict('ACCEPTED', 'ANULADO', 'ANULACION_PENDIENTE', 'ACEPTADO'), 'Sigue vigente: la anulación no se completó');
    assert.equal(verdict('SIN_VERIFICAR', 'ACEPTADO', null, null), null);
    assert.equal(verdict('ACCEPTED', 'DESCONOCIDO', 'ACEPTADO', 'ACEPTADO'), null);
    assert.equal(sunatVerdict('ACCEPTED', sides(null, 'ACEPTADO', 'ACEPTADO'), true), 'FAQTURE y PRO coinciden con SUNAT');
});

test('consulta una vez cada comprobante y solo las reglas que SUNAT puede resolver', async () => {
    const asked = [];
    const validate = async (voucher) => { asked.push(voucher); return { data: { estadoCp: '1' } }; };
    const { findings, summary } = await arbitrate('20123456786', [
        finding(1), finding(1, { rule: 'ANNULLED' }), finding(2, { rule: 'AMOUNT' }), finding(3, { issueDate: null }),
    ], { validate });
    assert.equal(asked.length, 1);
    assert.equal(asked[0].fechaEmision, '10/12/2026');
    assert.deepEqual(findings.map((f) => f.sunatStatus), ['ACCEPTED', 'ACCEPTED', undefined, undefined]);
    assert.deepEqual([summary.queried, summary.verified, summary.unverified], [1, 1, 0]);
});

test('con SUNAT caída deja de insistir y la corrida sigue', async () => {
    let calls = 0;
    const validate = async () => { calls += 1; throw new Error('timeout'); };
    const { findings, summary } = await arbitrate('20123456786', Array.from({ length: 100 }, (_, i) => finding(i + 1)), { validate });
    assert.ok(calls < 13, `${calls} consultas`);
    assert.equal(summary.reason, 'SUNAT no responde: el resto queda sin verificar');
    assert.ok(findings.every((f) => f.sunatStatus === 'SIN_VERIFICAR'));
});

test('nunca pasa de 500 consultas y empieza por lo que está en la venta', async () => {
    const asked = [];
    const validate = async ({ numero }) => { asked.push(numero); return { data: { estadoCp: '0' } }; };
    const list = Array.from({ length: 600 }, (_, i) => finding(i + 1, { salesStatus: i < 200 ? null : 'ACEPTADO' }));
    const { summary } = await arbitrate('20123456786', list, { validate });
    assert.equal(asked.length, 500);
    assert.ok(asked.slice(0, 400).every((number) => number > 200));
    assert.match(summary.reason, /primeros 500/);
});
