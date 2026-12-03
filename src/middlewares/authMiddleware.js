const jwt = require('jsonwebtoken');

if (!process.env.JWT_SECRET) {
  throw new Error('FATAL: JWT_SECRET environment variable must be set');
}
const JWT_SECRET = process.env.JWT_SECRET;

const verifyToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  
  let token;
  if (authHeader && typeof authHeader === 'string') {
    if (authHeader.toLowerCase().startsWith('bearer ')) {
      token = authHeader.substring(7).trim();
    } else {
      token = authHeader.trim();
    }
  } else if (req.headers['x-access-token']) {
    token = req.headers['x-access-token'];
  } else if (req.query?.token && (req.path === '/stream' || (req.originalUrl || '').includes('/notifications/stream'))) {
    // EventSource (SSE) cannot send custom Authorization headers in browsers
    token = req.query.token;
  }

  if (!token) {
    const error = new Error('Akses ditolak. Token tidak ditemukan');
    error.statusCode = 401;
    return next(error);
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded; // Menyimpan data user (id, role, dll) ke dalam request
    next();
  } catch (err) {
    // Wrap JWT verification failure as 401 Unauthorized
    const error = new Error('Token tidak valid atau sudah kadaluarsa');
    error.statusCode = 401;
    error.cause = err;
    next(error);
  }
};

const ADMIN_SUB_ROLES = ['admin_hanggar', 'admin_apron', 'admin_ruangan'];

const normalizeRole = (r) => {
  const lower = (r || '').toLowerCase().trim();
  if (lower === 'petugas lapangan mini airport' || lower === 'petugas_mini_airport') return 'petugas_mini_airport';
  if (lower === 'petugas lapangan' || lower === 'warden') return 'petugas';
  if (lower === 'super admin') return 'superadmin';
  if (lower === 'kadis') return 'kepala dinas';
  if (lower === 'sekretaris') return 'sekretaris';
  if (lower === 'kepala bidang' || lower === 'kabid' || lower === 'kepala_bidang') return 'kepala_bidang';
  if (lower === 'kepala seksi' || lower === 'kasi' || lower === 'pic hanggar' || lower === 'kasi_hanggar') return 'kasi_hanggar';
  if (lower === 'pengawas lapangan 4' || lower === 'pengawas rekap' || lower === 'pengawas_rekap') return 'pengawas_rekap';
  if (lower === 'pembantu bendahara' || lower === 'pembantu bendahara penerima' || lower === 'pembantu_bendahara') return 'pembantu_bendahara';
  if (lower === 'bendahara' || lower === 'bendahara penerima' || lower === 'bendahara_penerima') return 'bendahara_penerima';
  if (lower === 'bapenda' || lower.includes('bapenda')) return 'bapenda';
  if (lower === 'auditor') return 'auditor';
  if (lower === 'bpk') return 'bpk';
  if (lower === 'inspektorat') return 'inspektorat';
  if (lower === 'adminhanggar' || lower === 'adminhangar') return 'admin_hanggar';
  if (lower === 'adminapron') return 'admin_apron';
  if (lower === 'adminruangan') return 'admin_ruangan';
  if (lower === 'adminminiairport') return 'admin_mini_airport';
  return lower;
};

const authorizeRoles = (...roles) => {
  return (req, res, next) => {
    const userRole = normalizeRole(req.user?.role);
    const hasRole = roles.some(r => {
      const expectedRole = normalizeRole(r);
      if (expectedRole === userRole) return true;
      if (expectedRole === 'admin' && ADMIN_SUB_ROLES.includes(userRole)) return true;
      return false;
    });

    if (!req.user || !hasRole) {
      const error = new Error(`Role Anda (${req.user?.role}) tidak memiliki izin untuk mengakses resource ini`);
      error.statusCode = 403;
      return next(error);
    }
    next();
  };
};

/**
 * Exact role check without expanding 'admin' to ADMIN_SUB_ROLES.
 * Used for global master-data mutations (tariffs, taxes, airports, zones, parking).
 */
const authorizeExactRoles = (...roles) => {
  return (req, res, next) => {
    const userRole = normalizeRole(req.user?.role);
    const hasRole = roles.some(r => normalizeRole(r) === userRole);

    if (!req.user || !hasRole) {
      const error = new Error(`Role Anda (${req.user?.role}) tidak memiliki izin untuk mengakses resource ini`);
      error.statusCode = 403;
      return next(error);
    }
    next();
  };
};

module.exports = {
  authMiddleware: verifyToken,
  authorizeRoles,
  authorizeExactRoles,
  normalizeRole
};
