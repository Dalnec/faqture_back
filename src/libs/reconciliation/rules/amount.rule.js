const { toUnits, toText } = require('../amounts');
const { presentSides, joinList, createFinding } = require('./helpers');

const COMPARED_AMOUNTS = [
    ['total', 'total'],
    ['taxable', 'base imponible'],
    ['igv', 'IGV'],
    ['exempt', 'exonerado'],
    ['icbper', 'ICBPER'],
];

/** Regla 1 · Montos: vigente en varias fuentes y algún monto difiere en más que la tolerancia. */
const amountRule = {
    rule: 'AMOUNT',
    evaluate(context) {
        const tolerance = toUnits(context.tolerance);
        const findings = [];
        for (const group of context.groups.values()) {
            const sides = presentSides(group, context).filter((side) => side.status === 'ACEPTADO');
            if (sides.length < 2) continue;

            const withCurrency = sides.filter((side) => side.document.currencyCode);
            if (new Set(withCurrency.map((side) => side.document.currencyCode)).size > 1) {
                const detail = joinList(withCurrency.map((side) => `${side.document.currencyCode} en ${side.label}`));
                findings.push(createFinding(group, context, 'AMOUNT', 'HIGH', `Moneda distinta: ${detail}`));
                continue;
            }

            const differing = COMPARED_AMOUNTS.filter(([field]) => {
                const values = sides.map((side) => side.document.amounts[field]).filter((v) => v !== null).map(toUnits);
                if (values.length < 2) return false;
                const [min, max] = values.reduce(([lo, hi], v) => [v < lo ? v : lo, v > hi ? v : hi], [values[0], values[0]]);
                return max - min > tolerance;
            });
            if (!differing.length) continue;

            const others = differing.filter(([field]) => field !== 'total').map(([, label]) => label);
            const totals = sides.filter((side) => side.document.amounts.total !== null);
            const message = differing[0][0] === 'total'
                ? `Total distinto: ${joinList(totals.map((side) => `${side.document.amounts.total} en ${side.label}`))}`
                    + (others.length ? `; también ${joinList(others)}` : '')
                : `Mismo total con ${joinList(others)} distinto`;
            const difference = totals.length > 1
                ? toText(toUnits(totals[0].document.amounts.total) - toUnits(totals[totals.length - 1].document.amounts.total))
                : null;
            findings.push(createFinding(group, context, 'AMOUNT', 'HIGH', message, difference));
        }
        return findings;
    },
};

module.exports = { amountRule };
