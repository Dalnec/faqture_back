const { sourcesService, runsService, resultsService } = require('../libs/reconciliation');
const { HttpError } = require('../libs/reconciliation/errors');

/**
 * Responde lo que devuelva `work`. Los errores no pasan al manejador global: este envía el cuerpo de la
 * petición a Telegram y Discord, y aquí el cuerpo puede llevar tokens.
 */
const respond = (work, status = 200) => async (req, res) => {
    try {
        res.status(status).json({ success: true, data: (await work(req)) ?? null });
    } catch (error) {
        const known = error instanceof HttpError;
        if (!known) console.error(`[Conciliación] ${req.method} ${req.path}:`, error);
        res.status(known ? error.status : 500).json({
            success: false,
            message: known ? error.message : 'No se pudo completar la operación; revise los registros del servidor',
        });
    }
};

const company = (req) => Number(req.params.companyId);
const id = (req) => Number(req.params.id);

module.exports = {
    listCompanies: respond((req) => resultsService.companies(req.query)),
    getCompany: respond((req) => resultsService.company(company(req))),

    listSources: respond((req) => sourcesService.list(company(req))),
    createSource: respond((req) => sourcesService.create(company(req), req.body), 201),
    updateSource: respond((req) => sourcesService.update(company(req), id(req), req.body)),
    deleteSource: respond((req) => sourcesService.remove(company(req), id(req))),
    testSource: respond((req) => sourcesService.test(company(req), id(req))),
    // La empresa sale del token de emisión (verifyLocalToken), nunca del cuerpo.
    registerSource: respond((req) => sourcesService.register(Number(req.params.company), req.body)),

    createRun: respond(async (req) => {
        const { run } = await runsService.create(company(req), req.body, req.userName ?? null);
        return resultsService.getRun(run.id);
    }, 202),
    getRun: respond((req) => resultsService.getRun(id(req))),
    listFindings: respond((req) => resultsService.findings(id(req), req.query)),
    getDocument: respond((req) => resultsService.document(id(req), req.params.key)),
    getReport: respond((req) => resultsService.report(id(req))),
};
