const { Router } = require('express');
const { validateTenant } = require('../middlewares/validateTenant');
const { soloAdmin } = require('../middlewares/verifyAdmin');
const { verifyLocalToken } = require('../middlewares/verifyLocalToken');
const {
    listCompanies, getCompany, listSources, createSource, updateSource, deleteSource, testSource, registerSource,
    createRun, getRun, listFindings, getDocument, getReport,
} = require('../controllers/reconciliation.controllers');

const router = Router();
router.param('tenant', validateTenant);
const COMPANY = '/reconciliation/companies/:companyId(\\d{1,9})';
const RUN = '/reconciliation/runs/:id(\\d{1,9})';

router.get('/reconciliation/companies', soloAdmin, listCompanies);
router.get(COMPANY, soloAdmin, getCompany);

// Sistemas de venta de la empresa
router.get(`${COMPANY}/sources`, soloAdmin, listSources);
router.post(`${COMPANY}/sources`, soloAdmin, createSource);
router.put(`${COMPANY}/sources/:id(\\d{1,9})`, soloAdmin, updateSource);
router.delete(`${COMPANY}/sources/:id(\\d{1,9})`, soloAdmin, deleteSource);
router.post(`${COMPANY}/sources/:id(\\d{1,9})/test`, soloAdmin, testSource);

// Conciliaciones y su resultado
router.post(`${COMPANY}/runs`, soloAdmin, createRun);
router.get(RUN, soloAdmin, getRun);
router.get(`${RUN}/findings`, soloAdmin, listFindings);
router.get(`${RUN}/documents/:key`, soloAdmin, getDocument);
router.get(`${RUN}/report`, soloAdmin, getReport);

// Lo llama el sistema de venta, con el mismo token con el que emite, para registrarse solo
router.post('/documents/:tenant/reconciliation-source', verifyLocalToken, registerSource);

module.exports = router;
