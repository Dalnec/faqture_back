const { presentSides, describeStatus, createFinding } = require('./helpers');

const UNSENT = ['SIN_ENVIAR', 'ERROR_ENVIO', 'ESPERANDO', 'RECHAZADO'];

/** Regla 7 · Sin completar: lo que quedó a medio camino hacia SUNAT, o un estado que nadie actualizó. */
const pendingRule = {
    rule: 'PENDING',
    evaluate(context) {
        const findings = [];
        const add = (group, severity, message) => findings.push(createFinding(group, context, 'PENDING', severity, message));

        for (const group of context.groups.values()) {
            const sides = presentSides(group, context);
            const unknown = sides.filter((side) => side.status === 'DESCONOCIDO');
            if (unknown.length) {
                const raw = unknown.map((side) => `${side.document.rawStatus ?? 'vacío'} en ${side.label}`).join(', ');
                add(group, 'MEDIUM', `Estado desconocido: ${raw}`);
                continue;
            }
            const base = sides[0].document;
            if (base.issueDate && base.issueDate >= context.today) continue; // hoy aún está en su proceso normal

            const pro = sides.find((side) => side.source === 'PRO');
            if (pro?.status === 'SIN_ENVIAR') {
                add(group, 'HIGH', 'Registrado en PRO, sin enviar a SUNAT');
            } else if (pro?.status === 'ESPERANDO') {
                add(group, 'HIGH', 'Enviado por PRO, sin respuesta final de SUNAT');
            } else if (pro?.status === 'ACEPTADO') {
                const stale = sides.filter((side) => UNSENT.includes(side.status));
                if (stale.length) add(group, 'MEDIUM', `Vigente en PRO; sin actualizar: ${describeStatus(stale)}`);
            }
        }
        return findings;
    },
};

module.exports = { pendingRule };
