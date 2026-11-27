const express = require('express');
const router = express.Router();
const taxController = require('../controllers/taxController');
const { authMiddleware, authorizeExactRoles } = require('../middlewares/authMiddleware');

router.use(authMiddleware);

router
  .route('/')
  .get(taxController.getAllTaxes)
  .post(authorizeExactRoles('admin', 'superadmin', 'dinas'), taxController.createTax);

router
  .route('/:id')
  .get(taxController.getTaxById)
  .put(authorizeExactRoles('admin', 'superadmin', 'dinas'), taxController.updateTax)
  .delete(authorizeExactRoles('admin', 'superadmin', 'dinas'), taxController.deleteTax);

module.exports = router;
