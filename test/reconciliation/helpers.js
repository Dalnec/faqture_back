const { normalizeSalesDocument, normalizeFaqtureDocument, normalizeProDocument } = require('../../src/libs/reconciliation/normalizeDocument');
const { evaluateRun, preferMatching } = require('../../src/libs/reconciliation/evaluateRun');

const TAX_ID = '20123456786';

/** Comprobantes mínimos y válidos de cada fuente; cada prueba cambia solo lo que le interesa. */
const sale = ({ kind = 'SALE', origin = 'Zenda', ...changes } = {}) => {
    const { document } = normalizeSalesDocument({
        id: 1, issuer_ruc: TAX_ID, document_type: '03', series: 'B001', number: 1, issue_date: '2026-12-10', currency: 'PEN',
        amounts: { total: '118.00', taxable: '100.00', igv: '18.00' }, status: 'E', customer: { doc_number: '12345678' }, ...changes,
    }, kind);
    return { ...document, salesOrigin: origin };
};
const faqture = ({ json = {}, ...changes } = {}) => normalizeFaqtureDocument({
    id: 1, documentType: '03', series: 'B001', number: 1, issueDate: '2026-12-10', total: '118.00', status: 'E',
    customerNumber: '12345678', customerName: 'Cliente',
    json_format: JSON.stringify({ codigo_tipo_moneda: 'PEN', totales: { total_operaciones_gravadas: 100, total_igv: 18 }, ...json }),
    ...changes,
}, TAX_ID).document;
const pro = (changes = {}) => normalizeProDocument({
    id: 1, documentType: '03', series: 'B001', number: 1, issueDate: '2026-12-10', currency: 'PEN',
    taxable: '100.00', igv: '18.00', total: '118.00', status: '05', ...changes,
}, TAX_ID).document;

const run = (documents, options = {}) => evaluateRun(preferMatching(documents), {
    sources: ['SALES', 'FAQTURE', 'PRO'], tolerance: '0.01', dateFrom: '2026-12-01', dateTo: '2026-12-20', today: '2026-12-28',
    salesLabel: 'Zenda', ...options,
});
/** [regla, severidad, mensaje] de cada hallazgo. */
const brief = (documents, options) => run(documents, options).findings.map((f) => [f.rule, f.severity, f.message]);

module.exports = { TAX_ID, sale, faqture, pro, run, brief };
