const express = require('express');
const router = express.Router();
const reportController = require('../controllers/reportController');
const { authMiddleware: protect, authorizeRoles: authorize } = require('../middlewares/authMiddleware');
const { ROLE_GROUPS } = require('../utils/roleMatrix');

router.get(
  '/retribution',
  protect,
  authorize(...ROLE_GROUPS.FINANCIAL_REPORT_READ),
  reportController.getRetributionReport
);

module.exports = router;
