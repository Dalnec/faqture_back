const { isNoteType } = require('../documentKey');
const { presentSides, joinList, createFinding, TYPE_LABEL } = require('./helpers');

/** Regla 6a · Tipo y serie: el tipo declarado no es el de su serie (F→01, B→03). Las notas se excluyen. */
const typeRule = {
    rule: 'TYPE',
    evaluate(context) {
        const findings = [];
        for (const group of context.groups.values()) {
            const wrong = presentSides(group, context).filter(({ document }) =>
                document.declaredType && document.deducedType && !isNoteType(document.deducedType)
                && document.declaredType !== document.deducedType);
            if (!wrong.length) continue;
            const detail = joinList(wrong.map((side) => `tipo ${side.document.declaredType} en ${side.label}`));
            const message = `Serie de ${TYPE_LABEL[wrong[0].document.deducedType]} declarada con ${detail}`;
            findings.push(createFinding(group, context, 'TYPE', 'MEDIUM', message));
        }
        return findings;
    },
};

module.exports = { typeRule };
