const invoiceService = require('../services/invoiceService');
const tenantService = require('../services/tenantService');
const prisma = require('../config/db');
const { createNotification, notifyRole, getTenantUserId } = require('./notificationController');
const { filterInvoicesByScope, filterContractsByScope, filterOperationalLogsByScope, getAdminScope, ADMIN_SCOPES } = require('../utils/adminScope');

const resolveTenantId = async (user) => {
  if (user?.tenant_id) return Number.parseInt(user.tenant_id, 10);
  if (!user?.id) return null;
  const tenant = await tenantService.getTenantByUserId(user.id);
  return tenant?.id ? Number(tenant.id) : null;
};

const checkInvoiceAccess = async (id, user, res) => {
  const invoice = await invoiceService.getInvoiceById(id);
  if (!invoice) {
    res.status(404).json({ success: false, message: 'Invoice not found' });
    return null;
  }
  const userRole = (user?.role || '').toLowerCase();
  if (userRole === 'tenant') {
    const tenantId = await resolveTenantId(user);
    if (!tenantId || Number(invoice.tenant_id) !== Number(tenantId)) {
      res.status(403).json({ success: false, message: 'Akses ditolak: Tagihan ini bukan milik akun Anda.' });
      return null;
    }
    return invoice;
  }
  const allowed = filterInvoicesByScope([invoice], user).length > 0;
  if (!allowed) {
    res.status(403).json({ success: false, message: 'Anda tidak memiliki hak akses untuk tagihan di luar wilayah/kategori Anda.' });
    return null;
  }
  return invoice;
};

exports.ensureInvoiceUploadAuthorized = async (req, res, next) => {
  try {
    const invoice = await checkInvoiceAccess(req.params.id, req.user, res);
    if (!invoice) return;
    req.authorizedInvoice = invoice;
    next();
  } catch (error) {
    next(error);
  }
};

const notifyNewSkrd = async (invoice) => {
  if (!invoice || !invoice.tenant_id) return;
  const tenantUserId = await getTenantUserId(invoice.tenant_id);
  if (tenantUserId) {
    const formattedAmount = Number(invoice.amount || 0).toLocaleString('id-ID');
    createNotification(
      tenantUserId,
      'Tagihan SKRD Baru Diterbitkan',
      `Lembar SKRD resmi No. ${invoice.invoice_number} sebesar Rp ${formattedAmount} telah diterbitkan. Silakan lakukan pembayaran sebelum tanggal jatuh tempo.`,
      'INFO',
      '/tenant/tagihan'
    );
  }
};

exports.getAllInvoices = async (req, res, next) => {
  try {
    const invoices = await invoiceService.getAllInvoices(req.user);
    res.json({ success: true, data: invoices });
  } catch (error) {
    next(error);
  }
};

exports.getTenantInvoices = async (req, res, next) => {
  try {
    const tenant = await tenantService.getTenantByUserId(req.user.id);
    if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

    const invoices = await invoiceService.getTenantInvoices(tenant.id);
    res.json({ success: true, data: invoices });
  } catch (error) {
    next(error);
  }
};

exports.getInvoiceById = async (req, res, next) => {
  try {
    const invoice = await checkInvoiceAccess(req.params.id, req.user, res);
    if (!invoice) return;
    res.json({ success: true, data: invoice });
  } catch (error) {
    next(error);
  }
};

exports.uploadReceipt = async (req, res, next) => {
  try {
    const allowedInvoice = await checkInvoiceAccess(req.params.id, req.user, res);
    if (!allowedInvoice) return;

    const method = req.body.payment_method;
    const amount = req.body.amount || req.body.payment_amount;
    const notes = req.body.notes || req.body.payment_notes;
    const fileUrl = req.file ? req.file.path : null;
    if (!fileUrl) {
      return res.status(400).json({ success: false, message: 'Bukti bayar diperlukan' });
    }
    const invoice = await invoiceService.uploadReceipt(req.params.id, fileUrl, method, amount, notes);

    // Notifikasi real-time ke Admin/Dinas dan konfirmasi ke Tenant
    const tenantUserId = await getTenantUserId(invoice.tenant_id);
    const tenantInfo = await prisma.tenants.findUnique({
      where: { id: Number(invoice.tenant_id) },
      select: { nama_perusahaan: true }
    });
    const tenantName = tenantInfo?.nama_perusahaan || 'Mitra';

    notifyRole(
      ['admin', 'dinas'],
      'Bukti Pembayaran SKRD Diunggah',
      `Mitra ${tenantName} telah mengunggah bukti bayar untuk SKRD No. ${invoice.invoice_number}. Menunggu verifikasi bendahara.`,
      'INFO',
      '/admin/tagihan'
    );

    notifyRole(
      'bendahara_penerima',
      'Verifikasi Bukti Pembayaran (STS)',
      `Mitra ${tenantName} telah mengunggah bukti bayar untuk SKRD No. ${invoice.invoice_number}. Silakan verifikasi & terbitkan e-SSRD.`,
      'WARNING',
      '/bendahara/pembayaran'
    );

    if (tenantUserId) {
      createNotification(
        tenantUserId,
        'Bukti Pembayaran Terkirim',
        `Bukti bayar untuk SKRD No. ${invoice.invoice_number} berhasil dikirim dan sedang dalam peninjauan verifikasi bendahara.`,
        'SUCCESS',
        '/tenant/tagihan'
      );
    }

    res.json({ success: true, data: invoice, message: 'Bukti bayar berhasil diunggah' });
  } catch (error) {
    next(error);
  }
};

exports.verifyPayment = async (req, res, next) => {
  try {
    const allowedInvoice = await checkInvoiceAccess(req.params.id, req.user, res);
    if (!allowedInvoice) return;

    const invoice = await invoiceService.verifyPayment(req.params.id, req.body, req.user?.id);

    // Notifikasi ke Tenant bahwa pembayaran telah lunas
    const tenantUserId = await getTenantUserId(invoice.tenant_id);
    if (tenantUserId) {
      const formattedAmount = Number(invoice.amount || 0).toLocaleString('id-ID');
      createNotification(
        tenantUserId,
        'Pembayaran SKRD Terkonfirmasi Lunas',
        `Pembayaran untuk SKRD No. ${invoice.invoice_number} (Rp ${formattedAmount}) telah diverifikasi oleh bendahara dan dinyatakan LUNAS. Terima kasih.`,
        'SUCCESS',
        '/tenant/tagihan'
      );
    }

    res.json({ success: true, data: invoice, message: 'Pembayaran berhasil diverifikasi' });
  } catch (error) {
    next(error);
  }
};

exports.rejectPayment = async (req, res, next) => {
  try {
    const allowedInvoice = await checkInvoiceAccess(req.params.id, req.user, res);
    if (!allowedInvoice) return;

    const invoice = await invoiceService.rejectPayment(req.params.id, req.body.reason);

    // Notifikasi ke Tenant bahwa bukti bayar ditolak
    const tenantUserId = await getTenantUserId(invoice.tenant_id);
    if (tenantUserId) {
      createNotification(
        tenantUserId,
        'Verifikasi Bukti Pembayaran Ditolak',
        `Bukti pembayaran untuk SKRD No. ${invoice.invoice_number} ditolak. Catatan bendahara: ${req.body.reason || 'Bukti bayar tidak valid / tidak terbaca'}. Harap unggah ulang bukti yang sah.`,
        'DANGER',
        '/tenant/tagihan'
      );
    }

    res.json({ success: true, data: invoice, message: 'Bukti pembayaran ditolak' });
  } catch (error) {
    next(error);
  }
};

exports.generateSkrd = async (req, res, next) => {
  try {
    const contractId = req.params.contractId;
    const scope = getAdminScope(req.user);
    if (scope === ADMIN_SCOPES.MINI) {
      return res.status(403).json({ success: false, message: 'Akses ditolak: Anda tidak memiliki izin menerbitkan SKRD.' });
    }
    const contract = await prisma.contracts.findUnique({
      where: { id: Number.parseInt(contractId, 10) },
      include: { assets: true, rental_applications: true }
    });
    if (!contract) {
      return res.status(404).json({ success: false, message: 'Kontrak tidak ditemukan.' });
    }
    if (filterContractsByScope([contract], req.user).length === 0) {
      return res.status(403).json({ success: false, message: 'Akses ditolak: Kontrak ini berada di luar cakupan wilayah/kategori Anda.' });
    }
    const invoice = await invoiceService.generateInvoice(contractId);
    await notifyNewSkrd(invoice).catch((err) => console.error('notifyNewSkrd error:', err));
    res.status(201).json({ success: true, data: invoice, message: 'SKRD berhasil diterbitkan' });
  } catch (error) {
    next(error);
  }
};

exports.generateOverstaySkrd = async (req, res, next) => {
  try {
    const logId = req.params.logId;
    const scope = getAdminScope(req.user);
    if (scope === ADMIN_SCOPES.MINI) {
      return res.status(403).json({ success: false, message: 'Akses ditolak: Anda tidak memiliki izin menerbitkan SKRD Overstay.' });
    }
    const log = await prisma.operational_logs.findUnique({
      where: { id: Number.parseInt(logId, 10) }
    });
    if (!log) {
      return res.status(404).json({ success: false, message: 'Log operasional tidak ditemukan.' });
    }
    if (filterOperationalLogsByScope([log], req.user).length === 0) {
      return res.status(403).json({ success: false, message: 'Akses ditolak: Log ini berada di luar cakupan kategori Anda.' });
    }
    const invoice = await invoiceService.generateOverstaySkrd(logId);
    await notifyNewSkrd(invoice).catch((err) => console.error('notifyNewSkrd error:', err));
    res.status(201).json({ success: true, data: invoice, message: 'SKRD Overstay berhasil diterbitkan' });
  } catch (error) {
    next(error);
  }
};

exports.getUnbilledHanggarLogs = async (req, res, next) => {
  try {
    const scope = getAdminScope(req.user);
    if (scope === ADMIN_SCOPES.RUANGAN || scope === ADMIN_SCOPES.MINI) {
      return res.json({ success: true, data: [] });
    }
    const logs = await invoiceService.getUnbilledHanggarLogs(req.query);
    const scopedLogs = filterOperationalLogsByScope(logs, req.user);
    res.json({ success: true, data: scopedLogs });
  } catch (error) {
    next(error);
  }
};

exports.generateHanggarCheckoutInvoice = async (req, res, next) => {
  try {
    const { log_id, custom_rate } = req.body;
    if (!log_id) {
      return res.status(400).json({ success: false, message: 'log_id wajib disertakan' });
    }
    const scope = getAdminScope(req.user);
    if (scope === ADMIN_SCOPES.MINI) {
      return res.status(403).json({ success: false, message: 'Akses ditolak: Anda tidak memiliki izin menerbitkan SKRD Hanggar.' });
    }
    const log = await prisma.operational_logs.findUnique({
      where: { id: Number.parseInt(log_id, 10) }
    });
    if (!log) {
      return res.status(404).json({ success: false, message: 'Log operasional tidak ditemukan.' });
    }
    if (filterOperationalLogsByScope([log], req.user).length === 0) {
      return res.status(403).json({ success: false, message: 'Akses ditolak: Log Hanggar/Apron berada di luar cakupan kategori Anda.' });
    }
    const invoice = await invoiceService.generateHanggarCheckoutInvoice(log_id, custom_rate);
    await notifyNewSkrd(invoice).catch((err) => console.error('notifyNewSkrd error:', err));
    res.status(201).json({ success: true, data: invoice, message: 'SKRD Sewa Hanggar (Check-Out) berhasil diterbitkan' });
  } catch (error) {
    next(error);
  }
};

exports.generateHanggarPeriodicInvoice = async (req, res, next) => {
  try {
    const scope = getAdminScope(req.user);
    if (scope === ADMIN_SCOPES.RUANGAN || scope === ADMIN_SCOPES.MINI) {
      return res.status(403).json({ success: false, message: 'Akses ditolak: Penerbitan SKRD Hanggar hanya untuk admin Hanggar/Apron atau Global.' });
    }
    const invoice = await invoiceService.generateHanggarPeriodicInvoice(req.body);
    await notifyNewSkrd(invoice).catch((err) => console.error('notifyNewSkrd error:', err));
    res.status(201).json({ success: true, data: invoice, message: 'SKRD Sewa Hanggar Rekapitulasi berhasil diterbitkan' });
  } catch (error) {
    next(error);
  }
};

exports.generatePenaltyInvoice = async (req, res, next) => {
  try {
    const principalId = req.params.id;
    const allowedInvoice = await checkInvoiceAccess(principalId, req.user, res);
    if (!allowedInvoice) return;

    const dinasUserId = req.user ? req.user.id : 1;
    const invoice = await invoiceService.generatePenaltyInvoice(principalId, dinasUserId, req.body);
    res.status(201).json({
      success: true,
      data: invoice,
      message: 'SKRD Denda Keterlambatan berhasil diterbitkan.'
    });
  } catch (error) {
    next(error);
  }
};

exports.cancelInvoice = async (req, res, next) => {
  try {
    const invoiceId = req.params.id;
    const allowedInvoice = await checkInvoiceAccess(invoiceId, req.user, res);
    if (!allowedInvoice) return;

    const dinasUserId = req.user ? req.user.id : 1;
    const { reason } = req.body;
    const invoice = await invoiceService.cancelInvoice(invoiceId, dinasUserId, reason);
    res.json({
      success: true,
      data: invoice,
      message: 'Tagihan SKRD berhasil dibatalkan.'
    });
  } catch (error) {
    next(error);
  }
};

exports.reissueInvoice = async (req, res, next) => {
  try {
    const invoiceId = req.params.id;
    const allowedInvoice = await checkInvoiceAccess(invoiceId, req.user, res);
    if (!allowedInvoice) return;

    const dinasUserId = req.user ? req.user.id : 1;
    const newInvoice = await invoiceService.reissueCorrectedInvoice(invoiceId, dinasUserId, req.body);
    res.status(201).json({
      success: true,
      data: newInvoice,
      message: 'SKRD Pengganti berhasil diterbitkan dan SKRD lama telah dibatalkan.'
    });
  } catch (error) {
    next(error);
  }
};

exports.getEmergencyInvoiceByToken = async (req, res, next) => {
  try {
    const { token } = req.params;
    const invoice = await invoiceService.getEmergencyInvoiceByToken(token);
    res.json({ success: true, data: invoice });
  } catch (error) {
    next(error);
  }
};

exports.uploadEmergencyPaymentReceipt = async (req, res, next) => {
  try {
    const { token } = req.params;
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Bukti transfer pembayaran (file) wajib diunggah' });
    }
    const updatedInvoice = await invoiceService.uploadEmergencyPaymentReceipt(token, req.file, req.body);
    res.json({
      success: true,
      message: 'Bukti pembayaran berhasil diunggah dan sedang menunggu verifikasi admin.',
      data: updatedInvoice
    });
  } catch (error) {
    next(error);
  }
};

exports.checkPublicInvoice = async (req, res, next) => {
  try {
    const { q } = req.query;
    if (!q || !q.trim()) {
      return res.status(200).json({
        success: false,
        data: null,
        message: 'Silakan masukkan nomor SKRD atau Kode Invoice.'
      });
    }

    const result = await invoiceService.checkPublicInvoice(q);
    if (!result) {
      return res.status(200).json({
        success: false,
        data: null,
        message: `Tagihan atau SKRD dengan nomor/kata kunci "${q}" tidak ditemukan di sistem database.`
      });
    }

    res.json({
      success: true,
      data: result
    });
  } catch (error) {
    next(error);
  }
};

exports.scanReceipt = async (req, res, next) => {
  try {
    const allowedInvoice = await checkInvoiceAccess(req.params.id, req.user, res);
    if (!allowedInvoice) return;

    const invoice = await invoiceService.scanReceipt(req.params.id);
    res.json({
      success: true,
      data: invoice,
      message: 'Pindai bukti pembayaran dengan AI Vision berhasil'
    });
  } catch (error) {
    next(error);
  }
};

