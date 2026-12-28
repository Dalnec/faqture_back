const { test } = require('node:test');
const assert = require('node:assert/strict');
const { TAX_ID, sale, faqture, pro, run, brief } = require('./helpers');

test('si las tres fuentes coinciden no hay hallazgos', () => {
    const { findings, summary } = run([sale(), faqture(), pro()]);
    assert.deepEqual(findings, []);
    assert.deepEqual(summary.sources.PRO, { documents: 1, byStatus: { ACEPTADO: 1 }, effectiveTotals: { PEN: '118' } });
    assert.deepEqual(summary.differences, { PEN: '0' });
});

test('montos: avisa si difieren en más que la tolerancia', () => {
    assert.deepEqual(brief([sale(), faqture(), pro({ total: '118.01' })]), []);
    const { findings: [finding] } = run([sale(), faqture(), pro({ total: '120' })]);
    assert.equal(finding.message, 'Total distinto: 118 en Zenda, 118 en FAQTURE y 120 en PRO');
    assert.equal(finding.difference, '-2');
    assert.deepEqual(brief([sale(), faqture(), pro({ taxable: '110', igv: '8' })]),
        [['AMOUNT', 'HIGH', 'Mismo total con base imponible e IGV distinto']]);
    assert.deepEqual(brief([sale(), faqture(), pro({ currency: 'USD' })])[0][2], 'Moneda distinta: PEN en Zenda, PEN en FAQTURE y USD en PRO');
});

test('existencia: qué falta y dónde', () => {
    assert.deepEqual(brief([sale()]), [['EXISTENCE', 'CRITICAL', 'En Zenda, no emitido en PRO ni recibido en FAQTURE']]);
    assert.deepEqual(brief([sale(), faqture()]), [['EXISTENCE', 'CRITICAL', 'En Zenda y FAQTURE (vigente), no emitido en PRO']]);
    assert.deepEqual(brief([sale(), pro()]), [['EXISTENCE', 'HIGH', 'En Zenda y PRO, no está en FAQTURE']]);
    assert.deepEqual(brief([sale(), faqture(), pro(), faqture({ number: 2 }), pro({ number: 2 })]),
        [['EXISTENCE', 'HIGH', 'Emitido en FAQTURE y PRO, no está en Zenda']]);
});

test('existencia: una venta de hoy en la cola de FAQTURE aún no es un faltante', () => {
    const documents = [sale({ status: 'N' }), faqture({ status: 'N' })];
    assert.deepEqual(brief(documents, { today: '2026-12-10' }), []);
    assert.equal(brief(documents)[0][1], 'CRITICAL');
});

test('existencia: la serie de un sistema sin conectar no acusa a la venta', () => {
    const { findings, summary } = run([sale(), faqture(), pro(), faqture({ series: 'B009' }), pro({ series: 'B009' })]);
    assert.match(findings[0].message, /serie B009, que ningún sistema de venta conectado usó/);
    assert.deepEqual(summary.unlinkedSeries, [{ documentType: '03', series: 'B009', documents: 1 }]);
});

test('existencia: huecos de correlativo, uno por número o uno por tramo grande', () => {
    const three = (number) => [sale({ number }), faqture({ number }), pro({ number })];
    const small = run([...three(1), ...three(4)]).findings;
    assert.deepEqual(small.map((f) => [f.number, f.severity]), [[2, 'MEDIUM'], [3, 'MEDIUM']]);
    const found = run([...three(1), ...three(4)], { outOfRange: { PRO: new Map([[`${TAX_ID}-03-B001-2`, '2026-11-30']]) } }).findings;
    assert.deepEqual(found.map((f) => f.number), [3]);
    const [big, ...rest] = run([...three(1), ...three(500)]).findings;
    assert.equal(rest.length, 0);
    assert.match(big.message, /Faltan 498 correlativos \(B001-2 a B001-499\)/);
});

test('repetidos: entre sistemas de venta y dentro de uno, comparando el que se parece a lo emitido', () => {
    const wrong = sale({ id: 2, origin: 'Farma', amounts: { total: '50' }, customer: { doc_number: '9' } });
    const messages = brief([wrong, sale(), faqture(), pro()], { salesOrigins: ['Farma', 'Zenda'] });
    assert.deepEqual(messages, [['EXISTENCE', 'CRITICAL', 'Repetido en Zenda y Farma']]);
    assert.deepEqual(brief([sale(), sale({ id: 2 }), faqture(), pro()]), [['EXISTENCE', 'CRITICAL', 'Duplicado dentro de Zenda (2)']]);
});

test('rechazados: manda el PRO y un error viejo de FAQTURE solo es un estado sin actualizar', () => {
    assert.deepEqual(brief([sale(), faqture(), pro({ status: '09' })]),
        [['REJECTED', 'CRITICAL', 'Rechazado en PRO; en Zenda está vigente y en FAQTURE está vigente']]);
    assert.deepEqual(brief([sale(), faqture({ status: 'X' }), pro()]),
        [['PENDING', 'MEDIUM', 'Vigente en PRO; sin actualizar: en FAQTURE está con error de envío']]);
    assert.deepEqual(brief([sale({ status: 'A' }), faqture({ status: 'R' }), pro({ status: '09' })]), []);
});

test('anulados: crítico, salvo que solo falte actualizar FAQTURE', () => {
    assert.deepEqual(brief([sale({ status: 'A' }), faqture(), pro()]),
        [['ANNULLED', 'CRITICAL', 'Anulado en Zenda, vigente en FAQTURE y PRO']]);
    assert.deepEqual(brief([sale({ status: 'A' }), faqture({ status: 'P' }), pro({ status: '11' })]).map((f) => f.slice(0, 2)), [['ANNULLED', 'MEDIUM']]);
    assert.deepEqual(brief([sale({ status: 'A' }), faqture({ status: 'A' }), pro({ status: '13' })]).map((f) => f.slice(0, 2)), [['ANNULLED', 'CRITICAL']]);
});

test('sin completar: registrado o enviado sin respuesta, solo si ya pasó el día', () => {
    const documents = [sale(), faqture({ status: 'Y' }), pro({ status: '01' })];
    assert.deepEqual(brief(documents), [['PENDING', 'HIGH', 'Registrado en PRO, sin enviar a SUNAT']]);
    assert.deepEqual(brief(documents, { today: '2026-12-10' }), []);
    assert.deepEqual(brief([sale(), faqture({ status: '?' }), pro()]), [['PENDING', 'MEDIUM', 'Estado desconocido: ? en FAQTURE']]);
});

test('fechas: otro mes es más grave, también si una fuente lo tiene fuera del rango', () => {
    assert.deepEqual(brief([sale(), faqture(), pro({ issueDate: '2026-12-11' })]).map((f) => f.slice(0, 2)), [['DATE', 'MEDIUM']]);
    assert.deepEqual(brief([sale(), faqture()], { outOfRange: { PRO: new Map([[`${TAX_ID}-03-B001-1`, '2026-11-30']]) } }),
        [['DATE', 'HIGH', 'Fecha de emisión en otro mes: 10/12/2026 en Zenda, 10/12/2026 en FAQTURE y 30/11/2026 en PRO']]);
});

test('tipo: serie B declarada como factura', () => {
    assert.deepEqual(brief([sale(), faqture(), pro({ documentType: '01' })]),
        [['TYPE', 'MEDIUM', 'Serie de boleta declarada con tipo 01 en PRO']]);
});

test('notas de crédito: afectado inexistente, anulado o menor que la nota', () => {
    const cited = { document_type: '03', series: 'B001', number: 1, issue_date: '2026-12-10' };
    const note = (affected = cited, total = '10') => [
        sale({ kind: 'CREDIT_NOTE', document_type: '07', series: 'BC01', amounts: { total }, affected }),
        faqture({ documentType: '07', series: 'BC01', total, json: { totales: {} } }),
        pro({ documentType: '07', series: 'BC01', total, taxable: null, igv: null, affectedJson: { document_type_id: '03', series: affected.series, number: affected.number } }),
    ];
    const three = [sale(), faqture(), pro()];
    assert.deepEqual(brief([...three, ...note()]), []);
    assert.deepEqual(brief([...three, ...note(cited, '200')]).map((f) => f[2]), ['Nota por 200, mayor que el total de B001-1 (118)']);
    assert.deepEqual(brief([...three, ...note({ ...cited, number: 9 })]).map((f) => f[2]), ['Afecta a B001-9, que no existe en PRO']);
    assert.deepEqual(brief([...three, ...note({ ...cited, number: 9, issue_date: '2026-10-01' })]), []);
    const annulled = [sale({ status: 'A' }), faqture({ status: 'A' }), pro({ status: '11' })];
    assert.deepEqual(brief([...annulled, ...note()]).map((f) => f[2]), ['Afecta a B001-1, que está anulado']);
});

test('la nota de crédito resta del total vigente', () => {
    const { summary } = run([pro(), pro({ documentType: '07', series: 'BC01', total: '18' })], { sources: ['PRO'] });
    assert.deepEqual(summary.sources.PRO.effectiveTotals, { PEN: '100' });
});

test('sin sistema de venta se compara FAQTURE con el PRO', () => {
    const options = { sources: ['FAQTURE', 'PRO'], salesLabel: 'la venta' };
    assert.deepEqual(brief([faqture(), pro()], options), []);
    assert.deepEqual(brief([faqture()], options), [['EXISTENCE', 'CRITICAL', 'En FAQTURE (vigente), no emitido en PRO']]);
    assert.deepEqual(brief([pro()], options), [['EXISTENCE', 'HIGH', 'En PRO, no está en FAQTURE']]);
    assert.deepEqual(brief([faqture({ status: 'A' }), pro()], options), [['ANNULLED', 'CRITICAL', 'Anulado en FAQTURE, vigente en PRO']]);
});
