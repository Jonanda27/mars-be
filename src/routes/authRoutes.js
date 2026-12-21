const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const rateLimit = require('express-rate-limit');

const { authMiddleware } = require('../middlewares/authMiddleware');

// Batasan: maksimal 5 request per IP setiap 5 menit
const otpLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, 
  max: 5, 
  message: {
    success: false,
    message: "Terlalu banyak permintaan OTP dari IP Anda, silakan coba lagi setelah 5 menit."
  },
  standardHeaders: true, 
  legacyHeaders: false, 
});

const registerLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 10,
  message: {
    success: false,
    message: "Terlalu banyak percobaan registrasi/verifikasi OTP. Silakan coba lagi setelah 10 menit."
  },
  standardHeaders: true,
  legacyHeaders: false,
});

const loginLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 25,
  message: {
    success: false,
    message: "Terlalu banyak percobaan login. Silakan coba lagi setelah 10 menit."
  },
  standardHeaders: true,
  legacyHeaders: false,
});

router.post('/request-otp', otpLimiter, authController.requestOtp);
router.post('/register', registerLimiter, authController.register);
router.post('/login', loginLimiter, authController.login);
router.post('/logout', authController.logout);
router.get('/me', authMiddleware, authController.getMe);
router.put('/profile', authMiddleware, authController.updateProfile);
router.put('/change-password', authMiddleware, authController.changePassword);
router.put('/push-token', authMiddleware, authController.updatePushToken);
router.delete('/push-token', authMiddleware, authController.removePushToken);
router.get('/officials', authMiddleware, authController.getOfficials);

module.exports = router;
