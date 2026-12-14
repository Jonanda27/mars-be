const express = require('express');
const router = express.Router();
const assetController = require('../controllers/assetController');
const { authMiddleware, authorizeRoles } = require('../middlewares/authMiddleware');

// All asset routes need authentication
router.use(authMiddleware);

router.get('/', assetController.getAssets);
router.get('/:id/capacity', assetController.getAssetCapacity);
router.get('/:id', assetController.getAsset);
router.post('/', authorizeRoles('admin', 'superadmin', 'dinas'), assetController.createAsset);
router.put('/:id', authorizeRoles('admin', 'superadmin', 'dinas'), assetController.updateAsset);
router.delete('/:id', authorizeRoles('admin', 'superadmin', 'dinas'), assetController.deleteAsset);

module.exports = router;
