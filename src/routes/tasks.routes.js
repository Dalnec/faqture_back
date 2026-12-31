const { Router } = require('express');
const { soloAdmin } = require('../middlewares/verifyAdmin');
// const upload = multer();

const router = Router();

const { getTask, getTasks, createTask, updateTask, deleteTask, startStopTask, createBackup,
    destroyTask, getTasksStatus, initTaskManager,
    sendallDocumentsCompanies, triggerWhatsAppReport
} = require('../controllers/tasks.controllers')

const { getZendyChannels } = require('../controllers/zendy.controllers');

router.get('/tasks/status', soloAdmin, getTasksStatus);
router.get('/tasks/:id', soloAdmin, getTask)
router.get('/tasks', soloAdmin, getTasks)
router.post('/tasks', soloAdmin, createTask)
router.put('/tasks/:id', soloAdmin, updateTask)
router.delete('/tasks/:id', soloAdmin, deleteTask)
router.post('/tasks/startstop', soloAdmin, startStopTask)
router.post('/tasks/createbk', soloAdmin, createBackup)
// router.post('/tasks/destroy', destroyTask)
router.post('/tasks/initialize', soloAdmin, initTaskManager);
router.post('/tasks/send-all', soloAdmin, sendallDocumentsCompanies)
router.post('/tasks/whatsapp-report', soloAdmin, triggerWhatsAppReport);

// Rutas Zendy WhatsApp (API Pública Directa)
router.get('/zendy/channels', soloAdmin, getZendyChannels);

module.exports = router;