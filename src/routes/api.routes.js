const { Router } = require('express');
const { validateTenant } = require('../middlewares/validateTenant');
const { verifyToken } = require("../middlewares/verifyToken");
const { verifyLocalToken } = require('../middlewares/verifyLocalToken');

const { soloAdmin } = require('../middlewares/verifyAdmin');
const router = Router();
router.param('tenant', validateTenant);

const { sendDocumentAll, sendDocument, anulateDocument, anulateDocumentAll, verifyExternalIds, verifyMySqlConnection, consultAnulateDocument, consultAnulateDocumentAll, getCustomerData, validateSalesRange, validateSunatSingle, validateProSingle, forceSendProToSunat, validateUnifiedSingle, getCompanyErrorDocuments, repairBadGateways, createCreditNotesForExpired } = require('../controllers/api.controllers');

router.post('/api-documents', soloAdmin, sendDocument)
router.post('/api-documents-all', soloAdmin, sendDocumentAll)
router.post('/api-documents/voided', soloAdmin, anulateDocument)
router.post('/api-documents-all/voided', soloAdmin, anulateDocumentAll)
router.post('/api-documents/voided/consult', soloAdmin, consultAnulateDocument)
router.post('/api-documents-all/voided/consult', soloAdmin, consultAnulateDocumentAll)
router.post('/api-documents/validate-sunat-single', soloAdmin, validateSunatSingle)
router.post('/api-documents/validate-pro-single', soloAdmin, validateProSingle)
router.post('/api-documents/force-send-sunat-pro', soloAdmin, forceSendProToSunat)
router.post('/api-documents/validate-unified', soloAdmin, validateUnifiedSingle)
router.post('/api-documents/company-errors', soloAdmin, getCompanyErrorDocuments)
router.post('/api-documents/create-credit-notes-expired', soloAdmin, createCreditNotesForExpired)
router.post('/api-documents/verify', soloAdmin, verifyExternalIds)
router.post('/api-documents/repair-bad-gateways', soloAdmin, repairBadGateways)
router.get('/api-documents/verify-conn', soloAdmin, verifyMySqlConnection)
router.get('/api/ruc/:ruc', getCustomerData)
router.post('/sales/:tenant/validate-range', verifyLocalToken, validateSalesRange)

module.exports = router;