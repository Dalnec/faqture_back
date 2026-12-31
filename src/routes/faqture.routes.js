const express = require('express');
const router = express.Router();
const {
  reportError,
  getErrors,
  resolveError,
  getClients,
  saveConfigUpdate,
  getPendingUpdates,
  markUpdateApplied,
  getConfig,
  pauseService,
  resumeService,
} = require('../controllers/faqtureController');
const {
  pedirSubida,
  confirmarSubida,
  listarInstalaciones,
  aprobar,
  revocar,
} = require('../controllers/backupsController');
const { soloAdmin } = require('../middlewares/verifyAdmin');

// Sin sesión solo quedan las rutas que llama faqture-api desde la PC del cliente; el resto es del panel.
// Errores
router.post(['/faqture-errors', '/api/faqture-errors'], reportError);
router.get(['/faqture-errors', '/api/faqture-errors'], soloAdmin, getErrors);
router.put(['/faqture-errors/:id/resolve', '/api/faqture-errors/:id/resolve'], soloAdmin, resolveError);

// Clientes
router.get(['/faqture-clients', '/api/faqture-clients'], soloAdmin, getClients);

// Actualizaciones de credenciales
router.post(['/config-updates', '/api/config-updates'], soloAdmin, saveConfigUpdate);
router.get(['/config-updates/pending', '/api/config-updates/pending'], getPendingUpdates);
router.put(['/config-updates/:id/apply', '/api/config-updates/:id/apply'], markUpdateApplied);

// Configuracion de faqture-api
router.get(['/faqture-config', '/api/faqture-config'], getConfig);
router.put(['/faqture-config/pause', '/api/faqture-config/pause'], soloAdmin, pauseService);
router.put(['/faqture-config/resume', '/api/faqture-config/resume'], soloAdmin, resumeService);

// Backups de clientes en Google Drive: las dos primeras las llama faqture-api con su clave
router.post(['/faqture-backups/subida', '/api/faqture-backups/subida'], pedirSubida);
router.post(['/faqture-backups/confirmar', '/api/faqture-backups/confirmar'], confirmarSubida);
router.get(['/faqture-backups', '/api/faqture-backups'], soloAdmin, listarInstalaciones);
router.put(['/faqture-backups/:id(\\d+)/aprobar', '/api/faqture-backups/:id(\\d+)/aprobar'], soloAdmin, aprobar);
router.put(['/faqture-backups/:id(\\d+)/revocar', '/api/faqture-backups/:id(\\d+)/revocar'], soloAdmin, revocar);

module.exports = router;
