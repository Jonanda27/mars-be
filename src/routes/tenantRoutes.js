const express = require('express');
const router = express.Router();
const tenantController = require('../controllers/tenantController');
const upload = require('../middlewares/upload');
const { authMiddleware, authorizeRoles } = require('../middlewares/authMiddleware');
const { ROLE_GROUPS } = require('../utils/roleMatrix');

router.use(authMiddleware);

router.get('/', authorizeRoles(...ROLE_GROUPS.FINANCIAL_REPORT_READ, 'petugas', 'petugas_mini_airport', 'pengawas_rekap'), tenantController.getTenants);
router.get('/:id', tenantController.getTenant);
router.post('/', authorizeRoles('admin', 'admin_mini_airport', 'superadmin', 'dinas'), tenantController.createTenant);
router.put('/:id/profile', tenantController.updateProfile);
router.put('/:id/verify', authorizeRoles('admin', 'admin_mini_airport', ...ROLE_GROUPS.DISHUB_ALL_ACCESS), tenantController.verifyTenant);
router.post('/:id/legalitas', upload.single('file'), tenantController.uploadLegalitas);

module.exports = router;
