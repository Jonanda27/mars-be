const contractService = require('../services/contractService');
const { notifyRole, createNotification } = require('./notificationController');
const prisma = require('../config/db');
const { filterContractsByScope } = require('../utils/adminScope');

const checkContractScope = async (id, user, res) => {
  const contract = await contractService.getContractById(id);
  if (filterContractsByScope([contract], user).length === 0) {
    res.status(403).json({
      success: false,
      message: 'Anda tidak memiliki hak akses untuk kontrak di luar wilayah/kategori Anda.'
    });
    return null;
  }
  return contract;
};

const getTenantUserId = async (tenantId) => {
  if (!tenantId) return null;
  const tenant = await prisma.tenants.findUnique({
    where: { id: Number.parseInt(tenantId, 10) },
    select: { user_id: true }
  });
  if (tenant?.user_id) return tenant.user_id;

  const user = await prisma.users.findFirst({
    where: { tenants: { some: { id: Number.parseInt(tenantId, 10) } } },
    select: { id: true }
  });
  return user?.id || null;
};

exports.getAllContracts = async (req, res, next) => {
  try {
    const contracts = await contractService.getAllContracts(req.user);
    res.status(200).json({ success: true, data: contracts });
  } catch (error) {
    next(error);
  }
};

exports.getContractById = async (req, res, next) => {
  try {
    const contract = await checkContractScope(req.params.id, req.user, res);
    if (!contract) return;
    res.status(200).json({ success: true, data: contract });
  } catch (error) {
    next(error);
  }
};

const ALLOWED_CONTRACT_UPDATE_FIELDS = [
  'contract_number',
  'deposit_jaminan',
  'total_amount',
  'status',
  'fasilitas',
  'denda',
  'periode_pembayaran',
  'admin_signature'
];

exports.updateContract = async (req, res, next) => {
  try {
    const allowed = await checkContractScope(req.params.id, req.user, res);
    if (!allowed) return;
    const safePayload = {};
    for (const key of ALLOWED_CONTRACT_UPDATE_FIELDS) {
      if (req.body?.[key] !== undefined) {
        safePayload[key] = req.body[key];
      }
    }
    const updatedContract = await contractService.updateContract(req.params.id, safePayload);
    res.status(200).json({ success: true, message: 'Contract updated', data: updatedContract });
  } catch (error) {
    next(error);
  }
};

const resolveTenantId = async (user) => {
  if (user?.tenant_id) {
    const parsed = Number.parseInt(user.tenant_id, 10);
    if (Number.isInteger(parsed) && parsed > 0) return parsed;
  }
  if (!user?.id) return null;
  const tenant = await prisma.tenants.findFirst({ where: { user_id: Number.parseInt(user.id, 10) }, select: { id: true } });
  return tenant?.id ?? null;
};

exports.getTenantContracts = async (req, res, next) => {
  try {
    const tenantId = await resolveTenantId(req.user);
    if (!tenantId) {
      return res.status(404).json({ success: false, message: 'Profil tenant tidak ditemukan untuk akun ini' });
    }
    const contracts = await contractService.getContractsByTenant(tenantId);
    res.status(200).json({ success: true, data: contracts });
  } catch (error) {
    next(error);
  }
};

exports.getTenantContractById = async (req, res, next) => {
  try {
    const tenantId = await resolveTenantId(req.user);
    if (!tenantId) {
      return res.status(404).json({ success: false, message: 'Profil tenant tidak ditemukan untuk akun ini' });
    }
    const contract = await contractService.getContractByIdAndTenant(req.params.id, tenantId);
    res.status(200).json({ success: true, data: contract });
  } catch (error) {
    next(error);
  }
};

exports.updateContractStatusByTenant = async (req, res, next) => {
  try {
    const tenantId = await resolveTenantId(req.user);
    if (!tenantId) {
      return res.status(404).json({ success: false, message: 'Profil tenant tidak ditemukan untuk akun ini' });
    }
    const { status, tenant_signature } = req.body;
    // Tenant only allowed to set Approved, Rejected, Waiting Payment, or Menunggu Pengesahan Kadis
    if (!['Approved', 'Rejected', 'Waiting Payment', 'Menunggu Pengesahan Kadis'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid status update by Tenant' });
    }
    const updatedContract = await contractService.updateContractStatusByTenant(req.params.id, tenantId, status, tenant_signature);
    res.status(200).json({ success: true, message: 'Contract status updated', data: updatedContract });
  } catch (error) {
    next(error);
  }
};

exports.extendContract = async (req, res, next) => {
  try {
    const tenantId = await resolveTenantId(req.user);
    if (!tenantId) {
      return res.status(404).json({ success: false, message: 'Profil tenant tidak ditemukan untuk akun ini' });
    }
    const { new_end_date } = req.body;
    const newApplication = await contractService.extendContract(req.params.id, tenantId, new_end_date);
    res.status(201).json({ success: true, message: 'Extension requested successfully', data: newApplication });
  } catch (error) {
    next(error);
  }
};

exports.terminateContract = async (req, res, next) => {
  try {
    const allowed = await checkContractScope(req.params.id, req.user, res);
    if (!allowed) return;
    const updatedContract = await contractService.terminateContract(req.params.id);
    res.status(200).json({ success: true, message: 'Contract terminated successfully', data: updatedContract });
  } catch (error) {
    next(error);
  }
};

exports.uploadSignature = async (req, res, next) => {
  try {
    const tenantId = await resolveTenantId(req.user);
    if (!tenantId) {
      return res.status(404).json({ success: false, message: 'Profil tenant tidak ditemukan untuk akun ini' });
    }
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'File is required' });
    }
    // multer-storage-cloudinary provides the remote URL in req.file.path
    const fileUrl = req.file.path;
    const updatedContract = await contractService.uploadSignature(req.params.id, tenantId, fileUrl);

    // Notify Kadis & Admin that a contract is waiting for endorsement
    notifyRole(
      'kepala dinas',
      'Pengesahan Kontrak Diperlukan',
      `Mitra telah mengunggah dokumen kontrak PKS ${updatedContract.contract_number}. Harap periksa dan berikan pengesahan.`,
      'INFO',
      `/eksekutif/kontrak/${updatedContract.id}`
    );
    notifyRole(
      'admin',
      'Dokumen Kontrak Diunggah',
      `Mitra telah mengunggah scan PKS untuk kontrak ${updatedContract.contract_number}.`,
      'INFO',
      `/admin/kontrak`
    );

    res.status(200).json({ success: true, message: 'Signature uploaded successfully', data: updatedContract });
  } catch (error) {
    next(error);
  }
};

exports.approveByKadis = async (req, res, next) => {
  try {
    const allowed = await checkContractScope(req.params.id, req.user, res);
    if (!allowed) return;
    const kadisName = req.user?.username ? `Kepala Dinas (${req.user.username})` : 'Kepala Dinas Perhubungan';
    const kadisSignedDocUrl = req.file ? req.file.path : null;
    const updatedContract = await contractService.approveContractByKadis(req.params.id, kadisName, kadisSignedDocUrl);

    // Notify Tenant
    const tenantUserId = await getTenantUserId(updatedContract.tenant_id);
    if (tenantUserId) {
      await createNotification(
        tenantUserId,
        'Kontrak / PKS Telah Disahkan',
        `Kontrak ${updatedContract.contract_number} telah disahkan dan berstatus AKTIF. Anda kini dapat menggunakan fasilitas sesuai perjanjian.`,
        'SUCCESS',
        `/tenant/kontrak-sewa`
      );
    }

    // Notify Admin
    notifyRole(
      'admin',
      'Kontrak Telah Disahkan Kadis',
      `Kepala Dinas telah mengesahkan kontrak ${updatedContract.contract_number} menjadi Aktif.`,
      'SUCCESS',
      `/admin/kontrak`
    );

    res.status(200).json({ 
      success: true, 
      message: 'Kontrak berhasil disahkan oleh Kepala Dinas dan status kini Aktif', 
      data: updatedContract 
    });
  } catch (error) {
    next(error);
  }
};

exports.rejectByKadis = async (req, res, next) => {
  try {
    const allowed = await checkContractScope(req.params.id, req.user, res);
    if (!allowed) return;
    const { reason } = req.body;
    const updatedContract = await contractService.rejectContractByKadis(req.params.id, reason);

    // Notify Tenant
    const tenantUserId = await getTenantUserId(updatedContract.tenant_id);
    if (tenantUserId) {
      await createNotification(
        tenantUserId,
        'Catatan Revisi Kontrak dari Kadis',
        `Kontrak ${updatedContract.contract_number} memerlukan revisi: ${reason || 'Silakan unggah kembali dokumen yang sesuai.'}`,
        'DANGER',
        `/tenant/kontrak-sewa`
      );
    }

    res.status(200).json({ 
      success: true, 
      message: 'Kontrak ditolak / dikembalikan untuk revisi', 
      data: updatedContract 
    });
  } catch (error) {
    next(error);
  }
};

exports.verifyContract = async (req, res, next) => {
  try {
    const allowed = await checkContractScope(req.params.id, req.user, res);
    if (!allowed) return;
    const updatedContract = await contractService.verifyContract(req.params.id);
    res.status(200).json({ success: true, message: 'Contract verified and activated successfully', data: updatedContract });
  } catch (error) {
    next(error);
  }
};

exports.createEmergencyContract = async (req, res, next) => {
  try {
    const result = await contractService.createEmergencyContract(req.body, req.user);
    res.status(201).json({
      success: true,
      message: 'PKS Pendaratan Darurat berhasil dibuat dan diaktifkan.',
      data: result
    });
  } catch (error) {
    next(error);
  }
};

exports.getEmergencyActiveContracts = async (req, res, next) => {
  try {
    const contracts = await contractService.getEmergencyActiveContracts();
    res.status(200).json({
      success: true,
      data: contracts
    });
  } catch (error) {
    next(error);
  }
};


