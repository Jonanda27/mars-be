const express = require('express');
const router = express.Router();
const rentalController = require('../controllers/rentalController');
const { authMiddleware, authorizeRoles } = require('../middlewares/authMiddleware');
const { ROLE_GROUPS } = require('../utils/roleMatrix');
const upload = require('../middlewares/upload');

router.post('/', authMiddleware, authorizeRoles('tenant'), upload.single('official_letter'), rentalController.createRentalApplication);
router.get('/tenant', authMiddleware, authorizeRoles('tenant'), rentalController.getTenantApplications);

router.get('/admin', authMiddleware, authorizeRoles('admin', 'admin_mini_airport', ...ROLE_GROUPS.DISHUB_ALL_ACCESS), rentalController.getAllApplications);
router.get('/approved', authMiddleware, rentalController.getApprovedApplications);

// Stand Apron Availability for Mini Airport (placed before /:id)
router.get('/mini-airport/stand-availability', authMiddleware, rentalController.getMiniAirportStandAvailability);

// Lease Extension Routes (placed before /:id)
router.get('/extensions/pending', authMiddleware, authorizeRoles('admin', 'admin_mini_airport', 'superadmin', 'kepala dinas', 'dinas', 'petugas', 'petugas_lapangan'), rentalController.getPendingExtensions);
router.get('/assets-availability', authMiddleware, rentalController.getAssetAvailabilityForExtension);
router.post('/:id/request-extension', authMiddleware, authorizeRoles('tenant', 'admin'), rentalController.requestExtension);
router.post('/:id/review-extension', authMiddleware, authorizeRoles('admin', 'admin_mini_airport', 'superadmin', 'dinas', 'kepala dinas', 'petugas', 'petugas_lapangan'), rentalController.reviewExtension);

router.get('/:id', authMiddleware, rentalController.getApplicationById);
router.put('/:id/status', authMiddleware, authorizeRoles(...ROLE_GROUPS.SLOT_APPROVERS, 'sekretaris', 'kasi_hanggar'), rentalController.updateApplicationStatus);
router.patch('/:id/verify-letter', authMiddleware, authorizeRoles(...ROLE_GROUPS.SURAT_APPROVERS, 'admin', 'admin_mini_airport', 'dinas'), rentalController.verifyLetter);
router.patch('/:id/complete-details', authMiddleware, authorizeRoles('tenant'), rentalController.completeDetails);
router.patch('/:id/approve-kadis', authMiddleware, authorizeRoles(...ROLE_GROUPS.SURAT_APPROVERS, 'dinas', 'admin', 'admin_mini_airport'), rentalController.approveByKadis);
router.post('/:id/upload-signature', authMiddleware, authorizeRoles('tenant', 'admin', 'admin_mini_airport', 'superadmin', 'dinas'), upload.single('signature_file'), rentalController.uploadSignature);
router.post('/:id/upload-payung-signature', authMiddleware, authorizeRoles('tenant'), upload.single('signature_file'), rentalController.uploadPayungSignature);
router.post('/:id/upload-letter', authMiddleware, authorizeRoles('tenant'), upload.single('official_letter'), rentalController.uploadOfficialLetter);

module.exports = router;
