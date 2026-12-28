const { STATUS_MAP, validateVoucherOnSunat, formatDateForSunat } = require('../sunatValidation.libs');
const { DOCUMENT_TYPES } = require('./documentKey');

/** Solo se consultan los comprobantes con estas diferencias: nunca los que cuadran. */
const ARBITRATED_RULES = ['REJECTED', 'ANNULLED', 'EXISTENCE', 'PENDING'];
const CONCURRENCY = 3;
const MAX_QUERIES = 500;
/** Con SUNAT caída, 500 consultas de 30 s tardarían más de una hora: tras estos fallos seguidos se deja de insistir. */
const MAX_CONSECUTIVE_FAILURES = 9;
const UNVERIFIED = 'SIN_VERIFICAR';

const isArbitrable = (finding) =>
    ARBITRATED_RULES.includes(finding.rule) && !!finding.issueDate && DOCUMENT_TYPES.includes(finding.documentType);

/**
 * Consulta en SUNAT, una vez por comprobante, los que tienen diferencias. Solo lee. Si SUNAT no responde,
 * el hallazgo queda «sin verificar» y la corrida sigue.
 */
const arbitrate = async (taxId, findings, { validate = validateVoucherOnSunat } = {}) => {
    const candidates = new Map();
    for (const finding of findings) {
        if (isArbitrable(finding) && !candidates.has(finding.documentKey)) candidates.set(finding.documentKey, finding);
    }
    // Con más candidatos que el tope, primero los que están en la venta y los más graves.
    const queue = [...candidates.values()]
        .sort((a, b) => Number(!a.salesStatus) - Number(!b.salesStatus)
            || Number(b.severity === 'CRITICAL') - Number(a.severity === 'CRITICAL'))
        .slice(0, MAX_QUERIES);
    let reason = candidates.size > MAX_QUERIES
        ? `Se consultaron los primeros ${MAX_QUERIES} comprobantes; el resto queda sin verificar` : null;

    const statuses = new Map();
    let queried = 0;
    let failures = 0;
    let stopped = false;
    const worker = async () => {
        while (queue.length && !stopped) {
            const finding = queue.shift();
            queried += 1;
            try {
                const response = await validate({
                    ruc: taxId,
                    codigoComp: finding.documentType,
                    serie: finding.series,
                    numero: finding.number,
                    fechaEmision: formatDateForSunat(finding.issueDate),
                    monto: finding.proTotal ?? finding.faqtureTotal ?? finding.salesTotal ?? 0,
                });
                const status = STATUS_MAP[String(response?.data?.estadoCp ?? '')];
                if (status) statuses.set(finding.documentKey, status);
                failures = 0;
            } catch (error) {
                failures += 1;
                if (error.code === 'SUNAT_NOT_CONFIGURED') {
                    stopped = true;
                    queried = 0;
                    reason = 'La consulta a SUNAT no está configurada en el servidor';
                } else if (failures >= MAX_CONSECUTIVE_FAILURES && !stopped) {
                    stopped = true;
                    reason = 'SUNAT no responde: el resto queda sin verificar';
                    console.warn(`[Conciliación] SUNAT no responde para ${taxId}: ${error.message}`);
                }
            }
        }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));

    return {
        findings: findings.map((finding) => (isArbitrable(finding)
            ? { ...finding, sunatStatus: statuses.get(finding.documentKey) ?? UNVERIFIED } : finding)),
        summary: {
            candidates: candidates.size, queried, verified: statuses.size, unverified: candidates.size - statuses.size, reason,
        },
    };
};

module.exports = { arbitrate, UNVERIFIED };
