/**
 * Global Error Handler Middleware
 */
const errorHandler = (err, req, res, next) => {
  let statusCode = err.statusCode || 500;
  let message = err.message || 'Terjadi kesalahan pada server';

  // Handle Multer upload errors
  if (err.name === 'MulterError') {
    statusCode = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    if (err.code === 'LIMIT_FILE_SIZE') {
      message = 'Ukuran file melebihi batas maksimal yang diizinkan.';
    }
  }

  // Handle Prisma Errors
  if (err.code === 'P2002') {
    statusCode = 400;
    message = 'Data yang Anda masukkan sudah terdaftar di sistem (Duplikat).';
  } else if (err.code === 'P2025') {
    statusCode = 404;
    message = 'Data yang diminta tidak ditemukan.';
  } else if (err.code === 'P2003') {
    statusCode = 400;
    message = 'Referensi data terkait tidak valid atau masih digunakan oleh data lain.';
  } else if (err.code === 'P2023' || err.name === 'PrismaClientValidationError') {
    statusCode = 400;
    message = 'Format parameter atau input data tidak valid.';
  } else if (!err.statusCode && err.message) {
    const msgLower = err.message.toLowerCase();
    if (msgLower.includes('not found') || msgLower.includes('tidak ditemukan')) {
      statusCode = 404;
    } else if (
      msgLower.includes('wajib') ||
      msgLower.includes('tidak valid') ||
      msgLower.includes('harus') ||
      msgLower.includes('minimal') ||
      msgLower.includes('already') ||
      msgLower.includes('not valid') ||
      msgLower.includes('sudah ')
    ) {
      statusCode = 400;
    }
  }
  
  // Log error stack for debugging in development
  console.error(`[Error] ${err.message}`);
  if (process.env.NODE_ENV !== 'production') {
    console.error(err.stack);
  }

  res.status(statusCode).json({
    success: false,
    message: message,
    // Optionally include stack trace only in development
    ...(process.env.NODE_ENV !== 'production' && { stack: err.stack }),
  });
};

module.exports = errorHandler;
