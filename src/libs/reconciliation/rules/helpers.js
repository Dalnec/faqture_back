const { toUnits, toText } = require('../amounts');

/** En el orden en que viaja un comprobante: se vende, llega a FAQTURE y lo emite el PRO. */
const SOURCES = ['SALES', 'FAQTURE', 'PRO'];
const EMITTER_LABEL = { FAQTURE: 'FAQTURE', PRO: 'PRO' };

const STATUS_LABEL = {
    SIN_ENVIAR: 'sin enviar',
    ERROR_ENVIO: 'con error de envío',
    ESPERANDO: 'en espera de SUNAT',
    ACEPTADO: 'vigente',
    RECHAZADO: 'rechazado',
    ANULACION_PENDIENTE: 'con anulación pendiente',
    ANULADO: 'anulado',
    ERROR_ANULACION: 'con error de anulación',
    DESCONOCIDO: 'en estado desconocido',
};

const TYPE_LABEL = { '01': 'factura', '03': 'boleta', '07': 'nota de crédito', '08': 'nota de débito' };

const typeOf = (document) => document.deducedType ?? document.declaredType;
const seriesKey = (documentType, series) => `${documentType ?? ''}|${series ?? ''}`;

/** ['a', 'b', 'c'] → 'a, b y c' ('e' delante de una i: 'base imponible e IGV') */
const joinList = (items) => {
    const last = items[items.length - 1] ?? '';
    return items.length < 2 ? last : `${items.slice(0, -1).join(', ')} ${/^i/i.test(last) ? 'e' : 'y'} ${last}`;
};

const labelOf = (source, group, context) =>
    source === 'SALES' ? group.SALES[0]?.salesOrigin ?? context.salesLabel : EMITTER_LABEL[source];

/** Una entrada por fuente leída; `document` es null si el comprobante no está en ella. */
const sidesOf = (group, context) => context.sources.map((source) => ({
    source,
    label: labelOf(source, group, context),
    document: group[source][0] ?? null,
    status: group[source][0]?.canonicalStatus ?? null,
}));

const presentSides = (group, context) => sidesOf(group, context).filter((side) => side.document);

/** 'en Zenda está vigente, en FAQTURE está anulado y en PRO está anulado' */
const describeStatus = (sides) => joinList(sides.map((side) => `en ${side.label} está ${STATUS_LABEL[side.status]}`));

/** Lo que cuenta como vendido o emitido: solo el total de un comprobante ACEPTADO. */
const effectiveUnits = (document) =>
    document?.canonicalStatus === 'ACEPTADO' && document.amounts.total ? toUnits(document.amounts.total) : 0n;

/** Vigente en la primera fuente leída menos vigente en la última: venta − PRO si se leyó todo. */
const effectiveDifference = (group, context) => {
    const sum = (source) => group[source].reduce((total, document) => total + effectiveUnits(document), 0n);
    const [first, last] = [context.sources[0], context.sources[context.sources.length - 1]];
    return first === last ? null : toText(sum(first) - sum(last));
};

/** Hallazgo sobre un comprobante; sus datos salen de la primera fuente que lo tiene. */
const createFinding = (group, context, rule, severity, message, difference = null) => {
    const base = SOURCES.map((source) => group[source][0]).find(Boolean);
    const side = (source) => ({
        total: group[source][0]?.amounts.total ?? null,
        status: group[source][0]?.canonicalStatus ?? null,
    });
    return {
        documentKey: group.key,
        documentType: typeOf(base),
        series: base.series,
        number: base.number,
        issueDate: base.issueDate,
        rule,
        severity,
        message,
        salesOrigin: group.SALES[0]?.salesOrigin ?? null,
        salesTotal: side('SALES').total,
        faqtureTotal: side('FAQTURE').total,
        proTotal: side('PRO').total,
        difference,
        salesStatus: side('SALES').status,
        faqtureStatus: side('FAQTURE').status,
        proStatus: side('PRO').status,
        sunatStatus: null,
    };
};

/**
 * Series emitidas que ningún sistema de venta leído usó en el rango: casi siempre son de otro sistema
 * que falta conectar, así que no se acusa a la venta de tener faltantes.
 */
const findUnlinkedSeries = (groups) => {
    const sold = new Set();
    const emitted = new Map();
    for (const group of groups) {
        for (const document of group.SALES) sold.add(seriesKey(typeOf(document), document.series));
        const document = group.PRO[0] ?? group.FAQTURE[0];
        if (!document) continue;
        const key = seriesKey(typeOf(document), document.series);
        const entry = emitted.get(key) ?? { documentType: typeOf(document), series: document.series, documents: 0 };
        entry.documents += 1;
        emitted.set(key, entry);
    }
    for (const key of sold) emitted.delete(key);
    return emitted;
};

module.exports = {
    SOURCES, STATUS_LABEL, TYPE_LABEL, typeOf, seriesKey, joinList, sidesOf, presentSides, describeStatus,
    effectiveUnits, effectiveDifference, createFinding, findUnlinkedSeries,
};
