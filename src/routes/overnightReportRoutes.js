const express = require('express');
const router = express.Router();
const overnightReportController = require('../controllers/overnightReportController');
const { authMiddleware, authorizeRoles } = require('../middlewares/authMiddleware');
const { ROLE_GROUPS } = require('../utils/roleMatrix');
const upload = require('../middlewares/upload');

// Get candidate roster for today's overnight checklist (Petugas & Pengawas Rekap)
router.get(
  '/draft-today',
  authMiddleware,
  authorizeRoles('petugas', 'pengawas_rekap', 'admin', 'superadmin'),
  overnightReportController.getTodayDraftRoster
);

// Submit daily overnight report with mandatory photos (Petugas & Pengawas Rekap)
router.post(
  '/',
  authMiddleware,
  authorizeRoles('petugas', 'pengawas_rekap', 'admin', 'superadmin'),
  upload.any(),
  overnightReportController.submitDailyOvernightReport
);

// Get list of overnight reports
router.get(
  '/',
  authMiddleware,
  authorizeRoles(...ROLE_GROUPS.FIELD_REKAP_READ),
  overnightReportController.getAllOvernightReports
);

// Get single overnight report detail
router.get(
  '/:id',
  authMiddleware,
  authorizeRoles(...ROLE_GROUPS.FIELD_REKAP_READ),
  overnightReportController.getOvernightReportById
);

module.exports = router;
