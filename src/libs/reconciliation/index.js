const { SECRET } = require('../../config');
const pool = require('../../db');
const { create_mysql_connection } = require('../connection');
const { createFaqtureDocuments } = require('./faqtureDocuments');
const { createProDocuments } = require('./proDocuments');
const { createResultsService } = require('./results.service');
const { createRunsRepository } = require('./runs.repository');
const { createRunsService } = require('./runs.service');
const { collectSales, fetchPage } = require('./salesApi');
const { createSourcesRepository } = require('./sources.repository');
const { createSourcesService } = require('./sources.service');
const { arbitrate } = require('./sunatArbiter');
const { createTokenCipher } = require('./tokenCipher');

/** Arma el módulo con las conexiones reales. Las piezas las reciben por parámetro para poder probarlas. */
const cipher = createTokenCipher(SECRET);
const sources = createSourcesRepository(pool);
const runs = createRunsRepository(pool);

module.exports = {
    sourcesService: createSourcesService({ repository: sources, cipher, fetchPage }),
    runsService: createRunsService({
        runs, sources, cipher, collectSales, arbitrate,
        faqture: createFaqtureDocuments(pool),
        pro: createProDocuments(create_mysql_connection),
    }),
    resultsService: createResultsService({ runs, sources }),
    /** Libera el cupo de las empresas cuya conciliación cortó un reinicio. */
    failInterruptedRuns: () => runs.failActive('Interrumpida por un reinicio del servidor'),
};
