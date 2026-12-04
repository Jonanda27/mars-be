const express = require('express');
const router = express.Router();
const flightScheduleController = require('../controllers/flightScheduleController');
const { authMiddleware: protect, authorizeRoles: authorize } = require('../middlewares/authMiddleware');
const { ROLE_GROUPS } = require('../utils/roleMatrix');
const upload = require('../middlewares/upload');

// Tenant routes
router.post('/', protect, authorize('tenant'), upload.single('flight_plan_doc'), flightScheduleController.createSchedule);
router.get('/tenant', protect, authorize('tenant'), flightScheduleController.getTenantSchedules);

// Officer & Admin routes
router.get('/', protect, authorize(...ROLE_GROUPS.FIELD_REKAP_READ, 'sekretaris'), flightScheduleController.getAllSchedules);
router.get('/expected-today', protect, authorize(...ROLE_GROUPS.FIELD_REKAP_READ), flightScheduleController.getTodayExpectedArrivals);
router.put('/:id/verify', protect, authorize('petugas', 'pengawas_rekap', 'admin', 'superadmin', 'dinas'), upload.single('permit_pdf'), flightScheduleController.verifySchedule);
router.post('/:id/resend-ticket', protect, authorize('petugas', 'pengawas_rekap', 'admin', 'superadmin', 'dinas'), flightScheduleController.resendTicket);
router.post('/:id/check-in', protect, authorize('petugas', 'pengawas_rekap', 'admin', 'superadmin', 'dinas'), flightScheduleController.checkInFromSchedule);

// Public route for direct ticket view/download without auth (for WhatsApp links & QR Code scanning)
router.get('/public/ticket/:id', flightScheduleController.getPublicTicket);

module.exports = router;
