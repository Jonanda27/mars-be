const express = require('express');
const router = express.Router();
const cronController = require('../controllers/cronController');
const { authMiddleware, authorizeExactRoles } = require('../middlewares/authMiddleware');

const verifyCronOrAdmin = (req, res, next) => {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret && req.headers['x-cron-secret'] === cronSecret) {
    return next();
  }
  return authMiddleware(req, res, (err) => {
    if (err) return next(err);
    return authorizeExactRoles('superadmin', 'admin', 'dinas')(req, res, next);
  });
};

router.post('/trigger-billing', verifyCronOrAdmin, cronController.triggerBilling);

module.exports = router;
