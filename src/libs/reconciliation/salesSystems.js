const { isIP } = require('net');

/** Sistemas de venta con la API de conciliación (contrato CONC-SPEC-01). */
const SALES_SYSTEMS = { ZENDA: 'Zenda', FLIZZY: 'Flizzy', FARMA: 'Farma' };
const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.test'];

/** Sin barra final: una misma dirección se guarda siempre igual. */
const normalizeBaseUrl = (value) => String(value ?? '').trim().replace(/\/+$/, '');

const parseUrl = (value) => {
    try { return new URL(value); } catch (error) { return null; }
};

const isHttpUrl = (value) => {
    const url = parseUrl(value);
    return !!url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
};

/**
 * `https` con dominio público. La envía el sistema de venta y este servidor la llama: no se aceptan IPs ni
 * nombres de la red interna.
 */
const isPublicHttpsUrl = (value) => {
    if (!isHttpUrl(value)) return false;
    const { protocol, hostname } = parseUrl(value);
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return protocol === 'https:' && !isIP(host) && host.includes('.') && !LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix));
};

const countBySystem = (sources) => {
    const counts = new Map();
    for (const { system } of sources) counts.set(system, (counts.get(system) ?? 0) + 1);
    return counts;
};

/** Nombre de cada fuente, siempre distinto: con dos del mismo sistema lleva su dominio. */
const labelSources = (sources) => {
    const counts = countBySystem(sources);
    const used = new Set();
    return sources.map((source) => {
        const name = SALES_SYSTEMS[source.system] ?? source.system;
        let label = counts.get(source.system) > 1
            ? `${name} (${(parseUrl(source.base_url)?.host ?? source.base_url).slice(0, 90)})` : name;
        if (used.has(label)) label = `${label} #${source.id}`;
        used.add(label);
        return { ...source, label };
    });
};

/** La venta en conjunto: 'Zenda', 'Zenda + Flizzy' o 'Zenda (2)'. */
const salesLabel = (sources = []) => [...countBySystem(sources)]
    .map(([system, count]) => `${SALES_SYSTEMS[system] ?? system}${count > 1 ? ` (${count})` : ''}`)
    .join(' + ') || 'la venta';

module.exports = { SALES_SYSTEMS, normalizeBaseUrl, isHttpUrl, isPublicHttpsUrl, labelSources, salesLabel };
