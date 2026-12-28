const { presentSides, describeStatus, joinList, effectiveDifference, createFinding } = require('./helpers');

const LEADS = [
    ['ERROR_ANULACION', 'Error al anular'],
    ['ANULACION_PENDIENTE', 'Anulación pendiente'],
];
const labels = (sides) => joinList(sides.map((side) => side.label));

/**
 * Regla 3 · Anulados: anulado en una fuente y vigente en otra, o con la anulación pendiente o con error.
 * Crítica, salvo que la venta y el PRO ya lo tengan anulado y solo falte actualizar FAQTURE.
 */
const annulledRule = {
    rule: 'ANNULLED',
    evaluate(context) {
        const findings = [];
        for (const group of context.groups.values()) {
            const sides = presentSides(group, context);
            if (sides.length < 2) continue;
            const inStatus = (status) => sides.filter((side) => side.status === status);

            let message = null;
            const unfinished = LEADS.find(([status]) => inStatus(status).length);
            if (unfinished) {
                const [status, lead] = unfinished;
                const rest = sides.filter((side) => side.status !== status);
                message = `${lead} en ${labels(inStatus(status))}${rest.length ? `; ${describeStatus(rest)}` : ''}`;
            } else if (inStatus('ANULADO').length && inStatus('ACEPTADO').length) {
                message = `Anulado en ${labels(inStatus('ANULADO'))}, vigente en ${labels(inStatus('ACEPTADO'))}`;
            }
            if (!message) continue;

            const others = sides.filter((side) => side.source !== 'FAQTURE');
            const onlyFaqture = context.sources.includes('PRO') && group.PRO.length > 0
                && others.every((side) => side.status === 'ANULADO');
            findings.push(createFinding(
                group, context, 'ANNULLED', onlyFaqture ? 'MEDIUM' : 'CRITICAL', message, effectiveDifference(group, context),
            ));
        }
        return findings;
    },
};

module.exports = { annulledRule };
