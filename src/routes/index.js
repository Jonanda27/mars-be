const express = require('express');
const router = express.Router();
const authRoutes = require('./authRoutes');
const tenantRoutes = require('./tenantRoutes');
const assetRoutes = require('./assetRoutes');
const aircraftRoutes = require('./aircraftRoutes');
const rentalRoutes = require('./rentalRoutes');
const contractRoutes = require('./contractRoutes');
const invoiceRoutes = require('./invoiceRoutes');
const warningRoutes = require('./warningRoutes');
const tariffRoutes = require('./tariffRoutes');
const taxRoutes = require('./taxRoutes');
const airportRoutes = require('./airportRoutes');
const zoneRoutes = require('./zoneRoutes');
const parkingRoutes = require('./parkingRoutes');
const logRoutes = require('./logRoutes');
const notificationRoutes = require('./notificationRoutes');
const overnightReportRoutes = require('./overnightReportRoutes');
const flightScheduleRoutes = require('./flightScheduleRoutes');
const reportRoutes = require('./reportRoutes');
const dashboardRoutes = require('./dashboardRoutes');
const userRoutes = require('./userRoutes');
const miniAirportLogRoutes = require('./miniAirportLogRoutes');
const chatRoutes = require('./chatRoutes');
const newsRoutes = require('./newsRoutes');
const adsbController = require('../controllers/adsbController');
const metarController = require('../controllers/metarController');

// Auth Routes
router.use('/auth', authRoutes);
router.use('/users', userRoutes);

// Entity Routes
router.use('/tenants', tenantRoutes);
router.use('/assets', assetRoutes);
router.use('/aircrafts', aircraftRoutes);
router.use('/rentals', rentalRoutes);
router.use('/contracts', contractRoutes);
router.use('/invoices', invoiceRoutes);
router.use('/warnings', warningRoutes);
router.use('/tariffs', tariffRoutes);
router.use('/taxes', taxRoutes);
router.use('/master-taxes', taxRoutes);
router.use('/airports', airportRoutes);
router.use('/zones', zoneRoutes);
router.use('/parking', parkingRoutes);
router.use('/logs', logRoutes);
router.use('/mini-airport-logs', miniAirportLogRoutes);
router.use('/notifications', notificationRoutes);
router.use('/overnight-reports', overnightReportRoutes);
router.use('/schedules', flightScheduleRoutes);
router.use('/reports', reportRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/chat', chatRoutes);
router.use('/news', newsRoutes);
router.get('/adsb/live', adsbController.getLiveAdsb);
router.get('/weather/metar', metarController.getLiveMetar);
router.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    uptime: Math.floor(process.uptime()),
    timestamp: new Date().toISOString()
  });
});

module.exports = router;


