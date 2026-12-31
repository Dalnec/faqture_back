const { Router } = require('express');
const { verifyToken } = require("../middlewares/verifyToken");
const { soloAdmin } = require('../middlewares/verifyAdmin');
const router = Router();

const { getSettings, updateSetting } = require('../controllers/settings.controllers')

router.get('/settings', verifyToken, getSettings)
router.put('/settings/:id', soloAdmin, updateSetting)
// router.post('/companies/clear/:id', [verifyToken], clearCompanyDocs)

module.exports = router;