const express = require('express');
const router = express.Router();
const logController = require('../controllers/logController');
const { authMiddleware, authorizeRoles } = require('../middlewares/authMiddleware');
const upload = require('../middlewares/upload');

const LOG_WRITE_ROLES = ['petugas', 'petugas_mini_airport', 'admin', 'admin_mini_airport', 'superadmin', 'dinas'];
const LOG_READ_ROLES = [...LOG_WRITE_ROLES, 'kepala dinas'];

// Create entry (requires field log_evidence for the photo)
router.post('/entry', authMiddleware, authorizeRoles(...LOG_WRITE_ROLES), upload.single('log_evidence'), logController.createLogEntry);

// Emergency checkin with PKS Pendaratan Darurat
router.post('/emergency-checkin', authMiddleware, authorizeRoles(...LOG_WRITE_ROLES), upload.single('log_evidence'), logController.emergencyCheckin);

// Update exit
router.put('/exit/:id', authMiddleware, authorizeRoles(...LOG_WRITE_ROLES), logController.updateLogExit);

// Get active logs (currently checked in)
router.get('/active', authMiddleware, authorizeRoles(...LOG_READ_ROLES), logController.getActiveLogs);

// Get overstay logs (checked out but overstayed and unbilled)
router.get('/overstay', authMiddleware, authorizeRoles(...LOG_READ_ROLES), logController.getOverstayLogs);

// Get all logs
router.get('/', authMiddleware, authorizeRoles(...LOG_READ_ROLES), logController.getAllLogs);

module.exports = router;
