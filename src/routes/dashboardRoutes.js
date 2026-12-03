const express = require('express');
const router = express.Router();
const dashboardController = require('../controllers/dashboardController');
const { authMiddleware, authorizeRoles } = require('../middlewares/authMiddleware');
const { ROLE_GROUPS } = require('../utils/roleMatrix');

router.get('/admin', authMiddleware, authorizeRoles('admin', 'admin_mini_airport', ...ROLE_GROUPS.DISHUB_ALL_ACCESS), dashboardController.getAdminDashboardStats);
router.get('/dinas', authMiddleware, authorizeRoles(...ROLE_GROUPS.FINANCIAL_REPORT_READ), dashboardController.getDinasDashboardStats);

module.exports = router;
