const express = require('express');
const router = express.Router();
const airportController = require('../controllers/airportController');
const { authMiddleware, authorizeExactRoles } = require('../middlewares/authMiddleware');

router.use(authMiddleware);

router.get('/mini', airportController.getAllMiniAirports);

router
  .route('/')
  .get(airportController.getAllAirports)
  .post(authorizeExactRoles('admin', 'superadmin'), airportController.createAirport);

router
  .route('/:id')
  .get(airportController.getAirportById)
  .put(authorizeExactRoles('admin', 'superadmin'), airportController.updateAirport)
  .delete(authorizeExactRoles('admin', 'superadmin'), airportController.deleteAirport);

module.exports = router;
