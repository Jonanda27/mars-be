const authService = require('../services/authService');
const pushNotificationService = require('../services/pushNotificationService');
const joi = require('joi');

exports.requestOtp = async (req, res, next) => {
  try {
    const { email } = req.body;
    if (!email) {
      const err = new Error('Email wajib diisi');
      err.statusCode = 400;
      throw err;
    }

    const emailSchema = joi.string().email().required();
    const { error: emailErr } = emailSchema.validate(email);
    if (emailErr) {
      const err = new Error('Format email tidak valid (contoh: user@gmail.com)');
      err.statusCode = 400;
      throw err;
    }

    const result = await authService.requestOtp(email);
    res.status(200).json({
      success: true,
      message: 'Kode OTP telah dikirim ke email Anda.',
      data: result
    });
  } catch (error) {
    next(error);
  }
};

exports.register = async (req, res, next) => {
  try {
    // Validasi input sederhana dengan Joi
    const schema = joi.object({
      username: joi.string().min(3).required(),
      password: joi.string().min(6).required(),
      nama_perusahaan: joi.string().required(),
      jenis_tenant: joi.string().valid('Maskapai', 'Umum').default('Maskapai'),
      nib: joi.string().allow('', null),
      npwp: joi.string().allow('', null),
      alamat: joi.string().allow('', null),
      pic: joi.string().required(),
      nomor_telepon: joi.string().min(10).required(),
      email: joi.string().email().required(),
      otp_code: joi.string().length(6).required()
    }).unknown(true);

    const { error } = schema.validate(req.body);
    if (error) {
      const err = new Error(error.details[0].message);
      err.statusCode = 400;
      throw err;
    }

    const result = await authService.registerTenant(req.body);
    res.status(201).json({
      success: true,
      message: 'Pendaftaran berhasil. Silakan tunggu verifikasi Admin.',
      data: result
    });
  } catch (error) {
    next(error);
  }
};

exports.login = async (req, res, next) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      const err = new Error('Username dan Password wajib diisi');
      err.statusCode = 400;
      throw err;
    }

    const result = await authService.loginUser(username, password);
    res.status(200).json({
      success: true,
      message: 'Login berhasil',
      data: result
    });
  } catch (error) {
    next(error);
  }
};

exports.logout = async (req, res, next) => {
  try {
    // Karena kita menggunakan JWT stateless, logout sebenarnya ditangani di frontend
    // (menghapus token dari localStorage). Endpoint ini disiapkan jika ke depannya
    // kita ingin menerapkan blacklist token atau menghapus refresh token di database.
    res.status(200).json({
      success: true,
      message: 'Logout berhasil'
    });
  } catch (error) {
    next(error);
  }
};

exports.getMe = async (req, res, next) => {
  try {
    const userId = req.user.id;
    const userProfile = await authService.getUserProfile(userId);
    
    res.status(200).json({
      success: true,
      message: 'Profil berhasil diambil',
      data: userProfile
    });
  } catch (error) {
    next(error);
  }
};

exports.updateProfile = async (req, res, next) => {
  try {
    const schema = joi.object({
      nama_lengkap: joi.string().max(150).allow('', null),
      nip: joi.string().max(50).allow('', null),
      jabatan: joi.string().max(150).allow('', null),
      pangkat: joi.string().max(100).allow('', null),
      signature_url: joi.string().max(1000000).allow('', null)
    });

    const { error, value } = schema.validate(req.body);
    if (error) {
      const err = new Error(error.details[0].message);
      err.statusCode = 400;
      throw err;
    }

    const updated = await authService.updateUserProfile(req.user.id, value);
    res.status(200).json({
      success: true,
      message: 'Pengaturan profil pejabat berhasil disimpan',
      data: updated
    });
  } catch (error) {
    next(error);
  }
};

exports.getOfficials = async (req, res, next) => {
  try {
    const officials = await authService.getOfficialProfiles();
    res.status(200).json({
      success: true,
      data: officials
    });
  } catch (error) {
    next(error);
  }
};

exports.changePassword = async (req, res, next) => {
  try {
    const schema = joi.object({
      currentPassword: joi.string().required().messages({
        'string.empty': 'Password lama wajib diisi',
        'any.required': 'Password lama wajib diisi'
      }),
      newPassword: joi.string()
        .min(8)
        .max(100)
        .pattern(/^(?=.*[A-Za-z])(?=.*\d).+$/)
        .required()
        .messages({
          'string.min': 'Password baru minimal 8 karakter',
          'string.pattern.base': 'Password baru wajib mengandung kombinasi huruf dan angka',
          'string.empty': 'Password baru wajib diisi',
          'any.required': 'Password baru wajib diisi'
        }),
      confirmPassword: joi.string().valid(joi.ref('newPassword')).required().messages({
        'any.only': 'Konfirmasi password baru tidak cocok',
        'any.required': 'Konfirmasi password baru wajib diisi'
      })
    });

    const { error, value } = schema.validate(req.body);
    if (error) {
      const err = new Error(error.details[0].message);
      err.statusCode = 400;
      throw err;
    }

    await authService.changeUserPassword(req.user.id, value.currentPassword, value.newPassword);
    res.status(200).json({
      success: true,
      message: 'Password berhasil diperbarui. Gunakan password baru pada login berikutnya.'
    });
  } catch (error) {
    next(error);
  }
};

exports.updatePushToken = async (req, res, next) => {
  try {
    const schema = joi.object({
      push_token: joi.string().trim().max(255).required().messages({
        'string.empty': 'push_token wajib diisi',
        'any.required': 'push_token wajib diisi'
      })
    });

    const { error, value } = schema.validate(req.body);
    if (error) {
      const err = new Error(error.details[0].message);
      err.statusCode = 400;
      throw err;
    }

    await pushNotificationService.registerPushToken(req.user.id, value.push_token);
    res.status(200).json({
      success: true,
      message: 'Push token perangkat berhasil didaftarkan.'
    });
  } catch (error) {
    next(error);
  }
};

exports.removePushToken = async (req, res, next) => {
  try {
    await pushNotificationService.clearPushToken(req.user.id);
    res.status(200).json({
      success: true,
      message: 'Push token perangkat berhasil dihapus.'
    });
  } catch (error) {
    next(error);
  }
};
