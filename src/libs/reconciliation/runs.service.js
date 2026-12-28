const { parseAmount, toUnits } = require('./amounts');
const { mergeCollected, withoutInFlight } = require('./coverage');
const { limaToday, isDate, countDays } = require('./dates');
const { HttpError, RunError } = require('./errors');
const { groupDocuments, evaluateRun, preferMatching } = require('./evaluateRun');
const { affectedOf } = require('./rules/creditNote.rule');
const { findGaps, gapNumbers, MAX_GAP_FINDINGS } = require('./rules/existence.rule');
const { SOURCES } = require('./rules/helpers');
const { labelSources, salesLabel } = require('./salesSystems');
const { buildDocumentKey, deduceDocumentType } = require('./documentKey');

const UNIQUE_VIOLATION = '23505';
const MAX_RUN_DAYS = 31;
const DEFAULT_TOLERANCE = '0.01';

const keysOf = (documents) => new Set(documents.map(({ key }) => key));
const hasUrl = (url) => !!url && url !== 'null';

/** Comprobantes que otras fuentes citan y que esta no trajo: puede tenerlos con una fecha de fuera del rango. */
const missingIn = (read, others) => {
    const known = keysOf(read);
    const wanted = new Map();
    const want = (item) => { if (!known.has(item.key)) wanted.set(item.key, item); };
    for (const { key, series, number } of others) want({ key, series, number });

    const groups = groupDocuments([...others, ...read]);
    for (const gap of findGaps(groups.values())) if (gap.size <= MAX_GAP_FINDINGS) gapNumbers(gap).forEach(want);
    for (const group of groups.values()) {
        const affected = affectedOf(group);
        const type = affected && (affected.documentType ?? deduceDocumentType(affected.series));
        if (!type) continue;
        const taxId = group.key.split('-')[0];
        want({ key: buildDocumentKey(taxId, type, affected.series, affected.number), series: affected.series, number: affected.number });
    }
    return [...wanted.values()];
};

/**
 * Corrida de conciliación: una por empresa a la vez y en segundo plano. Solo lee las fuentes; escribe
 * únicamente su resultado. Si una fuente falla, falla la corrida: no se reportan faltantes falsos.
 */
const createRunsService = ({ runs, sources, cipher, collectSales, faqture, pro, arbitrate, today = limaToday }) => {
    const parseRequest = (body) => {
        const { dateFrom, dateTo } = body ?? {};
        if (!isDate(dateFrom) || !isDate(dateTo)) throw new HttpError(400, 'Las fechas deben tener el formato AAAA-MM-DD');
        if (dateFrom > dateTo) throw new HttpError(400, 'La fecha inicial es posterior a la final');
        if (dateTo > today()) throw new HttpError(400, 'El rango no puede incluir fechas futuras');
        if (countDays(dateFrom, dateTo) > MAX_RUN_DAYS) throw new HttpError(400, `El rango no puede superar ${MAX_RUN_DAYS} días`);
        const tolerance = parseAmount(body.tolerance ?? DEFAULT_TOLERANCE);
        if (tolerance === null || toUnits(tolerance) < 0n || toUnits(tolerance) > toUnits('100') || (tolerance.split('.')[1]?.length ?? 0) > 3) {
            throw new HttpError(400, 'La tolerancia debe estar entre 0 y 100, con hasta 3 decimales');
        }
        return { dateFrom, dateTo, tolerance };
    };

    const collectAllSales = async (company, plan, run) => {
        const parts = [];
        for (const planned of plan.salesSources) {
            const source = await sources.find(company.id, planned.id);
            if (!source?.is_active) throw new RunError(`${planned.label} se quitó o se desactivó durante la conciliación`);
            const token = cipher.decrypt(source.token_encrypted);
            if (token === null) throw new RunError(`No se pudo leer el token de ${planned.label}: vuelva a escribirlo en Fuentes`);
            try {
                const part = await collectSales({ baseUrl: source.base_url, token }, company.taxId, run.dateFrom, run.dateTo);
                parts.push({ ...part, documents: part.documents.map((document) => ({ ...document, salesOrigin: planned.label })) });
            } catch (error) {
                if (!(error instanceof RunError) || plan.salesSources.length === 1) throw error;
                throw new RunError(`${planned.label}: ${error.message}. Si ya no se usa, desactívelo en Fuentes`);
            }
        }
        return mergeCollected(parts);
    };

    /**
     * Lee en el orden en que viaja un comprobante (venta, FAQTURE, PRO): lo que entra durante la lectura ya
     * tuvo tiempo de llegar a la siguiente, y lo registrado después de empezar se aparta por su id.
     */
    const collect = async (company, plan, run) => {
        const reads = (source) => plan.sources.includes(source);
        const lastFaqture = reads('FAQTURE') ? await faqture.lastId(company.tenant) : 0;
        const lastPro = reads('PRO') ? await pro.lastId(company.url) : 0;

        const sales = reads('SALES') ? await collectAllSales(company, plan, run) : null;
        let issued = reads('FAQTURE') ? await faqture.collect(company, run.dateFrom, run.dateTo) : null;
        if (issued && sales) issued = withoutInFlight(issued, lastFaqture, keysOf(sales.documents));

        const outOfRange = {};
        const upstream = [...(sales?.documents ?? []), ...(issued?.documents ?? [])];
        let emitted = null;
        if (reads('PRO')) {
            const settle = (read) => (sales || issued ? withoutInFlight(read, lastPro, keysOf(upstream)) : read);
            const read = await pro.collect(company, run.dateFrom, run.dateTo, (found) => missingIn(settle(found).documents, upstream));
            emitted = settle(read);
            outOfRange.PRO = read.outOfRange;
        }
        if (issued) {
            const others = [...(sales?.documents ?? []), ...(emitted?.documents ?? [])];
            outOfRange.FAQTURE = await faqture.findIssued(company, missingIn(issued.documents, others));
        }
        const read = { SALES: sales, FAQTURE: issued, PRO: emitted };
        return {
            documents: SOURCES.flatMap((source) => read[source]?.documents ?? []),
            coverage: Object.fromEntries(plan.sources.map((source) => [source, read[source].coverage])),
            outOfRange,
        };
    };

    /** Procesa la corrida. Nunca lanza: un error la deja en FAILED. */
    const execute = async (id) => {
        try {
            const run = await runs.find(id);
            const company = await sources.findCompany(run.companyId);
            const { plan } = run;
            await runs.setStatus(id, 'COLLECTING');
            const collected = await collect(company, plan, run);
            await runs.setStatus(id, 'EVALUATING', collected.coverage);

            const documents = preferMatching(collected.documents);
            const { findings, summary } = evaluateRun(documents, {
                sources: plan.sources,
                tolerance: run.tolerance,
                dateFrom: run.dateFrom,
                dateTo: run.dateTo,
                today: today(),
                salesLabel: salesLabel(plan.salesSources),
                salesOrigins: plan.salesSources.map(({ label }) => label),
                outOfRange: collected.outOfRange,
            });
            const result = plan.sunat ? await arbitrate(company.taxId, findings) : { findings };
            await runs.complete(id, documents, result.findings, { ...summary, ...(result.summary && { sunat: result.summary }) });
            await runs.purgeSuperseded(company.id);
        } catch (error) {
            const known = error instanceof RunError;
            if (!known) console.error(`[Conciliación] La corrida ${id} falló:`, error);
            await runs.fail(id, known ? error.message : 'Error interno al conciliar; revise los registros del servidor')
                .catch((cause) => console.error(`[Conciliación] No se pudo cerrar la corrida ${id}:`, cause.message));
        }
    };

    /** Crea la corrida y la procesa en segundo plano. */
    const create = async (companyId, body, requestedBy) => {
        const { dateFrom, dateTo, tolerance } = parseRequest(body);
        const company = await sources.findCompany(companyId);
        if (!company) throw new HttpError(404, 'Empresa no encontrada');
        const active = labelSources(await sources.list([companyId])).filter((source) => source.is_active);
        // Sin sistema de venta conectado, FAQTURE contra el PRO ya es útil: se concilia lo que haya.
        const available = { SALES: active.length > 0, FAQTURE: true, PRO: hasUrl(company.url) };
        const planned = SOURCES.filter((source) => available[source]);
        if (planned.length < 2) throw new HttpError(400, 'Falta con qué comparar: configure la URL del PRO o un sistema de venta');

        const plan = {
            sources: planned,
            salesSources: active.map(({ id, system, label }) => ({ id, system, label })),
            sunat: body.sunat !== false,
        };
        let run;
        try {
            run = await runs.insert({ companyId, dateFrom, dateTo, tolerance, plan, requestedBy });
        } catch (error) {
            if (error.code === UNIQUE_VIOLATION) throw new HttpError(409, 'La empresa ya tiene una conciliación en curso');
            throw error;
        }
        return { run, done: execute(run.id) };
    };

    return { create, execute };
};

module.exports = { createRunsService, missingIn };
