const express = require('express');
const router = express.Router();
const tenantController = require('../controllers/tenantController');
const upload = require('../middlewares/upload');
const { authMiddleware, authorizeRoles } = require('../middlewares/authMiddleware');

router.use(authMiddleware);

router.get('/', authorizeRoles('admin', 'admin_mini_airport', 'superadmin', 'dinas', 'kepala dinas', 'bendahara_penerima', 'bapenda', 'petugas', 'petugas_mini_airport'), tenantController.getTenants);
router.get('/:id', tenantController.getTenant);
router.post('/', authorizeRoles('admin', 'admin_mini_airport', 'superadmin', 'dinas'), tenantController.createTenant);
router.put('/:id/profile', tenantController.updateProfile);
router.put('/:id/verify', authorizeRoles('admin', 'admin_mini_airport', 'superadmin', 'dinas', 'kepala dinas'), tenantController.verifyTenant);
router.post('/:id/legalitas', upload.single('file'), tenantController.uploadLegalitas);

module.exports = router;
