const { parseJsonField } = require('./json.libs');

/**
 * `fecha_de_creacion`: cuándo se registró el comprobante en el sistema que lo emitió. La envía ese sistema en el JSON
 * (opcional) y no equivale a la fecha de emisión, que el usuario puede poner anterior, ni a `document.created`, que es
 * cuándo llegó a Faqture. Es un dato interno: se conserva en `json_format`, pero NUNCA se envía al PRO ni a SUNAT.
 */
const CREATION_DATE_FIELD = 'fecha_de_creacion';

const CREATION_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;

/**
 * Convierte el valor recibido en Date. Sin zona horaria se asume hora de Lima (UTC-5 todo el año).
 * Devuelve null si falta o no es una fecha con hora válida: un dato informativo nunca debe frenar un comprobante.
 */
const parseCreationDate = (value) => {
    const match = typeof value === 'string' ? value.trim().match(CREATION_DATE_PATTERN) : null;
    if (!match) return null;
    const [, year, month, day, hour, minute, second = '00', zone = '-05:00'] = match;
    const local = `${year}-${month}-${day}T${hour}:${minute}:${second}`;
    // Descarta fechas inexistentes (ej. 31 de febrero), que Date correría al mes siguiente
    const check = new Date(`${local}Z`);
    if (isNaN(check.getTime()) || check.toISOString().slice(0, 19) !== local) return null;
    const offset = zone.toUpperCase() === 'Z' ? 'Z' : `${zone.slice(0, 3)}:${zone.slice(-2)}`;
    const date = new Date(`${local}${offset}`);
    return isNaN(date.getTime()) ? null : date;
};

/** Fecha de creación informada en `json_format` (objeto, string o doble serializado), o null. */
const getCreationDate = (jsonFormat) => parseCreationDate(parseJsonField(jsonFormat, null)?.[CREATION_DATE_FIELD]);

/**
 * Devuelve el payload sin `fecha_de_creacion`, listo para enviar a un servicio externo.
 * Si no trae el campo devuelve exactamente el mismo valor recibido, y nunca modifica el original.
 */
const withoutCreationDate = (payload) => {
    if (typeof payload === 'string' && !payload.includes(CREATION_DATE_FIELD)) return payload;
    const data = typeof payload === 'string' ? parseJsonField(payload, null) : payload;
    if (!data || typeof data !== 'object' || !(CREATION_DATE_FIELD in data)) return payload;
    const { [CREATION_DATE_FIELD]: _omitted, ...rest } = data;
    return typeof payload === 'string' ? JSON.stringify(rest) : rest;
};

module.exports = { parseCreationDate, getCreationDate, withoutCreationDate };
