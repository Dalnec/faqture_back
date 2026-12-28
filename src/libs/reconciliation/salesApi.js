const axios = require('axios');
const { limaToday, addDays } = require('./dates');
const { RunError } = require('./errors');
const { normalizeSalesDocument } = require('./normalizeDocument');
const { collectNormalized } = require('./coverage');

/**
 * API de conciliación de un sistema de venta (contrato CONC-SPEC-01, el mismo de FAQTURE 2):
 *   GET {baseUrl}/ventas/?date_from&date_to&page   y   GET {baseUrl}/notas-credito/?…
 * Solo lectura, con `Authorization: Bearer <token>`. Los errores nunca incluyen el token.
 */
const KINDS = { SALE: { path: 'ventas/', label: 'ventas' }, CREDIT_NOTE: { path: 'notas-credito/', label: 'notas de crédito' } };
const TIMEOUT_MS = 30000;
const MAX_PAGES = 1000;
/** Lecturas de un mismo bloque antes de rendirse si las ventas no dejan de cambiar. */
const MAX_BLOCK_READS = 3;

class SalesApiError extends RunError {}
/** Entraron o salieron comprobantes durante la lectura: vale la pena releer. */
class SalesChangedError extends RunError {}

const STATUS_MESSAGES = {
    400: 'El sistema de venta rechazó los parámetros de la consulta',
    401: 'El sistema de venta rechazó el token',
    403: 'El sistema de venta rechazó el token',
    404: 'No se encontró la API de conciliación en esa URL',
    429: 'El sistema de venta limitó las solicitudes; reintente en un momento',
};

const isPage = (data) => !!data && Array.isArray(data.results) && Number.isInteger(data.total)
    && (data.next === null || Number.isInteger(data.next));

const fetchPage = async ({ baseUrl, token }, kind, dateFrom, dateTo, page = 1) => {
    let response;
    try {
        response = await axios.get(`${baseUrl.replace(/\/+$/, '')}/${KINDS[kind].path}`, {
            params: { date_from: dateFrom, date_to: dateTo, page },
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            timeout: TIMEOUT_MS,
            maxRedirects: 0,
            validateStatus: () => true,
        });
    } catch (error) {
        throw new SalesApiError(`No se pudo conectar con el sistema de venta${error.code ? ` (${error.code})` : ''}`);
    }
    if (response.status < 200 || response.status >= 300) {
        throw new SalesApiError(STATUS_MESSAGES[response.status] ?? `El sistema de venta respondió ${response.status}`);
    }
    if (!isPage(response.data)) throw new SalesApiError('El sistema de venta respondió algo que no es la API de conciliación');
    return response.data;
};

/** Todas las páginas, en serie. Exige recibir exactamente lo declarado para no reportar faltantes falsos. */
const fetchAll = async (credentials, kind, dateFrom, dateTo) => {
    const { label } = KINDS[kind];
    const rows = [];
    let declared = null;
    let page = 1;
    for (let fetched = 1; page !== null; fetched++) {
        const { total, results, next } = await fetchPage(credentials, kind, dateFrom, dateTo, page);
        declared ??= total;
        if (total !== declared) throw new SalesChangedError(`Las ${label} cambiaron mientras se leían; vuelva a conciliar`);
        rows.push(...results);
        if (next !== null && (next <= page || fetched >= MAX_PAGES)) {
            throw new SalesApiError(`El sistema de venta devolvió una paginación inválida en ${label}`);
        }
        page = next;
    }
    if (rows.length !== declared) {
        throw new SalesChangedError(`El sistema de venta declaró ${declared} ${label} y entregó ${rows.length}; vuelva a conciliar`);
    }
    return rows;
};

const fetchBlock = async (credentials, kind, [dateFrom, dateTo]) => {
    for (let read = 1; ; read++) {
        try {
            return await fetchAll(credentials, kind, dateFrom, dateTo);
        } catch (error) {
            if (!(error instanceof SalesChangedError) || read >= MAX_BLOCK_READS) throw error;
        }
    }
};

/** Hoy va aparte y primero: es el único día que suele cambiar, y una venta nueva obliga a releer solo ese. */
const readBlocks = (dateFrom, dateTo, today = limaToday()) =>
    (dateFrom < today && dateTo >= today
        ? [[today, dateTo], [dateFrom, addDays(today, -1)]]
        : [[dateFrom, dateTo]]);

/** Ventas y notas de crédito de una empresa en el rango, ya normalizadas. */
const collectSales = async (credentials, taxId, dateFrom, dateTo) => {
    const results = [];
    let excludedDemo = 0;
    for (const kind of Object.keys(KINDS)) {
        for (const block of readBlocks(dateFrom, dateTo)) {
            for (const raw of await fetchBlock(credentials, kind, block)) {
                if (raw.demo === true) excludedDemo += 1;
                else results.push(normalizeSalesDocument(raw, kind));
            }
        }
    }
    const foreign = results.find(({ document }) => document && document.issuerTaxId !== taxId);
    if (foreign) {
        throw new RunError(`El sistema de venta devolvió comprobantes del RUC ${foreign.document.issuerTaxId}, `
            + `no del ${taxId}: revise la URL y el token de la fuente`);
    }
    return collectNormalized(results, { excludedDemo });
};

module.exports = { fetchPage, collectSales, readBlocks, SalesApiError };
