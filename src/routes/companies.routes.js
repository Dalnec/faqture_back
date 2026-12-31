const { Router } = require('express');
const { soloAdmin } = require('../middlewares/verifyAdmin');
const { verifyToken } = require('../middlewares/verifyToken');
const router = Router();

const { getCompanyId, getCompaniestByFilters, createCompany,
    updateCompany, deleteCompany, rotateLocalToken, getCompaniesList,
    leerExcel, clearCompanyDocs, disableAutoSendCompanies } = require('../controllers/companies.controllers')

/**
 * @swagger
 * /companies/{id}:
 *   get:
 *     summary: Obtiene información de una empresa
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: ID de la empresa
 *     responses:
 *       200:
 *         description: Éxito
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 name:
 *                   type: string
 *                   example: "Empresa X"
 *                 id:
 *                   type: string
 *                   example: "123"
 */
router.get('/companies/:id', verifyToken, getCompanyId)
router.get('/companies', soloAdmin, getCompaniestByFilters)
router.post('/companies', soloAdmin, createCompany)
router.put('/companies/:id', soloAdmin, updateCompany)
router.delete('/companies/:id', soloAdmin, deleteCompany)
router.post('/companies/:id/localtoken', soloAdmin, rotateLocalToken)
router.get('/companies-list', verifyToken, getCompaniesList)
router.post('/companies-excel', soloAdmin, leerExcel)
router.post('/companies/clear/:id', soloAdmin, clearCompanyDocs)
router.post('/companies/disable-auto-send/all', soloAdmin, disableAutoSendCompanies)

module.exports = router;