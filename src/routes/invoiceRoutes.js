const express = require('express');
const router = express.Router();
const invoiceController = require('../controllers/invoiceController');
const { authMiddleware: protect, authorizeRoles: authorize } = require('../middlewares/authMiddleware');
const { ROLE_GROUPS } = require('../utils/roleMatrix');
const upload = require('../middlewares/upload');

router.get('/', protect, authorize(...ROLE_GROUPS.FINANCIAL_REPORT_READ), invoiceController.getAllInvoices);
router.get('/tenant', protect, authorize('tenant'), invoiceController.getTenantInvoices);
router.get('/unbilled-hanggar', protect, authorize(...ROLE_GROUPS.FIELD_REKAP_READ), invoiceController.getUnbilledHanggarLogs);
router.post('/generate-hanggar-checkout', protect, authorize(...ROLE_GROUPS.BILLING_MANAGERS, ...ROLE_GROUPS.DISHUB_ALL_ACCESS), invoiceController.generateHanggarCheckoutInvoice);
router.post('/generate-hanggar-periodic', protect, authorize(...ROLE_GROUPS.BILLING_MANAGERS, ...ROLE_GROUPS.DISHUB_ALL_ACCESS), invoiceController.generateHanggarPeriodicInvoice);

// Mini Airport SKRD Routes
router.post('/generate-mini-airport-skrd/:logId', protect, authorize(...ROLE_GROUPS.BILLING_MANAGERS, ...ROLE_GROUPS.DISHUB_ALL_ACCESS), invoiceController.generateMiniAirportSkrd);

// Public Routes for Landing Page & Emergency Payment
router.get('/public/check', invoiceController.checkPublicInvoice);
router.get('/emergency-payment/:token', invoiceController.getEmergencyInvoiceByToken);
router.post('/emergency-payment/:token/upload', upload.single('receipt'), invoiceController.uploadEmergencyPaymentReceipt);

router.get('/:id', protect, invoiceController.getInvoiceById);
router.post('/generate-skrd/:contractId', protect, authorize(...ROLE_GROUPS.BILLING_MANAGERS, ...ROLE_GROUPS.DISHUB_ALL_ACCESS), invoiceController.generateSkrd);
router.post('/generate-skrd-overstay/:logId', protect, authorize(...ROLE_GROUPS.BILLING_MANAGERS, ...ROLE_GROUPS.DISHUB_ALL_ACCESS), invoiceController.generateOverstaySkrd);
router.post('/:id/upload-receipt', protect, authorize('tenant'), upload.single('receipt'), invoiceController.uploadReceipt);
router.post('/:id/scan-receipt', protect, authorize('tenant', ...ROLE_GROUPS.BILLING_MANAGERS, ...ROLE_GROUPS.DISHUB_ALL_ACCESS, ...ROLE_GROUPS.TREASURY_ROLES), invoiceController.scanReceipt);
router.post('/:id/verify', protect, authorize(...ROLE_GROUPS.BILLING_MANAGERS, ...ROLE_GROUPS.DISHUB_ALL_ACCESS, ...ROLE_GROUPS.TREASURY_ROLES), invoiceController.verifyPayment);
router.post('/:id/reject-payment', protect, authorize(...ROLE_GROUPS.BILLING_MANAGERS, ...ROLE_GROUPS.DISHUB_ALL_ACCESS, ...ROLE_GROUPS.TREASURY_ROLES), invoiceController.rejectPayment);
router.post('/:id/generate-penalty', protect, authorize(...ROLE_GROUPS.BILLING_MANAGERS, ...ROLE_GROUPS.DISHUB_ALL_ACCESS), invoiceController.generatePenaltyInvoice);
router.post('/:id/cancel', protect, authorize(...ROLE_GROUPS.BILLING_MANAGERS, ...ROLE_GROUPS.DISHUB_ALL_ACCESS), invoiceController.cancelInvoice);
router.post('/:id/reissue', protect, authorize(...ROLE_GROUPS.BILLING_MANAGERS, ...ROLE_GROUPS.DISHUB_ALL_ACCESS), invoiceController.reissueInvoice);

module.exports = router;
