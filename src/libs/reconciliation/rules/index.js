const { amountRule } = require('./amount.rule');
const { annulledRule } = require('./annulled.rule');
const { creditNoteRule } = require('./creditNote.rule');
const { dateRule } = require('./date.rule');
const { existenceRule } = require('./existence.rule');
const { pendingRule } = require('./pending.rule');
const { rejectedRule } = require('./rejected.rule');
const { typeRule } = require('./type.rule');

/**
 * Reglas de cada corrida. Cada una es pura (sin leer ni escribir), recibe toda la corrida y emite a lo
 * sumo un hallazgo por comprobante. Una regla nueva se agrega aquí; la corrida no cambia.
 */
const RULES = [amountRule, rejectedRule, annulledRule, existenceRule, dateRule, typeRule, creditNoteRule, pendingRule];
const RULE_NAMES = RULES.map(({ rule }) => rule);
const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM'];

module.exports = { RULES, RULE_NAMES, SEVERITIES };
