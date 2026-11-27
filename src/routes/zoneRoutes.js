const express = require('express');
const router = express.Router();
const zoneController = require('../controllers/zoneController');
const { authMiddleware, authorizeExactRoles } = require('../middlewares/authMiddleware');

router.use(authMiddleware);

router
  .route('/')
  .get(zoneController.getAllZones)
  .post(authorizeExactRoles('admin', 'superadmin'), zoneController.createZone);

router
  .route('/:id')
  .get(zoneController.getZoneById)
  .put(authorizeExactRoles('admin', 'superadmin'), zoneController.updateZone)
  .delete(authorizeExactRoles('admin', 'superadmin'), zoneController.deleteZone);

module.exports = router;
