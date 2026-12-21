const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const prisma = require('../config/db');

if (!process.env.JWT_SECRET) {
  throw new Error('FATAL: JWT_SECRET environment variable must be set');
}
const JWT_SECRET = process.env.JWT_SECRET;
const { sendOtpEmail } = require('./emailService');

exports.requestOtp = async (email) => {
  // Generate 6 digit OTP using CSPRNG
  const otpCode = crypto.randomInt(100000, 1000000).toString();
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes

  await prisma.otps.upsert({
    where: { email },
    update: {
      otp_code: otpCode,
      expires_at: expiresAt,
      created_at: new Date()
    },
    create: {
      email,
      otp_code: otpCode,
      expires_at: expiresAt
    }
  });

  return await sendOtpEmail(email, otpCode);
};

exports.registerTenant = async (data) => {
  const { username, password, nama_perusahaan, jenis_tenant, nib, npwp, alamat, pic, nomor_telepon, email, otp_code } = data;

  // Validate OTP
  const otpRecord = await prisma.otps.findUnique({ where: { email } });
  if (!otpRecord) {
    const error = new Error('Minta OTP terlebih dahulu');
    error.statusCode = 400;
    throw error;
  }
  const expectedBuf = Buffer.from(String(otpRecord.otp_code || ''), 'utf8');
  const providedBuf = Buffer.from(String(otp_code || ''), 'utf8');
  const isOtpMatch =
    expectedBuf.length > 0 &&
    expectedBuf.length === providedBuf.length &&
    crypto.timingSafeEqual(expectedBuf, providedBuf);
  if (!isOtpMatch) {
    const error = new Error('Kode OTP salah');
    error.statusCode = 400;
    throw error;
  }
  if (new Date() > otpRecord.expires_at) {
    const error = new Error('Kode OTP sudah kadaluarsa');
    error.statusCode = 400;
    throw error;
  }

  const existingUser = await prisma.users.findUnique({
    where: { username }
  });

  if (existingUser) {
    const error = new Error('Username sudah digunakan');
    error.statusCode = 400;
    throw error;
  }

  const salt = await bcrypt.genSalt(10);
  const password_hash = await bcrypt.hash(password, salt);

  // Prisma Transaction
  const result = await prisma.$transaction(async (tx) => {
    const newUser = await tx.users.create({
      data: {
        username,
        password_hash,
        role: 'tenant',
      }
    });

    const newTenant = await tx.tenants.create({
      data: {
        user_id: newUser.id,
        nama_perusahaan,
        jenis_tenant: jenis_tenant || 'Maskapai',
        nib,
        npwp,
        alamat,
        pic,
        nomor_telepon,
        email,
        status_verifikasi: 'Pending'
      }
    });

    await tx.otps.delete({ where: { email } });

    return { user: { id: newUser.id, username: newUser.username, role: newUser.role }, tenant: newTenant };
  });

  return result;
};

exports.loginUser = async (username, password) => {
  const user = await prisma.users.findUnique({
    where: { username },
    include: {
      tenants: true,
      airports: true,
    }
  });

  if (!user) {
    const error = new Error('Username atau Password salah');
    error.statusCode = 401;
    throw error;
  }

  const isMatch = await bcrypt.compare(password, user.password_hash);
  if (!isMatch) {
    const error = new Error('Username atau Password salah');
    error.statusCode = 401;
    throw error;
  }

  const tenantData = user.tenants && user.tenants.length > 0 ? user.tenants[0] : null;

  const jwtPayload = {
    id: user.id,
    username: user.username,
    role: user.role,
    airport_id: user.airport_id,
    airport_name: user.airports ? user.airports.nama_bandara : null,
    airport_code: user.airports ? user.airports.kode_bandara : null,
    airport_type: user.airport_id ? 'main' : null,
    nama_lengkap: user.nama_lengkap || null,
    nip: user.nip || null,
    jabatan: user.jabatan || null,
    pangkat: user.pangkat || null,
    tenant_id: tenantData ? tenantData.id : null,
    tenant_id_str: tenantData ? tenantData.tenant_id_str : null,
    nama_perusahaan: tenantData ? tenantData.nama_perusahaan : null,
    jenis_tenant: tenantData ? tenantData.jenis_tenant : null,
    status_verifikasi: tenantData ? tenantData.status_verifikasi : null
  };

  // Jangan masukkan signature_url (base64 besar) ke dalam JWT agar header Authorization tidak melebihi batas 16KB (HTTP 431)
  const token = jwt.sign(jwtPayload, JWT_SECRET, { expiresIn: '1d' });

  return {
    token,
    user: {
      ...jwtPayload,
      signature_url: user.signature_url || null
    }
  };
};

exports.getUserProfile = async (userId) => {
  const user = await prisma.users.findUnique({
    where: { id: userId },
    include: {
      tenants: true,
      airports: true,
    }
  });

  if (!user) {
    const error = new Error('User tidak ditemukan');
    error.statusCode = 404;
    throw error;
  }

  const tenantData = user.tenants && user.tenants.length > 0 ? user.tenants[0] : null;

  return {
    id: user.id,
    username: user.username,
    role: user.role,
    airport_id: user.airport_id,
    airport_name: user.airports ? user.airports.nama_bandara : null,
    airport_code: user.airports ? user.airports.kode_bandara : null,
    airport_type: user.airport_id ? 'main' : null,
    nama_lengkap: user.nama_lengkap || null,
    nip: user.nip || null,
    jabatan: user.jabatan || null,
    pangkat: user.pangkat || null,
    signature_url: user.signature_url || null,
    tenant_id: tenantData ? tenantData.id : null,
    tenant_id_str: tenantData ? tenantData.tenant_id_str : null,
    nama_perusahaan: tenantData ? tenantData.nama_perusahaan : null,
    jenis_tenant: tenantData ? tenantData.jenis_tenant : null,
    status_verifikasi: tenantData ? tenantData.status_verifikasi : null
  };
};

exports.updateUserProfile = async (userId, data) => {
  const cleanStr = (val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    const trimmed = String(val).trim();
    return trimmed.length > 0 ? trimmed : null;
  };

  await prisma.users.update({
    where: { id: userId },
    data: {
      nama_lengkap: cleanStr(data.nama_lengkap),
      nip: cleanStr(data.nip),
      jabatan: cleanStr(data.jabatan),
      pangkat: cleanStr(data.pangkat),
      signature_url: data.signature_url === undefined ? undefined : (data.signature_url || null)
    }
  });

  return await exports.getUserProfile(userId);
};

exports.getOfficialProfiles = async () => {
  const users = await prisma.users.findMany({
    where: {
      role: {
        in: ['kepala dinas', 'kadis', 'admin', 'dinas', 'bendahara_penerima', 'bendahara']
      }
    },
    select: {
      id: true,
      role: true,
      nama_lengkap: true,
      nip: true,
      jabatan: true,
      pangkat: true,
      signature_url: true
    },
    orderBy: { id: 'asc' }
  });

  const pickBest = (roles) => {
    const matches = users.filter((u) => roles.includes((u.role || '').toLowerCase().trim()));
    if (matches.length === 0) return null;
    const withName = matches.find((u) => Boolean(u.nama_lengkap && u.nama_lengkap.trim()));
    const chosen = withName || matches[0];
    return {
      nama_lengkap: chosen.nama_lengkap || null,
      nip: chosen.nip || null,
      jabatan: chosen.jabatan || null,
      pangkat: chosen.pangkat || null,
      signature_url: chosen.signature_url || null
    };
  };

  const bendaharaProfile = pickBest(['bendahara_penerima', 'bendahara']);
  const dinasProfile = pickBest(['dinas']);

  return {
    kepala_dinas: pickBest(['kepala dinas', 'kadis']),
    kepala_upbu: pickBest(['admin']),
    bendahara_dinas: (bendaharaProfile && bendaharaProfile.nama_lengkap) ? bendaharaProfile : (dinasProfile || bendaharaProfile)
  };
};

exports.changeUserPassword = async (userId, currentPassword, newPassword) => {
  const user = await prisma.users.findUnique({
    where: { id: userId },
    select: { id: true, password_hash: true }
  });

  if (!user) {
    const error = new Error('User tidak ditemukan');
    error.statusCode = 404;
    throw error;
  }

  const isMatch = await bcrypt.compare(currentPassword, user.password_hash);
  if (!isMatch) {
    const error = new Error('Password lama tidak sesuai');
    error.statusCode = 400;
    throw error;
  }

  if (currentPassword === newPassword) {
    const error = new Error('Password baru tidak boleh sama dengan password lama');
    error.statusCode = 400;
    throw error;
  }

  const salt = await bcrypt.genSalt(10);
  const password_hash = await bcrypt.hash(newPassword, salt);

  await prisma.users.update({
    where: { id: userId },
    data: { password_hash }
  });

  return true;
};
