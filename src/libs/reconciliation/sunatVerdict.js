const { joinList } = require('./rules/helpers');

/** Qué afirma cada estado sobre el comprobante en SUNAT. */
const SUNAT_STANDING = {
    ACCEPTED: 'VALID', AUTHORIZED: 'VALID', ANNULLED: 'VOIDED', REJECTED: 'REJECTED', NOT_FOUND: 'ABSENT',
};
const SOURCE_STANDING = { // DESCONOCIDO no está: sin saber qué afirma la fuente, no se la juzga
    ACEPTADO: 'VALID', ANULACION_PENDIENTE: 'VALID', ERROR_ANULACION: 'VALID', ANULADO: 'VOIDED', RECHAZADO: 'REJECTED',
    SIN_ENVIAR: 'ABSENT', ERROR_ENVIO: 'ABSENT', ESPERANDO: 'ABSENT',
};
const UNFINISHED_VOID = ['ANULACION_PENDIENTE', 'ERROR_ANULACION'];

/** SUNAT no registra los rechazados: «No existe» también confirma un rechazo. */
const agrees = (standing, official) => standing === official || (official === 'ABSENT' && standing === 'REJECTED');

/**
 * Quién tiene razón según SUNAT, que es la palabra final. Null si no respondió. Solo informa: no cambia
 * el estado de ningún comprobante.
 * @param {string|null} sunatStatus
 * @param {Array<{ source: string, label: string, status: string|null }>} sides fuentes leídas; status null = no lo tiene
 * @param {boolean} [unlinkedSeries] ningún sistema de venta conectado usa la serie: no se puede decir que le falta
 */
const sunatVerdict = (sunatStatus, sides, unlinkedSeries = false) => {
    const official = SUNAT_STANDING[sunatStatus];
    if (!official) return null;
    const judged = sides
        .filter((side) => side.status || !(unlinkedSeries && side.source === 'SALES'))
        .map((side) => ({ ...side, standing: side.status ? SOURCE_STANDING[side.status] : 'ABSENT' }));
    if (!judged.length || judged.some((side) => !side.standing)) return null;

    if (official === 'VALID' && judged.some((side) => UNFINISHED_VOID.includes(side.status))) {
        return 'Sigue vigente: la anulación no se completó';
    }
    if (official === 'ABSENT') {
        // Quien habla con SUNAT es el PRO; FAQTURE solo cuenta si el comprobante no está en él.
        const emitter = ['PRO', 'FAQTURE'].map((source) => judged.find((side) => side.source === source && side.status)).find(Boolean);
        // Con un CDR de por medio no se afirma que el emisor esté mal.
        if (['VALID', 'VOIDED'].includes(emitter?.standing)) return `SUNAT no lo encuentra: revisar su CDR en ${emitter.label}`;
        if (emitter?.standing !== 'REJECTED' && judged.some((side) => side.standing === 'VALID')) return 'No está en SUNAT: falta emitirlo';
    }

    const labels = (test) => joinList(judged.filter(test).map((side) => side.label));
    const right = (side) => agrees(side.standing, official);
    if (judged.every(right)) return judged.length > 1 ? `${labels(right)} coinciden con SUNAT` : `${labels(right)} está bien`;
    const good = judged.filter(right).length;
    const wrong = judged.filter((side) => !right(side) && side.status).length;
    const verdict = [
        good && `${labels(right)} ${good > 1 ? 'están' : 'está'} bien`,
        wrong && `${labels((side) => !right(side) && side.status)} ${wrong > 1 ? 'están' : 'está'} mal`,
        judged.some((side) => !right(side) && !side.status) && `Falta en ${labels((side) => !right(side) && !side.status)}`,
        unlinkedSeries && 'falta conectar el sistema que usa la serie',
    ];
    return verdict.filter(Boolean).join(' · ');
};

module.exports = { sunatVerdict };
