const express = require('express');
const router = express.Router();
const tariffController = require('../controllers/tariffController');
const { authMiddleware, authorizeExactRoles } = require('../middlewares/authMiddleware');

router.use(authMiddleware);

router
  .route('/')
  .get(tariffController.getAllTariffs)
  .post(authorizeExactRoles('admin', 'superadmin'), tariffController.createTariff);

router
  .route('/:id')
  .get(tariffController.getTariffById)
  .put(authorizeExactRoles('admin', 'superadmin'), tariffController.updateTariff)
  .delete(authorizeExactRoles('admin', 'superadmin'), tariffController.deleteTariff);

module.exports = router;
