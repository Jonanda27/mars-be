const express = require('express');
const router = express.Router();
const warningController = require('../controllers/warningController');
const { authMiddleware, authorizeRoles } = require('../middlewares/authMiddleware');
const { ROLE_GROUPS } = require('../utils/roleMatrix');

// Get all warnings (read-only for Dishub, Treasury, Bapenda & Guest Auditors)
router.get('/', authMiddleware, authorizeRoles(...ROLE_GROUPS.FINANCIAL_REPORT_READ), warningController.getAllWarnings);

// Get warnings for the logged in tenant
router.get('/tenant', authMiddleware, authorizeRoles('tenant'), warningController.getTenantWarnings);

// Send warning letter email manually by Kasi Hanggar / Dinas / Bendahara
router.post('/:id/send-email', authMiddleware, authorizeRoles(...ROLE_GROUPS.BILLING_MANAGERS, ...ROLE_GROUPS.DISHUB_ALL_ACCESS, ...ROLE_GROUPS.TREASURY_ROLES), warningController.sendWarningEmail);

// Trigger manual arrears check & notification generation (H-7, H+7, STRD)
router.post('/trigger-check', authMiddleware, authorizeRoles(...ROLE_GROUPS.BILLING_MANAGERS, ...ROLE_GROUPS.DISHUB_ALL_ACCESS, ...ROLE_GROUPS.TREASURY_ROLES), warningController.triggerWarningCheck);

module.exports = router;
