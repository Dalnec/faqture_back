/**
 * Estado común a todas las fuentes. Cada una traduce el suyo con una tabla explícita; lo que no está en
 * la tabla es DESCONOCIDO (no se adivina) y la conciliación lo reporta.
 */
const SALES_STATUS = {
    N: 'SIN_ENVIAR',
    X: 'ERROR_ENVIO',
    E: 'ACEPTADO',
    P: 'ANULACION_PENDIENTE',
    A: 'ANULADO',
    Y: 'ERROR_ANULACION',
};

/** `states` de `${tenant}.document` (ver SYSTEM_STATUS_LABELS en sunatValidation.libs.js). */
const FAQTURE_STATUS = {
    N: 'SIN_ENVIAR',
    M: 'SIN_ENVIAR', // modificado: vuelve a la cola de envío
    S: 'SIN_ENVIAR', // aún no se declara, y al declararse se debe anular
    X: 'ERROR_ENVIO',
    Y: 'ESPERANDO', // está en el PRO, sin confirmación de SUNAT
    E: 'ACEPTADO',
    R: 'RECHAZADO',
    P: 'ANULACION_PENDIENTE',
    C: 'ANULACION_PENDIENTE',
    Z: 'ERROR_ANULACION',
    A: 'ANULADO',
};

/** `documents.state_type_id` del PRO 8 (tabla `state_types`, comprobada en su base real). */
const PRO_STATUS = {
    '01': 'SIN_ENVIAR', // Registrado
    '03': 'ESPERANDO', // Enviado
    '05': 'ACEPTADO',
    '07': 'ACEPTADO', // Observado: SUNAT lo aceptó con observaciones
    '09': 'RECHAZADO',
    '11': 'ANULADO',
    '13': 'ANULACION_PENDIENTE', // Por anular
};

const TABLES = { SALES: SALES_STATUS, FAQTURE: FAQTURE_STATUS, PRO: PRO_STATUS };

const canonicalStatus = (source, value) => TABLES[source][String(value ?? '').trim().toUpperCase()] ?? 'DESCONOCIDO';

module.exports = { canonicalStatus };
