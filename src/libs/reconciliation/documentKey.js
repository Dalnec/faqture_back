/**
 * Clave única de un comprobante: RUC emisor + tipo deducido + serie en mayúsculas + número entero.
 * `BX01-0004101` y `bx01-4101` son el mismo comprobante en las tres fuentes.
 */
const NOTE_TYPES = ['07', '08'];
/** Los únicos que se concilian: notas de venta (80) y guías (09, 31) no se declaran como venta. */
const DOCUMENT_TYPES = ['01', '03', ...NOTE_TYPES];
const MAX_DOCUMENT_NUMBER = 99999999; // correlativo SUNAT: hasta 8 dígitos

const isNoteType = (type) => NOTE_TYPES.includes(type);

const normalizeSeries = (value) => {
    const series = String(value ?? '').trim().toUpperCase();
    return /^[A-Z0-9]{1,10}$/.test(series) ? series : null;
};

const normalizeNumber = (value) => {
    const text = String(value ?? '').trim();
    if (!/^\d+$/.test(text)) return null;
    const number = Number(text);
    return number > 0 && number <= MAX_DOCUMENT_NUMBER ? number : null;
};

const normalizeTaxId = (value) => {
    const taxId = String(value ?? '').trim();
    return /^\d{11}$/.test(taxId) ? taxId : null;
};

/**
 * F → 01 (factura), B → 03 (boleta). El de una nota lo da el origen, porque comparte la letra con el
 * comprobante que afecta. Null si la serie no permite deducirlo: no se adivina.
 */
const deduceDocumentType = (series, declaredType) => {
    if (isNoteType(declaredType)) return declaredType;
    if (series.startsWith('F')) return '01';
    if (series.startsWith('B')) return '03';
    return null;
};

const buildDocumentKey = (taxId, documentType, series, number) => `${taxId}-${documentType}-${series}-${number}`;

/** Clave de una fila ya guardada en FAQTURE o en el PRO; null si no se puede identificar. */
const keyOfRow = (taxId, row) => {
    const series = normalizeSeries(row.series);
    const number = normalizeNumber(row.number);
    const type = series && (deduceDocumentType(series, row.documentType) ?? row.documentType);
    return type && number ? buildDocumentKey(taxId, type, series, number) : null;
};

module.exports = {
    NOTE_TYPES, DOCUMENT_TYPES, isNoteType, normalizeSeries, normalizeNumber, normalizeTaxId,
    deduceDocumentType, buildDocumentKey, keyOfRow,
};
