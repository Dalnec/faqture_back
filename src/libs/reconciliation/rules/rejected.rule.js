const { presentSides, describeStatus, effectiveDifference, createFinding } = require('./helpers');

/**
 * Fuente que rechaza, o null. Manda el PRO, que es quien habla con SUNAT: si él ya lo tiene resuelto, un
 * error viejo en FAQTURE es solo un estado sin actualizar (regla 7). Si no está en el PRO, lo dice la 4.
 */
const rejectingSide = (sides, context) => {
    const pro = sides.find((side) => side.source === 'PRO');
    if (pro?.status === 'RECHAZADO') return pro;
    if (pro && !['SIN_ENVIAR', 'ESPERANDO', 'DESCONOCIDO'].includes(pro.status)) return null;
    if (!pro && context.sources.includes('PRO')) return null;
    return sides.find((side) => side.source === 'FAQTURE' && ['RECHAZADO', 'ERROR_ENVIO'].includes(side.status));
};

/** Regla 2 · Rechazados: rechazado o con error de envío, y sin anular en la venta. */
const rejectedRule = {
    rule: 'REJECTED',
    evaluate(context) {
        const findings = [];
        for (const group of context.groups.values()) {
            const sides = presentSides(group, context);
            if (sides.length < 2 || group.SALES[0]?.canonicalStatus === 'ANULADO') continue;
            const rejecting = rejectingSide(sides, context);
            if (!rejecting) continue;
            const lead = rejecting.status === 'RECHAZADO'
                ? `Rechazado en ${rejecting.label}`
                : `Error de envío en ${rejecting.label} sin reenviar`;
            const message = `${lead}; ${describeStatus(sides.filter((side) => side !== rejecting))}`;
            findings.push(createFinding(group, context, 'REJECTED', 'CRITICAL', message, effectiveDifference(group, context)));
        }
        return findings;
    },
};

module.exports = { rejectedRule };
