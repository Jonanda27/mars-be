const express = require('express');
const router = express.Router();
const aircraftController = require('../controllers/aircraftController');
const { authMiddleware, authorizeRoles } = require('../middlewares/authMiddleware');

// Tenant Routes
router.get('/tenant', authMiddleware, authorizeRoles('Tenant'), aircraftController.getTenantAircrafts);
router.post('/tenant', authMiddleware, authorizeRoles('Tenant'), aircraftController.createTenantAircraft);
router.put('/tenant/:id', authMiddleware, authorizeRoles('Tenant'), aircraftController.updateTenantAircraft);
router.delete('/tenant/:id', authMiddleware, authorizeRoles('Tenant'), aircraftController.deleteTenantAircraft);

// General/Admin Routes
router.get('/', authMiddleware, authorizeRoles('admin', 'admin_mini_airport', 'superadmin', 'dinas', 'kepala dinas', 'petugas', 'petugas_mini_airport'), aircraftController.getAircrafts);
router.get('/types/master', authMiddleware, aircraftController.getAircraftTypes);
router.get('/:id', authMiddleware, aircraftController.getAircraft);
router.post('/', authMiddleware, authorizeRoles('admin', 'superadmin'), aircraftController.createAircraft);

module.exports = router;
