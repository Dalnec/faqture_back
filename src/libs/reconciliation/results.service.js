const { toUnits, toFixed2 } = require('./amounts');
const { isDate, listDays } = require('./dates');
const { HttpError } = require('./errors');
const { RULE_NAMES, SEVERITIES } = require('./rules');
const { seriesKey } = require('./rules/helpers');
const { labelSources, salesLabel } = require('./salesSystems');
const { sunatVerdict } = require('./sunatVerdict');

const PAGE_SIZE = 50;
const COMPANIES_PAGE_SIZE = 20;
const STATUS_FIELD = { SALES: 'salesStatus', FAQTURE: 'faqtureStatus', PRO: 'proStatus' };
const COMPARED_AMOUNTS = ['total', 'taxable', 'igv', 'exempt', 'unaffected', 'icbper'];

const pageNumber = (value) => Math.min(Math.max(parseInt(value, 10) || 1, 1), 100000);
const allowed = (value, list) => (list.includes(value) ? value : undefined);

/** Lo que muestra la pantalla: empresas, corridas, hallazgos, detalle de un comprobante y reporte. */
const createResultsService = ({ runs, sources }) => {
    const requireRun = async (id) => {
        const run = await runs.find(id);
        if (!run) throw new HttpError(404, 'Conciliación no encontrada');
        return run;
    };
    const runView = ({ plan, ...run }) => ({
        ...run, sources: plan.sources, salesSources: plan.salesSources, sunat: plan.sunat, salesLabel: salesLabel(plan.salesSources),
    });

    /** Agrega a cada hallazgo quién tiene razón según SUNAT. */
    const findingViews = (findings, run) => {
        const unlinked = new Set((run.summary?.unlinkedSeries ?? []).map((item) => seriesKey(item.documentType, item.series)));
        const general = salesLabel(run.plan.salesSources);
        return findings.map((finding) => ({
            ...finding,
            sunatVerdict: sunatVerdict(
                finding.sunatStatus,
                run.plan.sources.map((source) => ({
                    source,
                    label: source === 'SALES' ? finding.salesOrigin ?? general : source,
                    status: finding[STATUS_FIELD[source]],
                })),
                unlinked.has(seriesKey(finding.documentType, finding.series)),
            ),
        }));
    };

    const companies = async (query) => {
        const page = pageNumber(query.page);
        const { total, items } = await runs.pageCompanies(String(query.q ?? '').trim().slice(0, 100), page, COMPANIES_PAGE_SIZE);
        const all = await sources.list(items.map(({ id }) => id));
        return {
            page,
            pageSize: COMPANIES_PAGE_SIZE,
            total,
            items: items.map(({ runId, runStatus, runDateFrom, runDateTo, runFindings, runCritical, runError, runCreatedAt, ...item }) => {
                const own = labelSources(all.filter((source) => source.id_company === item.id));
                const hasSales = own.some((source) => source.is_active);
                return {
                    ...item,
                    sources: own.map(({ id, system, label, is_active, last_test_ok }) => ({ id, system, label, isActive: is_active, lastTestOk: last_test_ok })),
                    canReconcile: hasSales || item.hasPro,
                    lastRun: runId && {
                        id: runId, status: runStatus, dateFrom: runDateFrom, dateTo: runDateTo, findingsCount: runFindings,
                        criticalCount: runCritical, errorReason: runError, createdAt: runCreatedAt,
                    },
                };
            }),
        };
    };

    /** Una empresa con sus últimas conciliaciones. */
    const company = async (companyId) => {
        const found = await sources.findCompany(companyId);
        if (!found) throw new HttpError(404, 'Empresa no encontrada');
        const { id, name, taxId, url } = found;
        return { id, name, taxId, hasPro: !!url && url !== 'null', runs: (await runs.listByCompany(companyId)).map(runView) };
    };
    const getRun = async (id) => runView(await requireRun(id));

    const findings = async (id, query) => {
        const run = await requireRun(id);
        const page = pageNumber(query.page);
        const { total, items } = await runs.pageFindings(id, {
            rule: allowed(query.rule, RULE_NAMES),
            severity: allowed(query.severity, SEVERITIES),
            date: isDate(query.date) ? query.date : undefined,
            q: String(query.q ?? '').trim().slice(0, 40),
        }, page, PAGE_SIZE);
        return { page, pageSize: PAGE_SIZE, total, items: findingViews(items, run) };
    };

    /** Un comprobante lado a lado en todas las fuentes, con los campos en que no coinciden. */
    const document = async (id, key) => {
        if (!/^\d{11}-\d{2}-[A-Z0-9]{1,10}-\d{1,8}$/.test(key)) throw new HttpError(400, 'Clave de comprobante inválida');
        const run = await requireRun(id);
        const [documents, found] = await Promise.all([runs.documents(id, key), runs.findings(id, key)]);
        if (!documents.length && !found.length) throw new HttpError(404, 'El comprobante no está en esta conciliación');

        const compared = run.plan.sources.map((source) => documents.find((item) => item.source === source)).filter(Boolean);
        const differs = (read, equal = (a, b) => a === b) => {
            const values = compared.map(read).filter((value) => value !== null && value !== undefined);
            return values.some((value) => !equal(value, values[0]));
        };
        const differences = [
            ['issueDate', (item) => item.issueDate],
            ['type', (item) => item.data.declaredType],
            ['currencyCode', (item) => item.currencyCode],
            ['canonicalStatus', (item) => item.canonicalStatus],
        ].filter(([, read]) => differs(read)).map(([field]) => field);
        for (const field of COMPARED_AMOUNTS) {
            if (differs((item) => item.data.amounts[field], (a, b) => toUnits(a) === toUnits(b))) differences.push(field);
        }
        return { key, sources: run.plan.sources, salesLabel: salesLabel(run.plan.salesSources), documents, differences, findings: findingViews(found, run) };
    };

    /** Todo lo que necesitan el Excel y la versión para imprimir, calculado una sola vez. */
    const report = async (id) => {
        const run = await requireRun(id);
        if (run.status !== 'COMPLETED') throw new HttpError(409, 'Solo se exporta una conciliación terminada');
        const [owner, documents, found] = await Promise.all([sources.findCompany(run.companyId), runs.documents(id), runs.findings(id)]);

        const signed = (item) => {
            if (item.canonicalStatus !== 'ACEPTADO' || item.total === null) return 0n;
            return item.data.type === '07' ? -toUnits(item.total) : toUnits(item.total);
        };
        const currencies = [...new Set(['PEN', ...documents.filter((item) => signed(item)).map((item) => item.currencyCode ?? '—')])];
        const totals = new Map(); // fecha|moneda|fuente → vigente
        for (const item of documents) {
            const cell = `${item.issueDate}|${item.currencyCode ?? '—'}|${item.source}`;
            totals.set(cell, (totals.get(cell) ?? 0n) + signed(item));
        }
        const days = listDays(run.dateFrom, run.dateTo).flatMap((date) => currencies.map((currency) => {
            const values = run.plan.sources.map((source) => totals.get(`${date}|${currency}|${source}`) ?? 0n);
            return {
                date,
                currency,
                totals: Object.fromEntries(run.plan.sources.map((source, i) => [source, toFixed2(values[i])])),
                difference: toFixed2(values[0] - values[values.length - 1]),
            };
        }));

        const byKey = new Map();
        for (const item of documents) {
            const row = byKey.get(item.documentKey)
                ?? { key: item.documentKey, type: item.data.type, series: item.data.series, number: item.data.number, sides: {} };
            row.sides[item.source] ??= { issueDate: item.issueDate, total: item.total, status: item.canonicalStatus };
            byKey.set(item.documentKey, row);
        }
        const withFinding = new Set(found.map(({ documentKey }) => documentKey));
        const rows = [...byKey.values()]
            .map((row) => ({ ...row, matches: !withFinding.has(row.key) }))
            .sort((a, b) => a.type.localeCompare(b.type) || a.series.localeCompare(b.series) || a.number - b.number);
        return {
            run: runView(run),
            company: { name: owner.name, taxId: owner.taxId },
            generatedAt: new Date().toISOString(),
            findings: findingViews(found, run),
            days,
            documents: rows,
        };
    };

    return { companies, company, getRun, findings, document, report };
};

module.exports = { createResultsService };
