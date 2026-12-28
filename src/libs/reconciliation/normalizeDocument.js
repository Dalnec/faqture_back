const { parseJsonField } = require('../json.libs');
const { parseAmount } = require('./amounts');
const { canonicalStatus } = require('./canonicalStatus');
const {
    isNoteType, normalizeSeries, normalizeNumber, normalizeTaxId, deduceDocumentType, buildDocumentKey,
} = require('./documentKey');

const text = (value) => String(value ?? '').trim() || null;
const isoDate = (value) => (/^\d{4}-\d{2}-\d{2}$/.test(String(value ?? '').trim()) ? String(value).trim() : null);

const AMOUNT_FIELDS = ['taxable', 'exempt', 'unaffected', 'export', 'free', 'igv', 'icbper', 'total'];
const parseAmounts = (amounts) =>
    Object.fromEntries(AMOUNT_FIELDS.map((field) => [field, parseAmount(amounts?.[field])]));

const parseAffected = (affected) => ({
    documentType: text(affected?.documentType),
    series: normalizeSeries(affected?.series),
    number: normalizeNumber(affected?.number),
    issueDate: isoDate(affected?.issueDate),
});

/**
 * Lleva un comprobante de cualquier fuente a la misma forma. Rechaza, con el motivo, el que no se puede
 * identificar sin adivinar.
 * @returns {{ document: object } | { rejected: { source, sourceId, reason } }}
 */
const build = (raw) => {
    const reject = (reason) => ({ rejected: { source: raw.source, sourceId: String(raw.sourceId), reason } });
    const taxId = normalizeTaxId(raw.taxId);
    if (!taxId) return reject('RUC emisor inválido');
    const series = normalizeSeries(raw.series);
    if (!series) return reject('Serie inválida');
    const number = normalizeNumber(raw.number);
    if (number === null) return reject('Número inválido');
    const declaredType = text(raw.declaredType);
    const deducedType = deduceDocumentType(series, raw.noteType ?? declaredType);
    const type = deducedType ?? declaredType;
    if (!type) return reject('Tipo de comprobante no determinable');

    return {
        document: {
            source: raw.source,
            sourceId: String(raw.sourceId),
            key: buildDocumentKey(taxId, type, series, number),
            issuerTaxId: taxId,
            declaredType,
            deducedType,
            series,
            number,
            issueDate: isoDate(raw.issueDate),
            currencyCode: text(raw.currency),
            amounts: parseAmounts(raw.amounts),
            canonicalStatus: canonicalStatus(raw.source, raw.status),
            rawStatus: text(raw.status),
            customer: { docNumber: text(raw.customer?.docNumber), name: text(raw.customer?.name) },
            affected: isNoteType(type) ? parseAffected(raw.affected) : null,
        },
    };
};

/** Comprobante de la API de un sistema de venta (contrato CONC-SPEC-01). */
const normalizeSalesDocument = (raw, kind) => build({
    source: 'SALES',
    sourceId: raw.id,
    taxId: raw.issuer_ruc,
    declaredType: raw.document_type,
    noteType: kind === 'CREDIT_NOTE' && !isNoteType(text(raw.document_type)) ? '07' : null,
    series: raw.series,
    number: raw.number,
    issueDate: raw.issue_date,
    currency: raw.currency,
    amounts: raw.amounts,
    status: raw.status,
    customer: { docNumber: raw.customer?.doc_number, name: raw.customer?.name },
    affected: {
        documentType: raw.affected?.document_type,
        series: raw.affected?.series,
        number: raw.affected?.number,
        issueDate: raw.affected?.issue_date,
    },
});

/**
 * Fila de `${tenant}.document`. El total es la columna `amount`; el desglose sale del JSON recibido.
 * @param {object} [affected] comprobante afectado ya resuelto, si la nota lo cita por `external_id`
 */
const normalizeFaqtureDocument = (row, taxId, affected) => {
    const json = parseJsonField(row.json_format, {});
    const totals = json.totales ?? {};
    const cited = json.documento_afectado ?? {};
    return build({
        source: 'FAQTURE',
        sourceId: row.id,
        taxId,
        declaredType: row.documentType,
        series: row.series,
        number: row.number,
        issueDate: row.issueDate,
        currency: json.codigo_tipo_moneda,
        amounts: {
            taxable: totals.total_operaciones_gravadas,
            exempt: totals.total_operaciones_exoneradas,
            unaffected: totals.total_operaciones_inafectas,
            export: totals.total_exportacion,
            free: totals.total_operaciones_gratuitas,
            igv: totals.total_igv,
            icbper: totals.total_impuestos_bolsa_plastica,
            total: row.total,
        },
        status: row.status,
        customer: { docNumber: row.customerNumber, name: row.customerName },
        affected: affected ?? {
            documentType: cited.codigo_tipo_documento,
            series: cited.serie_documento,
            number: cited.numero_documento,
            issueDate: cited.fecha_documento,
        },
    });
};

/** Fila de `documents` del PRO 8. Sus notas suelen citar al afectado solo en `data_affected_document`. */
const normalizeProDocument = (row, taxId) => {
    const cited = parseJsonField(row.affectedJson, {});
    return build({
        source: 'PRO',
        sourceId: row.id,
        taxId,
        declaredType: row.documentType,
        series: row.series,
        number: row.number,
        issueDate: row.issueDate,
        currency: row.currency,
        amounts: row,
        status: row.status,
        affected: row.affectedSeries
            ? {
                documentType: row.affectedType,
                series: row.affectedSeries,
                number: row.affectedNumber,
                issueDate: row.affectedDate,
            }
            : { documentType: cited.document_type_id, series: cited.series, number: cited.number },
    });
};

module.exports = { normalizeSalesDocument, normalizeFaqtureDocument, normalizeProDocument };
