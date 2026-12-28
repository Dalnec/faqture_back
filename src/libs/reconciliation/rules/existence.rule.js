const { buildDocumentKey } = require('../documentKey');
const {
    SOURCES, STATUS_LABEL, TYPE_LABEL, typeOf, seriesKey, joinList, sidesOf, effectiveDifference, createFinding,
    findUnlinkedSeries,
} = require('./helpers');

/** Hasta este tamaño, un hallazgo por número que falta; un hueco mayor da uno solo por todo el tramo. */
const MAX_GAP_FINDINGS = 50;

/** Tramos de correlativo que no están en ninguna fuente leída. */
const findGaps = (groups) => {
    const bySeries = new Map();
    for (const group of groups) {
        const document = SOURCES.map((source) => group[source][0]).find(Boolean);
        const type = typeOf(document);
        const id = seriesKey(type, document.series);
        const entry = bySeries.get(id)
            ?? { taxId: document.issuerTaxId, documentType: type, series: document.series, numbers: new Set() };
        entry.numbers.add(document.number);
        bySeries.set(id, entry);
    }
    const gaps = [];
    for (const { numbers, ...entry } of bySeries.values()) {
        const sorted = [...numbers].sort((a, b) => a - b);
        for (let i = 1; i < sorted.length; i++) {
            const [first, last] = [sorted[i - 1] + 1, sorted[i] - 1];
            if (first <= last) gaps.push({ ...entry, first, last, size: last - first + 1 });
        }
    }
    return gaps;
};

/** Los números de un hueco pequeño, con su clave. */
const gapNumbers = (gap) => Array.from({ length: gap.size }, (_, i) => ({
    key: buildDocumentKey(gap.taxId, gap.documentType, gap.series, gap.first + i),
    documentType: gap.documentType,
    series: gap.series,
    number: gap.first + i,
}));

const gapFinding = ({ key, documentType, series, number }, message) => ({
    documentKey: key, documentType, series, number, issueDate: null, rule: 'EXISTENCE', severity: 'MEDIUM', message,
    salesOrigin: null, salesTotal: null, faqtureTotal: null, proTotal: null, difference: null,
    salesStatus: null, faqtureStatus: null, proStatus: null, sunatStatus: null,
});

const gapFindings = (context) => findGaps(context.groups.values()).flatMap((gap) => {
    if (gap.size > MAX_GAP_FINDINGS) {
        const [first] = gapNumbers({ ...gap, size: 1 });
        const range = `${gap.series}-${gap.first} a ${gap.series}-${gap.last}`;
        return [gapFinding(first, `Faltan ${gap.size} correlativos (${range}) en todas las fuentes`)];
    }
    const existsElsewhere = (key) => Object.values(context.outOfRange ?? {}).some((found) => found.has(key));
    return gapNumbers(gap)
        .filter(({ key }) => !existsElsewhere(key))
        .map((item) => gapFinding(item, 'Correlativo faltante en todas las fuentes'));
});

/** Comprobante repetido dentro de una fuente o entre sistemas de venta que usan la misma serie; o null. */
const duplicateMessage = (group, context) => {
    const origins = [...new Set(group.SALES.map((document) => document.salesOrigin ?? context.salesLabel))];
    const parts = origins.length > 1 ? [`Repetido en ${joinList(origins)}`] : [];
    for (const { source, label } of sidesOf(group, context)) {
        const repeatedInOne = source !== 'SALES' || origins.length === 1;
        if (repeatedInOne && group[source].length > 1) parts.push(`Duplicado dentro de ${label} (${group[source].length})`);
    }
    return parts.length ? parts.join('; ') : null;
};

/** Qué falta y dónde, o null si está en todas las fuentes leídas. */
const missingFinding = (group, context, unlinked) => {
    const sides = sidesOf(group, context);
    const present = sides.filter((side) => side.document);
    // Con otra fecha también existe: eso lo reporta la regla 5.
    const missing = sides.filter((side) => !side.document && !context.outOfRange?.[side.source]?.has(group.key));
    if (!missing.length) return null;

    const lacks = (source) => missing.some((side) => side.source === source);
    const find = (source) => present.find((side) => side.source === source);
    const sales = find('SALES');
    const faqture = find('FAQTURE');
    const document = present[0].document;

    if (lacks('SALES')) {
        const type = typeOf(document);
        const note = ['07', '08'].includes(type) ? ` (${TYPE_LABEL[type]})` : '';
        const where = unlinked.has(seriesKey(type, document.series))
            ? `con la serie ${document.series}, que ningún sistema de venta conectado usó en estas fechas`
            : `no está en ${context.salesLabel}`;
        const alsoMissing = missing.filter((side) => side.source !== 'SALES').map((side) => side.label);
        const lead = lacks('PRO') ? `En FAQTURE (${STATUS_LABEL[faqture?.status] ?? 'con otra fecha'})` : `Emitido en ${joinList(present.map((side) => side.label))}`;
        return { severity: 'HIGH', message: `${lead}, ${where}${note}${alsoMissing.length ? `; tampoco en ${joinList(alsoMissing)}` : ''}` };
    }
    if (lacks('PRO')) {
        // Recién vendido y en la cola de FAQTURE: todavía no es un faltante.
        if (faqture?.status === 'SIN_ENVIAR' && document.issueDate >= context.today) return null;
        const status = (side) => (side.status === 'ACEPTADO' && side.source === 'SALES' ? '' : ` (${STATUS_LABEL[side.status]})`);
        const where = joinList(present.map((side) => `${side.label}${status(side)}`));
        return { severity: 'CRITICAL', message: `En ${where}, no emitido en PRO${lacks('FAQTURE') ? ' ni recibido en FAQTURE' : ''}` };
    }
    if (find('PRO')) return { severity: 'HIGH', message: `En ${joinList(present.map((side) => side.label))}, no está en FAQTURE` };
    const status = sales.status === 'ACEPTADO' ? '' : ` (${STATUS_LABEL[sales.status]})`;
    return { severity: 'CRITICAL', message: `En ${sales.label}${status}, no llegó a FAQTURE` };
};

/**
 * Regla 4 · De más o de menos: vendido sin emitir (Crítica), emitido fuera de la venta o que no pasó por
 * FAQTURE (Alta), repetido (Crítica) y huecos de correlativo (Media).
 */
const existenceRule = {
    rule: 'EXISTENCE',
    evaluate(context) {
        const unlinked = context.sources.includes('SALES') ? findUnlinkedSeries(context.groups.values()) : new Map();
        const findings = [];
        for (const group of context.groups.values()) {
            const missing = missingFinding(group, context, unlinked);
            const duplicate = duplicateMessage(group, context);
            if (!missing && !duplicate) continue;
            findings.push(createFinding(
                group, context, 'EXISTENCE', duplicate ? 'CRITICAL' : missing.severity,
                [missing?.message, duplicate].filter(Boolean).join('. '), effectiveDifference(group, context),
            ));
        }
        return [...findings, ...gapFindings(context)];
    },
};

module.exports = { existenceRule, findGaps, gapNumbers, MAX_GAP_FINDINGS };
