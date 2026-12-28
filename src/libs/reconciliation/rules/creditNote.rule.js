const { toUnits } = require('../amounts');
const { buildDocumentKey, deduceDocumentType } = require('../documentKey');
const { typeOf, createFinding } = require('./helpers');

/** Afectado de la nota: el que cita quien la emitió, con la fecha que aporte cualquier fuente. */
const affectedOf = (group) => {
    const cited = [group.PRO[0], group.FAQTURE[0], group.SALES[0]]
        .map((document) => document?.affected)
        .filter((affected) => affected?.series && affected.number);
    const [primary] = cited;
    if (!primary) return null;
    const same = (field) => cited.find((other) =>
        other[field] && other.series === primary.series && other.number === primary.number)?.[field] ?? null;
    return { ...primary, documentType: same('documentType'), issueDate: same('issueDate') };
};

/**
 * Regla 6b · NC referenciadas: afecta a un comprobante que no existe en el emisor, que está anulado o que
 * vale menos que la nota. Si el afectado puede ser de fuera del rango no se afirma que no exista.
 */
const creditNoteRule = {
    rule: 'CREDIT_NOTE',
    evaluate(context) {
        const emitter = context.sources.includes('PRO') ? 'PRO' : 'FAQTURE';
        if (!context.sources.includes(emitter)) return [];
        const tolerance = toUnits(context.tolerance);
        const findings = [];

        for (const group of context.groups.values()) {
            const note = group.PRO[0] ?? group.FAQTURE[0] ?? group.SALES[0];
            if (typeOf(note) !== '07') continue;
            const affected = affectedOf(group);
            const type = affected && (affected.documentType ?? deduceDocumentType(affected.series));
            if (!type) continue;
            const key = buildDocumentKey(note.issuerTaxId, type, affected.series, affected.number);
            if (context.outOfRange?.[emitter]?.has(key)) continue; // existe, con otra fecha

            const ref = `${affected.series}-${affected.number}`;
            const target = context.groups.get(key);
            const issued = target?.[emitter][0];
            let message = null;
            if (!issued) {
                const inRange = !!target || (affected.issueDate >= context.dateFrom && affected.issueDate <= context.dateTo);
                if (inRange) message = `Afecta a ${ref}, que no existe en ${emitter}`;
            } else if (issued.canonicalStatus === 'ANULADO') {
                message = `Afecta a ${ref}, que está anulado`;
            } else if (note.amounts.total !== null && issued.amounts.total !== null
                && toUnits(note.amounts.total) - toUnits(issued.amounts.total) > tolerance) {
                message = `Nota por ${note.amounts.total}, mayor que el total de ${ref} (${issued.amounts.total})`;
            }
            if (message) findings.push(createFinding(group, context, 'CREDIT_NOTE', 'HIGH', message));
        }
        return findings;
    },
};

module.exports = { creditNoteRule, affectedOf };
