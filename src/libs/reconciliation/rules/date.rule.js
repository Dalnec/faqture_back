const { sidesOf, joinList, createFinding } = require('./helpers');

/**
 * Regla 5 · Fechas: la emisión tiene fechas distintas entre fuentes. Alta si cae en otro mes (cambia el
 * periodo tributario), si no Media. Incluye lo que una fuente tiene con una fecha de fuera del rango.
 */
const dateRule = {
    rule: 'DATE',
    evaluate(context) {
        const findings = [];
        for (const group of context.groups.values()) {
            const dated = sidesOf(group, context)
                .map((side) => ({
                    label: side.label,
                    date: side.document ? side.document.issueDate : context.outOfRange?.[side.source]?.get(group.key),
                }))
                .filter((side) => side.date);
            if (new Set(dated.map((side) => side.date)).size < 2) continue;
            const otherMonth = new Set(dated.map((side) => side.date.slice(0, 7))).size > 1;
            const lead = otherMonth ? 'Fecha de emisión en otro mes' : 'Fecha de emisión distinta';
            const detail = joinList(dated.map((side) => `${side.date.split('-').reverse().join('/')} en ${side.label}`));
            findings.push(createFinding(group, context, 'DATE', otherMonth ? 'HIGH' : 'MEDIUM', `${lead}: ${detail}`));
        }
        return findings;
    },
};

module.exports = { dateRule };
