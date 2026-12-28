const { toUnits, toText, abs } = require('./amounts');
const { RULES } = require('./rules');
const { SOURCES, effectiveUnits, findUnlinkedSeries, typeOf } = require('./rules/helpers');

const ONE_CENT = toUnits('0.01');

/** Agrupa por clave conservando el orden de llegada: { key, SALES: [], FAQTURE: [], PRO: [] }. */
const groupDocuments = (documents) => {
    const groups = new Map();
    for (const document of documents) {
        if (!groups.has(document.key)) {
            groups.set(document.key, { key: document.key, ...Object.fromEntries(SOURCES.map((source) => [source, []])) });
        }
        groups.get(document.key)[document.source].push(document);
    }
    return groups;
};

/** Cuánto se parece una venta repetida a lo emitido: total, cliente y vigencia. */
const matchScore = (sale, emitted) => {
    const sameTotal = sale.amounts.total !== null && emitted.amounts.total !== null
        && abs(toUnits(sale.amounts.total) - toUnits(emitted.amounts.total)) <= ONE_CENT;
    const sameCustomer = !!sale.customer.docNumber && sale.customer.docNumber === emitted.customer.docNumber;
    return (sameTotal ? 4 : 0) + (sameCustomer ? 2 : 0) + (effectiveUnits(sale) ? 1 : 0);
};

/**
 * Si dos sistemas de venta tienen el mismo comprobante, pone primero el que se parece a lo emitido: las
 * reglas comparan el primero y así no se acusa al sistema equivocado.
 */
const preferMatching = (documents) => {
    const later = new Set();
    for (const { SALES, FAQTURE, PRO } of groupDocuments(documents).values()) {
        const emitted = FAQTURE[0] ?? PRO[0];
        if (SALES.length < 2 || !emitted) continue;
        const [best] = [...SALES].sort((a, b) => matchScore(b, emitted) - matchScore(a, emitted));
        for (const sale of SALES) if (sale !== best) later.add(sale);
    }
    return [...documents.filter((document) => !later.has(document)), ...later];
};

/** Aporte al total vigente: 0 si no está ACEPTADO; la nota de crédito resta, como en el Registro de Ventas. */
const signedUnits = (document) => (typeOf(document) === '07' ? -effectiveUnits(document) : effectiveUnits(document));

const summarizeSource = (documents) => {
    const byStatus = {};
    const totals = {};
    for (const document of documents) {
        byStatus[document.canonicalStatus] = (byStatus[document.canonicalStatus] ?? 0) + 1;
        if (document.canonicalStatus !== 'ACEPTADO') continue;
        const currency = document.currencyCode ?? 'SIN_DATO';
        totals[currency] = (totals[currency] ?? 0n) + signedUnits(document);
    }
    return {
        documents: documents.length,
        byStatus,
        effectiveTotals: Object.fromEntries(Object.entries(totals).map(([currency, units]) => [currency, toText(units)])),
    };
};

/** Total vigente de la primera fuente menos el de la última, por moneda: venta − PRO si se leyó todo. */
const totalDifferences = (summaries) => {
    const [first, last] = [summaries[0].effectiveTotals, summaries[summaries.length - 1].effectiveTotals];
    return Object.fromEntries([...new Set([...Object.keys(first), ...Object.keys(last)])].map((currency) =>
        [currency, toText(toUnits(first[currency] ?? '0') - toUnits(last[currency] ?? '0'))]));
};

/**
 * Evalúa las reglas sobre los comprobantes ya normalizados. Pura: no lee ni escribe.
 * @param {object[]} documents
 * @param {{ sources: string[], tolerance: string, dateFrom: string, dateTo: string, today: string,
 *           salesLabel: string, salesOrigins?: string[], outOfRange?: Record<string, Map<string, string>> }} options
 */
const evaluateRun = (documents, options) => {
    const sources = SOURCES.filter((source) => options.sources.includes(source));
    const groups = groupDocuments(documents);
    const context = { ...options, sources, groups };
    const findings = RULES.flatMap((rule) => rule.evaluate(context));

    const summary = { sources: {}, rules: {} };
    for (const source of sources) {
        summary.sources[source] = summarizeSource(documents.filter((document) => document.source === source));
    }
    summary.differences = totalDifferences(sources.map((source) => summary.sources[source]));
    if (options.salesOrigins?.length > 1) {
        summary.salesOrigins = options.salesOrigins.map((label) => ({
            label, ...summarizeSource(documents.filter((document) => document.salesOrigin === label)),
        }));
    }
    if (sources.includes('SALES')) {
        const unlinked = [...findUnlinkedSeries(groups.values()).values()];
        if (unlinked.length) summary.unlinkedSeries = unlinked;
    }
    for (const { rule, severity } of findings) {
        summary.rules[rule] ??= { findings: 0, critical: 0 };
        summary.rules[rule].findings += 1;
        if (severity === 'CRITICAL') summary.rules[rule].critical += 1;
    }
    return { findings, summary };
};

module.exports = { evaluateRun, groupDocuments, preferMatching, signedUnits };
