const prisma = require('../config/db');
const crypto = require('crypto');
const emailService = require('./emailService');
const aiVisionService = require('./aiVisionService');
const { filterInvoicesByScope } = require('../utils/adminScope');

exports.getAllInvoices = async (user = null) => {
  const allInvoices = await prisma.invoices.findMany({
    include: {
      contracts: {
        include: {
          assets: {
            include: { master_tariffs: true }
          },
          tenants: true
        }
      },
      tenants: true,
      operational_logs: true,
      warnings: {
        orderBy: {
          created_at: 'desc'
        }
      },
      invoice_payments: {
        orderBy: {
          created_at: 'desc'
        }
      }
    },
    orderBy: {
      created_at: 'desc'
    }
  });

  return filterInvoicesByScope(allInvoices, user);
};

exports.getTenantInvoices = async (tenantId) => {
  return await prisma.invoices.findMany({
    where: { tenant_id: Number.parseInt(tenantId, 10) },
    include: {
      contracts: {
        include: {
          assets: {
            include: { master_tariffs: true }
          },
          tenants: true
        }
      },
      tenants: true,
      operational_logs: true,
      warnings: {
        orderBy: {
          created_at: 'desc'
        }
      },
      invoice_payments: {
        orderBy: {
          created_at: 'desc'
        }
      }
    },
    orderBy: {
      created_at: 'desc'
    }
  });
};

exports.getInvoiceById = async (id) => {
  return await prisma.invoices.findUnique({
    where: { id: Number.parseInt(id, 10) },
    include: {
      contracts: {
        include: {
          assets: {
            include: { master_tariffs: true }
          },
          tenants: true
        }
      },
      tenants: true,
      operational_logs: true,
      warnings: {
        orderBy: {
          created_at: 'desc'
        }
      },
      invoice_payments: {
        orderBy: {
          created_at: 'desc'
        }
      }
    }
  });
};

const findExistingInvoice = async (contract, isPeriodic) => {
  if (!isPeriodic) {
    return await prisma.invoices.findFirst({
      where: { contract_id: contract.id }
    });
  }

  // For periodic, just ensure we don't generate multiple invoices on the EXACT same day for the same contract
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return await prisma.invoices.findFirst({
    where: { 
      contract_id: contract.id,
      created_at: { gte: today }
    }
  });
};

const createRoomRentalUpfrontInvoice = async (contract, year, month) => {
  let calculatedAmount = Number(contract.total_amount) || 0;
  if (contract.deposit_jaminan) {
    calculatedAmount += Number(contract.deposit_jaminan);
  }

  const count = await prisma.invoices.count();
  const seq = String(count + 1).padStart(3, '0');
  const invoiceNumber = `SKRD/${year}/${month}/${seq}`;

  // Tanggal jatuh tempo penetapan SKRD: 30 hari kalender sejak penetapan diawal
  const dueDate = new Date();
  dueDate.setDate(dueDate.getDate() + 30);

  return await prisma.invoices.create({
    data: {
      invoice_number: invoiceNumber,
      contract_id: contract.id,
      tenant_id: contract.tenant_id,
      invoice_type: 'Sewa Ruangan',
      amount: calculatedAmount,
      due_date: dueDate,
      status: 'Unpaid'
    },
    include: {
      contracts: {
        include: {
          assets: {
            include: { master_tariffs: true }
          },
          tenants: true
        }
      },
      tenants: true
    }
  });
};

const createMonthlyInvoices = async (contract, year, month) => {
  let calculatedAmount = Number(contract.total_amount) || 0;
  const start = new Date(contract.start_date);
  const end = new Date(contract.end_date);
  let months = (end.getFullYear() - start.getFullYear()) * 12;
  months -= start.getMonth();
  months += end.getMonth();
  if (months <= 0) months = 1; 
  calculatedAmount /= months;

  const count = await prisma.invoices.count();
  const invoicesToCreate = [];
  const invType = contract.jenis_pemanfaatan?.includes('Ruangan') || contract.contract_number?.includes('PKS-RG') 
    ? 'Sewa Ruangan' 
    : 'Sewa Hanggar';

  for (let i = 0; i < months; i++) {
    // Calculate due date for the i-th month
    const dueDate = new Date(start);
    dueDate.setMonth(dueDate.getMonth() + i);
    dueDate.setDate(dueDate.getDate() + 14); // 14 days after start of that month

    // Invoice number
    const seq = String(count + i + 1).padStart(3, '0');
    const invNumber = `SKRD/${year}/${month}/${seq}`;

    const status = i === 0 ? 'Unpaid' : 'Scheduled';
    let amount = calculatedAmount;
    if (i === 0 && contract.deposit_jaminan) {
      amount += Number(contract.deposit_jaminan);
    }

    invoicesToCreate.push({
      invoice_number: invNumber,
      contract_id: contract.id,
      tenant_id: contract.tenant_id,
      invoice_type: invType,
      amount: amount,
      due_date: dueDate,
      status: status,
      created_at: dueDate // Set created_at to due date so they show up chronologically
    });
  }

  // Insert all
  await prisma.invoices.createMany({
    data: invoicesToCreate
  });

  // Return the first one
  return await prisma.invoices.findFirst({
    where: { contract_id: contract.id },
    orderBy: { due_date: 'asc' }
  });
};

const createSingleInvoice = async (contract, year, month, isPeriodic) => {
  let calculatedAmount = Number(contract.total_amount) || 0;
  if (contract.periode_pembayaran === 'Tahunan' && contract.start_date && contract.end_date) {
    const start = new Date(contract.start_date);
    const end = new Date(contract.end_date);
    let years = end.getFullYear() - start.getFullYear();
    if (years <= 0) years = 1;
    calculatedAmount /= years;
  }
  
  if (!isPeriodic && contract.deposit_jaminan) {
    calculatedAmount += Number(contract.deposit_jaminan);
  }

  const count = await prisma.invoices.count();
  const seq = String(count + 1).padStart(3, '0');
  const invoiceNumber = `SKRD/${year}/${month}/${seq}`;
  
  const dueDate = new Date();
  dueDate.setDate(dueDate.getDate() + 14);

  const invType = contract.jenis_pemanfaatan?.includes('Ruangan') || contract.contract_number?.includes('PKS-RG') 
    ? 'Sewa Ruangan' 
    : 'Sewa Hanggar';

  return await prisma.invoices.create({
    data: {
      invoice_number: invoiceNumber,
      contract_id: contract.id,
      tenant_id: contract.tenant_id,
      invoice_type: invType,
      amount: calculatedAmount,
      due_date: dueDate,
      status: 'Unpaid'
    }
  });
};

exports.generateInvoice = async (contractId, isPeriodic = false) => {
  const contract = await prisma.contracts.findUnique({
    where: { id: Number.parseInt(contractId, 10) },
    include: {
      assets: {
        include: { master_tariffs: true }
      },
      tenants: true
    }
  });

  if (!contract) {
    throw new Error('Contract not found');
  }

  const existingInvoice = await findExistingInvoice(contract, isPeriodic);
  if (existingInvoice) {
    return existingInvoice;
  }

  const today = new Date();
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, '0');

  // Khusus Sewa Ruangan: Penetapan SKRD ditetapkan diawal untuk keseluruhan periode (tanggal mulai s.d. tanggal berakhirnya)
  const isRuangan = Boolean(
    (contract.assets?.jenis_aset || '').toLowerCase().includes('ruang') ||
    (contract.assets?.kategori || '').toLowerCase().includes('ruang') ||
    contract.contract_type !== 'Payung' ||
    contract.periode_pembayaran === 'Sekaligus di Awal'
  );

  if (isRuangan) {
    return await createRoomRentalUpfrontInvoice(contract, year, month);
  }

  if (contract.periode_pembayaran === 'Bulanan' && contract.start_date && contract.end_date) {
    return await createMonthlyInvoices(contract, year, month);
  }

  return await createSingleInvoice(contract, year, month, isPeriodic);
};

exports.uploadReceipt = async (id, filename, method, amount = null, notes = null) => {
  const invoiceId = Number.parseInt(id, 10);
  const invoice = await prisma.invoices.findUnique({
    where: { id: invoiceId }
  });

  if (!invoice) {
    throw new Error('Tagihan tidak ditemukan');
  }

  const invStatus = (invoice.status || '').toLowerCase();
  if (['paid', 'lunas', 'cancelled', 'dibatalkan'].includes(invStatus)) {
    const err = new Error(`Bukti pembayaran tidak dapat diunggah untuk tagihan berstatus ${invoice.status}`);
    err.statusCode = 400;
    throw err;
  }

  const currentPaid = Number(invoice.paid_amount || 0);
  const totalDue = Number(invoice.amount) + Number(invoice.penalty_amount || 0);
  const remainingDue = Math.max(0, totalDue - currentPaid);

  // Jalankan analisis cerdas AI Vision untuk membaca bukti transfer / STS
  let ocrData = null;
  let ocrStatus = 'Pending';
  try {
    const aiAnalysis = await aiVisionService.analyzePaymentReceipt(filename);
    if (aiAnalysis && aiAnalysis.status === 'Success' && aiAnalysis.data) {
      ocrData = aiAnalysis.data;
      ocrStatus = 'Success';
    } else if (aiAnalysis && aiAnalysis.status === 'Skipped') {
      ocrStatus = 'Skipped';
      ocrData = { notes: aiAnalysis.message };
    } else if (aiAnalysis && aiAnalysis.status === 'Failed') {
      ocrStatus = 'Failed';
      ocrData = { notes: aiAnalysis.message };
    }
  } catch (ocrErr) {
    console.error('AI Vision error on uploadReceipt:', ocrErr);
    ocrStatus = 'Failed';
    ocrData = { notes: ocrErr.message };
  }

  // Tentukan nominal setoran:
  // Prioritas 1: Nominal manual jika dikirim
  // Prioritas 2: Nominal hasil deteksi AI
  // Prioritas 3: Sisa tagihan (remainingDue)
  const detectedAmount = ocrData?.amount_detected && Number(ocrData.amount_detected) > 0
    ? Number(ocrData.amount_detected)
    : null;

  const paymentAmount = amount && Number(amount) > 0
    ? Number(amount)
    : (detectedAmount || remainingDue);

  // Catat pembayaran baru di tabel invoice_payments lengkap dengan data AI Vision
  await prisma.invoice_payments.create({
    data: {
      invoice_id: invoiceId,
      amount: paymentAmount,
      payment_method: method || (ocrData?.sender_bank ? `Transfer via ${ocrData.sender_bank}` : 'Bank Papua - Rekening Kas Daerah'),
      payment_receipt: filename,
      status: 'Pending',
      ocr_status: ocrStatus,
      ocr_data: ocrData,
      notes: notes || (ocrData?.notes ? ocrData.notes : `Penyetoran bukti transfer senilai Rp${paymentAmount.toLocaleString('id-ID')}`)
    }
  });

  return await prisma.invoices.update({
    where: { id: invoiceId },
    data: {
      status: 'Pending Verification',
      payment_receipt: filename,
      payment_method: method || (ocrData?.sender_bank ? `Transfer ${ocrData.sender_bank}` : invoice.payment_method)
    },
    include: {
      invoice_payments: {
        orderBy: { created_at: 'desc' }
      }
    }
  });
};

exports.verifyPayment = async (id, payload = {}, verifierId = null) => {
  const invoiceId = Number.parseInt(id, 10);
  const invoice = await prisma.invoices.findUnique({
    where: { id: invoiceId },
    include: {
      invoice_payments: {
        where: { status: 'Pending' },
        orderBy: { created_at: 'desc' },
        take: 1
      },
      warnings: true
    }
  });

  if (!invoice) {
    throw new Error('Tagihan tidak ditemukan');
  }

  const invStatus = (invoice.status || '').toLowerCase();
  if (['paid', 'lunas', 'cancelled', 'dibatalkan'].includes(invStatus)) {
    const err = new Error(`Bukti pembayaran tidak dapat diunggah untuk tagihan berstatus ${invoice.status}`);
    err.statusCode = 400;
    throw err;
  }

  const pendingPayment = invoice.invoice_payments?.[0];
  const oldPaid = Number(invoice.paid_amount || 0);
  const totalObligation = Number(invoice.amount) + Number(invoice.penalty_amount || 0);

  // Ambil nominal yang dibayarkan pada transaksi ini
  const paymentAmount = payload.amount_paid !== undefined && payload.amount_paid !== null && Number(payload.amount_paid) > 0
    ? Number(payload.amount_paid)
    : (pendingPayment ? Number(pendingPayment.amount) : Math.max(0, totalObligation - oldPaid));

  const newPaidAmount = oldPaid + paymentAmount;
  const remainingObligation = Math.max(0, totalObligation - newPaidAmount);

  // Update status payment di invoice_payments
  if (pendingPayment) {
    await prisma.invoice_payments.update({
      where: { id: pendingPayment.id },
      data: {
        amount: paymentAmount,
        status: 'Verified',
        verified_by_id: verifierId ? Number(verifierId) : null,
        verified_at: new Date(),
        notes: payload.notes || pendingPayment.notes
      }
    });
  } else {
    await prisma.invoice_payments.create({
      data: {
        invoice_id: invoiceId,
        amount: paymentAmount,
        payment_method: payload.payment_method || invoice.payment_method || 'Kas Daerah',
        payment_receipt: invoice.payment_receipt,
        status: 'Verified',
        verified_by_id: verifierId ? Number(verifierId) : null,
        verified_at: new Date(),
        notes: payload.notes || 'Pembayaran diverifikasi langsung oleh petugas dinas'
      }
    });
  }

  // Tentukan status akhir invoice sesuai Perbup Mimika 25/2024:
  const isFullyPaid = remainingObligation <= 0;
  const newStatus = isFullyPaid ? 'Paid' : 'Partially Paid';

  const updatedInvoice = await prisma.invoices.update({
    where: { id: invoiceId },
    data: {
      status: newStatus,
      paid_amount: newPaidAmount,
      payment_date: new Date(),
      payment_method: payload.payment_method || invoice.payment_method
    },
    include: {
      invoice_payments: {
        orderBy: { created_at: 'desc' }
      },
      warnings: true,
      contracts: true,
      tenants: true
    }
  });

  if (isFullyPaid) {
    // 1. Tandai seluruh surat peringatan / STRD terkait invoice ini menjadi Resolved / Lunas
    await prisma.warnings.updateMany({
      where: { invoice_id: invoiceId },
      data: { status: 'Resolved' }
    });

    // 2. Jika tenant sudah tidak memiliki tunggakan/STRD aktif lain, pulihkan status pembayaran
    const remainingOverdue = await prisma.invoices.count({
      where: {
        tenant_id: invoice.tenant_id,
        status: { in: ['Unpaid', 'Overdue', 'Partially Paid'] },
        id: { not: invoiceId }
      }
    });
    if (remainingOverdue === 0) {
      await prisma.tenants.update({
        where: { id: invoice.tenant_id },
        data: { status_pembayaran: 'Current' }
      });
    }

    // 3. Activate contract when paid (jika terikat kontrak PKS)
    if (invoice.contract_id) {
      const updatedContract = await prisma.contracts.update({
        where: { id: invoice.contract_id },
        data: { status: 'Aktif' },
        include: {
          rental_applications: true
        }
      });

      // Link aircrafts to the asset if applicable
      if (updatedContract.rental_applications?.specific_needs) {
        const specificNeeds = updatedContract.rental_applications.specific_needs;
        if (Array.isArray(specificNeeds.aircraft_ids) && specificNeeds.aircraft_ids.length > 0) {
          const aircraftIds = specificNeeds.aircraft_ids.map(aid => Number.parseInt(aid, 10));
          await prisma.aircrafts.updateMany({
            where: { id: { in: aircraftIds } },
            data: { 
              asset_id: updatedContract.asset_id,
              status: 'In Use' 
            }
          });
        }
      }
    }
  } else {
    // JIKA SISA / KURANG DIBAYAR (PARTIALLY PAID / SISA TAGIHAN STRD):
    // 1. Status pembayaran tenant tetap 'Restricted' (pembatasan hak pemanfaatan aset / layanan)
    await prisma.tenants.update({
      where: { id: invoice.tenant_id },
      data: { status_pembayaran: 'Restricted' }
    });

    // 2. Update pesan catatan pada STRD warning terkait mutasi pembayaran
    const strdWarning = invoice.warnings?.find(w => (w.type || '').toUpperCase().includes('STRD'));
    if (strdWarning) {
      await prisma.warnings.update({
        where: { id: strdWarning.id },
        data: {
          message: `STRD No. ${strdWarning.warning_number}: Telah diterima setoran sebagian sebesar Rp${paymentAmount.toLocaleString('id-ID')}. Sisa retribusi terutang kurang dibayar sebesar Rp${remainingObligation.toLocaleString('id-ID')}. Sanksi bunga administrasi 1% per bulan tetap berjalan pada sisa kewajiban.`
        }
      });
    }
  }

  return updatedInvoice;
};

exports.rejectPayment = async (id, reason = 'Bukti pembayaran tidak valid') => {
  const invoiceId = Number.parseInt(id, 10);
  const invoice = await prisma.invoices.findUnique({
    where: { id: invoiceId },
    include: {
      invoice_payments: {
        where: { status: 'Pending' },
        orderBy: { created_at: 'desc' },
        take: 1
      }
    }
  });

  if (!invoice) throw new Error('Tagihan tidak ditemukan');

  const pendingPayment = invoice.invoice_payments?.[0];
  if (pendingPayment) {
    await prisma.invoice_payments.update({
      where: { id: pendingPayment.id },
      data: {
        status: 'Rejected',
        notes: reason
      }
    });
  }

  const currentPaid = Number(invoice.paid_amount || 0);
  const revertedStatus = currentPaid > 0 ? 'Partially Paid' : (invoice.due_date && new Date(invoice.due_date) < new Date() ? 'Overdue' : 'Unpaid');

  return await prisma.invoices.update({
    where: { id: invoiceId },
    data: {
      status: revertedStatus,
      payment_receipt: null
    }
  });
};

exports.generateOverstaySkrd = async (logId) => {
  const log = await prisma.operational_logs.findUnique({
    where: { id: Number.parseInt(logId, 10) },
    include: {
      contracts: true,
      tenants: true
    }
  });

  if (!log?.is_overstay || !log?.overstay_days) {
    throw new Error('Log not valid for overstay billing');
  }
  
  if (log.billing_status !== 'Unbilled') {
    throw new Error('Overstay is already billed');
  }

  const contract = log.contracts;
  
  // Calculate amount based on daily rate = tarif_satuan / 30 roughly, 
  // or use tarif_satuan directly if it's daily.
  let dailyRate = 0;
  if (contract.periode_pembayaran === 'Bulanan') {
    dailyRate = Number(contract.tarif_satuan) / 30;
  } else if (contract.periode_pembayaran === 'Tahunan') {
    dailyRate = Number(contract.tarif_satuan) / 365;
  } else {
    dailyRate = Number(contract.tarif_satuan); // Default assume daily or fixed
  }

  const overstayAmount = dailyRate * log.overstay_days * Number(contract.luas || 1);

  const today = new Date();
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, '0');
  const count = await prisma.invoices.count();
  const seq = String(count + 1).padStart(3, '0');
  const invoiceNumber = `SKRD-OVS/${year}/${month}/${seq}`;
  
  const dueDate = new Date();
  dueDate.setDate(dueDate.getDate() + 14);

  // Use transaction to ensure both invoice creation and log update succeed
  const [invoice] = await prisma.$transaction([
    prisma.invoices.create({
      data: {
        invoice_number: invoiceNumber,
        contract_id: contract.id,
        tenant_id: log.tenant_id,
        amount: overstayAmount,
        due_date: dueDate,
        status: 'Unpaid'
      }
    }),
    prisma.operational_logs.update({
      where: { id: log.id },
      data: { billing_status: 'Billed' }
    })
  ]);

  return invoice;
};

// =========================================================================
// FITUR PENETAPAN & PENERBITAN SKRD SEWA HANGGAR (SLIDE 4, 5, 9 PPT)
// =========================================================================

const calculateHanggarLogDetails = async (log) => {
  // 1. Ambil seluruh data catatan tutup hari terverifikasi untuk log ini
  const overnightItems = await prisma.daily_overnight_items.findMany({
    where: { operational_log_id: log.id },
    include: { report: true },
    orderBy: { created_at: 'asc' }
  });

  const verifiedNights = overnightItems.length;

  // Hitung durasi inap real berdasarkan selisih tanggal kalender (masuk vs keluar / saat ini)
  const entryDate = new Date(log.entry_time);
  const exitDate = log.exit_time ? new Date(log.exit_time) : new Date();

  const entryMidnight = new Date(entryDate.getFullYear(), entryDate.getMonth(), entryDate.getDate()).getTime();
  const exitMidnight = new Date(exitDate.getFullYear(), exitDate.getMonth(), exitDate.getDate()).getTime();
  const calendarDays = Math.max(0, Math.round((exitMidnight - entryMidnight) / (1000 * 60 * 60 * 24)));

  // Durasi malam inap aktual (minimal 1 malam):
  const calculatedNights = Math.max(1, verifiedNights, calendarDays);

  // 2. Cari Master Tarif berdasarkan Nomor Registrasi & Tipe Armada
  const aircraft = await prisma.aircrafts.findUnique({
    where: { registration_number: log.registration_number },
    include: {
      aircraft_types: {
        include: {
          master_tariffs: {
            where: { status: 'Active' }
          }
        }
      }
    }
  });

  let aircraftTypeStr = aircraft?.aircraft_types?.jenis_pesawat || 'Standar / Ad-hoc';
  let ratePerNight = 3500000; // default standar hanggar
  let tariffCode = 'TRF-HGR-STD';

  if (aircraft?.aircraft_types?.master_tariffs && aircraft.aircraft_types.master_tariffs.length > 0) {
    const mt = aircraft.aircraft_types.master_tariffs[0];
    ratePerNight = Number(mt.tarif);
    tariffCode = mt.kode_tarif;
    aircraftTypeStr = mt.objek || aircraftTypeStr;
  } else if (log.parking_location === 'Apron') {
    const apronTariff = await prisma.master_tariffs.findFirst({
      where: { jenis_layanan: 'Sewa Apron', status: 'Active' }
    });
    if (apronTariff) {
      ratePerNight = Number(apronTariff.tarif);
      tariffCode = apronTariff.kode_tarif;
      aircraftTypeStr = 'Parkir Apron';
    }
  }

  const subtotal = calculatedNights * ratePerNight;

  return {
    log_id: log.id,
    registration_number: log.registration_number,
    aircraft_type: aircraftTypeStr,
    tariff_code: tariffCode,
    parking_location: log.parking_location || 'Hanggar',
    entry_time: log.entry_time,
    exit_time: log.exit_time,
    is_overnight: log.is_overnight,
    verified_nights: verifiedNights,
    total_nights: calculatedNights,
    rate_per_night: ratePerNight,
    subtotal: subtotal,
    evidence_photos: overnightItems.map(i => i.evidence_photo).filter(Boolean),
    tenant_id: log.tenant_id,
    tenant_name: log.tenants?.nama_perusahaan || 'Maskapai / Operator Tamu',
    contract_type: log.contracts?.contract_type || 'Payung',
    contract_number: log.contracts?.contract_number || null,
    contract_fasilitas: log.contracts?.fasilitas || null,
    is_emergency: log.contracts?.contract_type === 'PKS Pendaratan Darurat'
  };
};

exports.calculateHanggarLogDetails = calculateHanggarLogDetails;

exports.getUnbilledHanggarLogs = async (filters = {}) => {
  const where = {
    billing_status: 'Unbilled'
  };

  if (filters.tenant_id) {
    where.tenant_id = Number.parseInt(filters.tenant_id, 10);
  }

  if (filters.start_date || filters.end_date) {
    where.entry_time = {};
    if (filters.start_date) {
      where.entry_time.gte = new Date(filters.start_date);
    }
    if (filters.end_date) {
      const end = new Date(filters.end_date);
      end.setHours(23, 59, 59, 999);
      where.entry_time.lte = end;
    }
  }

  const logs = await prisma.operational_logs.findMany({
    where,
    include: {
      tenants: true,
      contracts: true,
      officer: {
        select: { username: true }
      },
      overnight_items: {
        include: { report: true }
      }
    },
    orderBy: { entry_time: 'desc' }
  });

  const enrichedLogs = await Promise.all(logs.map(log => calculateHanggarLogDetails(log)));
  return enrichedLogs;
};

// OPSI A: Penetapan SKRD Instan Saat Pesawat Check-Out
exports.generateHanggarCheckoutInvoice = async (logId, customRate) => {
  const log = await prisma.operational_logs.findUnique({
    where: { id: Number.parseInt(logId, 10) },
    include: {
      tenants: true,
      contracts: true
    }
  });

  if (!log) throw new Error('Log operasional tidak ditemukan');
  if (log.billing_status === 'Billed') throw new Error('Log pesawat ini sudah memiliki tagihan SKRD');

  const calc = await calculateHanggarLogDetails(log);
  let effectiveRate = calc.rate_per_night;
  if (customRate !== undefined && customRate !== null && customRate !== '') {
    const parsedCustom = Number(customRate);
    if (!Number.isFinite(parsedCustom) || parsedCustom <= 0) {
      const err = new Error('Tarif kustom harus berupa angka positif lebih dari 0');
      err.statusCode = 400;
      throw err;
    }
    effectiveRate = parsedCustom;
  }
  const totalAmount = calc.total_nights * effectiveRate;

  const today = new Date();
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, '0');
  const count = await prisma.invoices.count();
  const seq = String(count + 1).padStart(3, '0');
  const isEmergency = log.contracts?.contract_type === 'PKS Pendaratan Darurat';
  const emergencyPaymentToken = isEmergency ? crypto.randomBytes(24).toString('hex') : null;
  const invoicePrefix = isEmergency ? 'SKRD-EMG' : 'SKRD-HGR';
  const invoiceType = isEmergency ? 'Pendaratan Darurat' : (log.parking_location === 'Apron' ? 'Sewa Apron' : 'Sewa Hanggar');
  const invoiceNumber = `${invoicePrefix}/${year}/${month}/${seq}`;

  // Jatuh tempo standar 30 hari kalender
  const dueDate = new Date();
  dueDate.setDate(dueDate.getDate() + 30);

  const detailItem = {
    ...calc,
    rate_per_night: effectiveRate,
    subtotal: totalAmount,
    exit_time: log.exit_time || new Date(),
    ...(emergencyPaymentToken && { emergency_payment_token: emergencyPaymentToken })
  };

  // Hubungkan ke kontrak payung tenant jika ada
  let contractId = log.contract_id;
  if (!contractId) {
    const activePayung = await prisma.contracts.findFirst({
      where: {
        tenant_id: log.tenant_id,
        contract_type: 'Payung',
        status: { in: ['Aktif', 'Active'] }
      },
      orderBy: { id: 'desc' }
    });
    if (activePayung) contractId = activePayung.id;
  }

  const [newInvoice] = await prisma.$transaction([
    prisma.invoices.create({
      data: {
        invoice_number: invoiceNumber,
        contract_id: contractId,
        tenant_id: log.tenant_id,
        invoice_type: invoiceType,
        amount: totalAmount,
        due_date: dueDate,
        status: 'Unpaid',
        details: [detailItem]
      },
      include: {
        tenants: true,
        contracts: true
      }
    }),
    prisma.operational_logs.update({
      where: { id: log.id },
      data: {
        billing_status: 'Billed',
        amount: totalAmount,
        exit_time: log.exit_time || new Date()
      }
    })
  ]);

  await prisma.operational_logs.update({
    where: { id: log.id },
    data: { invoice_id: newInvoice.id }
  });

  // Kirim email tagihan SKRD khusus untuk pendaratan darurat
  if (isEmergency && emergencyPaymentToken) {
    const fasilitas = typeof log.contracts?.fasilitas === 'string'
      ? JSON.parse(log.contracts.fasilitas)
      : (log.contracts?.fasilitas || {});
    const targetEmail = fasilitas?.pic_email || log.tenants?.email;
    if (targetEmail && !targetEmail.includes('@emergency.bandara-timika.id')) {
      const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
      const paymentLink = `${frontendUrl}/pembayaran-darurat/${emergencyPaymentToken}`;
      try {
        await emailService.sendEmergencyInvoiceEmail({
          to: targetEmail,
          invoice: newInvoice,
          log,
          contract: log.contracts,
          paymentLink
        });
      } catch (mailErr) {
        console.error('Gagal mengirim email SKRD darurat:', mailErr);
      }
    }
  }

  return newInvoice;
};

// OPSI B: Penetapan SKRD Terkonsolidasi / Rekapitulasi Batch Cut-Off Bulanan
exports.generateHanggarPeriodicInvoice = async (payload) => {
  const { tenant_id, log_ids, custom_rates = {} } = payload;
  if (!tenant_id || !Array.isArray(log_ids) || log_ids.length === 0) {
    throw new Error('Tenant ID dan minimal satu armada (log_id) wajib dipilih');
  }

  const tenantIdInt = Number.parseInt(tenant_id, 10);
  const parsedLogIds = log_ids.map(id => Number.parseInt(id, 10));

  const logs = await prisma.operational_logs.findMany({
    where: {
      id: { in: parsedLogIds },
      tenant_id: tenantIdInt,
      billing_status: 'Unbilled'
    },
    include: {
      tenants: true,
      contracts: true
    }
  });

  if (logs.length === 0) {
    throw new Error('Tidak ada armada valid yang berstatus Unbilled untuk ditagihkan');
  }

  const detailsList = [];
  let grandTotal = 0;

  for (const log of logs) {
    const calc = await calculateHanggarLogDetails(log);
    const effectiveRate = custom_rates[log.id] ? Number(custom_rates[log.id]) : calc.rate_per_night;
    const subtotal = calc.total_nights * effectiveRate;
    grandTotal += subtotal;

    detailsList.push({
      ...calc,
      rate_per_night: effectiveRate,
      subtotal
    });
  }

  const today = new Date();
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, '0');
  const count = await prisma.invoices.count();
  const seq = String(count + 1).padStart(3, '0');
  const invoiceNumber = `SKRD-HGR/${year}/${month}/${seq}`;

  // Jatuh tempo standar 30 hari kalender
  const dueDate = new Date();
  dueDate.setDate(dueDate.getDate() + 30);

  // Hubungkan ke kontrak payung aktif jika ada
  const activePayung = await prisma.contracts.findFirst({
    where: {
      tenant_id: tenantIdInt,
      contract_type: 'Payung',
      status: { in: ['Aktif', 'Active'] }
    },
    orderBy: { id: 'desc' }
  });

  const contractId = activePayung ? activePayung.id : (logs[0]?.contract_id || null);

  const [newInvoice] = await prisma.$transaction([
    prisma.invoices.create({
      data: {
        invoice_number: invoiceNumber,
        contract_id: contractId,
        tenant_id: tenantIdInt,
        invoice_type: 'Sewa Hanggar',
        amount: grandTotal,
        due_date: dueDate,
        status: 'Unpaid',
        details: detailsList
      },
      include: {
        tenants: true,
        contracts: true
      }
    }),
    prisma.operational_logs.updateMany({
      where: { id: { in: logs.map(l => l.id) } },
      data: {
        billing_status: 'Billed'
      }
    })
  ]);

  await prisma.operational_logs.updateMany({
    where: { id: { in: logs.map(l => l.id) } },
    data: { invoice_id: newInvoice.id }
  });

  return newInvoice;
};

/**
 * Penerbitan SKRD Denda (Slide 5, 6, 9 PPT)
 * Diterbitkan oleh Dinas ketika SKRD pokok belum dibayar melewati jatuh tempo (>30 hari).
 * Besaran denda: 1% per bulan dari nilai pokok yang tertunggak.
 * Kode Rekening: 4.1.4.01.01 (Pendapatan Denda Retribusi Daerah)
 */
exports.generatePenaltyInvoice = async (principalInvoiceId, dinasUserId, payload = {}) => {
  const principalId = Number.parseInt(principalInvoiceId, 10);
  const principalInvoice = await prisma.invoices.findUnique({
    where: { id: principalId },
    include: {
      tenants: true,
      contracts: true
    }
  });

  if (!principalInvoice) {
    throw new Error('SKRD Pokok tidak ditemukan');
  }

  if (principalInvoice.status === 'Paid') {
    throw new Error('SKRD Pokok ini sudah Lunas, tidak dapat dikenakan SKRD Denda');
  }

  if (principalInvoice.status === 'Cancelled') {
    throw new Error('SKRD Pokok ini telah Dibatalkan');
  }

  // Hitung durasi keterlambatan
  const today = new Date();
  const dueDate = principalInvoice.due_date ? new Date(principalInvoice.due_date) : new Date(principalInvoice.created_at);
  
  // Lewat berapa hari
  const diffTime = today.getTime() - dueDate.getTime();
  const overdueDays = Math.max(0, Math.floor(diffTime / (1000 * 60 * 60 * 24)));

  if (overdueDays <= 0) {
    throw new Error(`SKRD ini belum melewati tanggal jatuh tempo (${dueDate.toLocaleDateString('id-ID')}). SKRD Denda hanya dapat diterbitkan untuk tagihan yang telah lewat jatuh tempo.`);
  }

  // Hitung jumlah bulan keterlambatan (pembulatan ke atas per bulan kalender sesuai PP/Perda Retribusi Daerah)
  const monthsOverdue = Math.max(1, Math.ceil(overdueDays / 30));
  const ratePct = payload.rate_percent_per_month !== undefined && payload.rate_percent_per_month !== ''
    ? Number(payload.rate_percent_per_month)
    : 1; // 1% per bulan
  if (!Number.isFinite(ratePct) || ratePct <= 0) {
    const err = new Error('Persentase denda per bulan harus lebih dari 0');
    err.statusCode = 400;
    throw err;
  }
  const principalAmount = Number(principalInvoice.amount);
  
  // Custom penalty amount or auto 1% per month
  const calculatedPenalty = Math.round(principalAmount * (ratePct / 100) * monthsOverdue);
  let penaltyAmount = calculatedPenalty;
  if (payload.custom_amount !== undefined && payload.custom_amount !== null && payload.custom_amount !== '') {
    const parsedPenalty = Number(payload.custom_amount);
    if (!Number.isFinite(parsedPenalty) || parsedPenalty <= 0) {
      const err = new Error('Nominal denda kustom harus berupa angka positif lebih dari 0');
      err.statusCode = 400;
      throw err;
    }
    penaltyAmount = parsedPenalty;
  }

  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, '0');
  const count = await prisma.invoices.count();
  const seq = String(count + 1).padStart(3, '0');
  const invoiceNumber = `SKRD-DND/${year}/${month}/${seq}`;

  // Jatuh tempo SKRD denda 30 hari kalender
  const penaltyDueDate = new Date();
  penaltyDueDate.setDate(penaltyDueDate.getDate() + 30);

  const referenceNote = payload.notes || `Denda atas keterlambatan pembayaran SKRD Nomor ${principalInvoice.invoice_number} tgl ${dueDate.toLocaleDateString('id-ID')}`;

  const penaltyDetails = {
    type: 'PENALTY_INVOICE',
    principal_invoice_id: principalInvoice.id,
    principal_invoice_number: principalInvoice.invoice_number,
    principal_amount: principalAmount,
    overdue_days: overdueDays,
    months_overdue: monthsOverdue,
    rate_percent_per_month: ratePct,
    reference_note: referenceNote,
    created_by_dinas_id: Number.parseInt(dinasUserId, 10) || null,
    account_code: '4.1.4.01.01'
  };

  const newPenaltyInvoice = await prisma.invoices.create({
    data: {
      invoice_number: invoiceNumber,
      contract_id: principalInvoice.contract_id,
      tenant_id: principalInvoice.tenant_id,
      invoice_type: 'SKRD Denda',
      amount: penaltyAmount,
      penalty_amount: 0,
      due_date: penaltyDueDate,
      status: 'Unpaid',
      details: penaltyDetails
    },
    include: {
      tenants: true,
      contracts: true
    }
  });

  return newPenaltyInvoice;
};

/**
 * Pembatalan SKRD (Slide 6 PPT)
 * Status SKRD diubah menjadi 'Cancelled' dengan catatan alasan pembatalan.
 */
exports.cancelInvoice = async (invoiceId, dinasUserId, reason) => {
  const invId = Number.parseInt(invoiceId, 10);
  const invoice = await prisma.invoices.findUnique({
    where: { id: invId }
  });

  if (!invoice) {
    throw new Error('Tagihan SKRD tidak ditemukan');
  }

  if (invoice.status === 'Paid') {
    throw new Error('SKRD yang sudah Lunas tidak dapat dibatalkan.');
  }

  const existingDetails = typeof invoice.details === 'object' && invoice.details !== null ? invoice.details : {};
  const updatedDetails = {
    ...existingDetails,
    cancellation: {
      reason: reason || 'Pembatalan SKRD oleh Dinas',
      cancelled_at: new Date(),
      cancelled_by_dinas_id: Number.parseInt(dinasUserId, 10) || null
    }
  };

  return await prisma.invoices.update({
    where: { id: invId },
    data: {
      status: 'Cancelled',
      details: updatedDetails
    },
    include: {
      tenants: true,
      contracts: true
    }
  });
};

/**
 * Koreksi & Terbitkan SKRD Pengganti (Slide 6 PPTX)
 * Membatalkan SKRD lama dan otomatis menerbitkan SKRD baru dengan nomor baru,
 * mencatat referensi koreksi secara transparan (Audit Trail).
 */
exports.reissueCorrectedInvoice = async (invoiceId, dinasUserId, payload = {}) => {
  const invId = Number.parseInt(invoiceId, 10);
  const oldInvoice = await prisma.invoices.findUnique({
    where: { id: invId },
    include: {
      tenants: true,
      contracts: true
    }
  });

  if (!oldInvoice) {
    throw new Error('Tagihan SKRD tidak ditemukan');
  }

  if (oldInvoice.status === 'Paid') {
    throw new Error('SKRD yang sudah Lunas tidak dapat dikoreksi/dibatalkan.');
  }

  const reason = payload.reason || 'Koreksi administratif penetapan SKRD';
  let newAmount = Number(oldInvoice.amount);
  if (payload.new_amount !== undefined && payload.new_amount !== null && payload.new_amount !== '') {
    const parsedNewAmount = Number(payload.new_amount);
    if (!Number.isFinite(parsedNewAmount) || parsedNewAmount <= 0) {
      const err = new Error('Nominal SKRD pengganti harus berupa angka positif lebih dari 0');
      err.statusCode = 400;
      throw err;
    }
    newAmount = parsedNewAmount;
  }
  const newDueDate = payload.new_due_date ? new Date(payload.new_due_date) : new Date(oldInvoice.due_date);

  // 1. Batalkan SKRD Lama
  const existingDetails = typeof oldInvoice.details === 'object' && oldInvoice.details !== null ? oldInvoice.details : {};
  const updatedOldDetails = {
    ...existingDetails,
    cancellation: {
      reason: reason,
      cancelled_at: new Date(),
      cancelled_by_dinas_id: Number.parseInt(dinasUserId, 10) || null,
      status: 'CANCELLED_AND_REISSUED'
    }
  };

  await prisma.invoices.update({
    where: { id: invId },
    data: {
      status: 'Cancelled',
      details: updatedOldDetails
    }
  });

  // 2. Generate Nomor SKRD Baru untuk Pengganti (Koreksi)
  const today = new Date();
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, '0');
  const count = await prisma.invoices.count();
  const seq = String(count + 1).padStart(3, '0');
  
  let prefix = 'SKRD-KOR';
  if (oldInvoice.invoice_type === 'SKRD Denda') prefix = 'SKRD-DND-KOR';
  const newInvoiceNumber = `${prefix}/${year}/${month}/${seq}`;

  // 3. Simpan rincian koreksi di details SKRD baru
  const newDetails = {
    ...existingDetails,
    correction: {
      is_corrected_invoice: true,
      corrected_from_invoice_id: oldInvoice.id,
      corrected_from_invoice_number: oldInvoice.invoice_number,
      correction_reason: reason,
      reissued_at: new Date(),
      reissued_by_dinas_id: Number.parseInt(dinasUserId, 10) || null,
      original_amount: Number(oldInvoice.amount)
    }
  };

  const newInvoice = await prisma.invoices.create({
    data: {
      invoice_number: newInvoiceNumber,
      contract_id: oldInvoice.contract_id,
      tenant_id: oldInvoice.tenant_id,
      invoice_type: oldInvoice.invoice_type || 'Sewa Hanggar',
      amount: newAmount,
      penalty_amount: 0,
      due_date: newDueDate,
      status: 'Unpaid',
      details: newDetails
    },
    include: {
      tenants: true,
      contracts: true
    }
  });

  return newInvoice;
};


exports.getEmergencyInvoiceByToken = async (token) => {
  if (!token) throw new Error('Token pembayaran tidak valid');

  const invoices = await prisma.invoices.findMany({
    where: {
      invoice_type: 'Pendaratan Darurat'
    },
    include: {
      contracts: {
        include: {
          assets: true,
          tenants: true
        }
      },
      tenants: true,
      operational_logs: true
    }
  });

  const invoice = invoices.find(inv => {
    const details = typeof inv.details === 'string' ? JSON.parse(inv.details) : (inv.details || []);
    const detailItem = Array.isArray(details) ? details[0] : details;
    return detailItem?.emergency_payment_token === token;
  });

  if (!invoice) {
    throw new Error('Tagihan SKRD Pendaratan Darurat dengan tautan ini tidak ditemukan');
  }

  const details = typeof invoice.details === 'string' ? JSON.parse(invoice.details) : (invoice.details || []);
  const detailItem = Array.isArray(details) ? details[0] : details;

  return {
    ...invoice,
    parsed_details: detailItem,
    bank_account: {
      bank_name: 'Bank BPD Papua (Bank Papua)',
      account_number: '100-01-000000-0',
      account_holder: 'Bendahara Penerimaan Dishub Kab. Mimika'
    }
  };
};

exports.uploadEmergencyPaymentReceipt = async (token, file, body) => {
  if (!token) throw new Error('Token pembayaran tidak valid');
  if (!file) throw new Error('File bukti pembayaran wajib dilampirkan');

  const invoiceData = await exports.getEmergencyInvoiceByToken(token);
  const { payment_method, sender_name, sender_bank, notes } = body;

  const currentDetails = typeof invoiceData.details === 'string' ? JSON.parse(invoiceData.details) : (invoiceData.details || []);
  const detailItem = Array.isArray(currentDetails) ? currentDetails[0] : currentDetails;

  const updatedDetailItem = {
    ...detailItem,
    sender_name: sender_name || '-',
    sender_bank: sender_bank || '-',
    payment_notes: notes || '-'
  };

  const receiptUrl = file.path || (file.filename ? `/uploads/receipts/${file.filename}` : null);

  const updated = await prisma.invoices.update({
    where: { id: invoiceData.id },
    data: {
      status: 'Pending Verification',
      payment_receipt: receiptUrl,
      payment_method: payment_method || 'Transfer Bank',
      payment_date: new Date(),
      details: [updatedDetailItem]
    },
    include: {
      tenants: true,
      contracts: true
    }
  });

  return updated;
};

exports.generateMiniAirportSkrd = async (logId, options = {}) => {
  const parsedLogId = Number.parseInt(logId, 10);
  const log = await prisma.operational_logs.findUnique({
    where: { id: parsedLogId },
    include: {
      tenants: true,
      contracts: true,
      rental_applications: true
    }
  });

  if (!log) throw new Error('Log pendaratan Mini Airport tidak ditemukan');
  if (log.billing_status === 'Billed') throw new Error('Log pendaratan ini sudah diterbitkan SKRD');

  let parsedNotes = {};
  if (typeof log.notes === 'string') {
    try { parsedNotes = JSON.parse(log.notes); } catch (e) { parsedNotes = {}; }
  }

  // Hitung komponen tax terbaru dari master_taxes
  const { calculateMiniAirportTaxes } = require('./miniAirportBillingService');
  const taxCalc = await calculateMiniAirportTaxes({
    aircraft_type_id: parsedNotes.aircraft_type_id || null,
    aircraft_type_name: parsedNotes.aircraft_type || '',
    passengers_count: parsedNotes.passengers_count || 1,
    is_overnight: log.is_overnight,
    overnight_nights: parsedNotes.overnight_nights || (log.is_overnight ? 1 : 0)
  });

  const today = new Date();
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, '0');
  const count = await prisma.invoices.count();
  const seq = String(count + 1).padStart(3, '0');
  const invoiceNumber = `SKRD-MAP/${year}/${month}/${seq}`;

  // Jatuh tempo standar 30 hari kalender
  const dueDate = new Date();
  dueDate.setDate(dueDate.getDate() + 30);

  // Hubungkan ke kontrak payung aktif milik tenant jika belum ada
  let contractId = log.contract_id || log.rental_applications?.contract_id;
  if (!contractId) {
    const activeMiniPayung = await prisma.contracts.findFirst({
      where: {
        tenant_id: log.tenant_id,
        contract_type: 'PKS Payung Mini Airport',
        status: { in: ['Aktif', 'Active'] }
      },
      orderBy: { id: 'desc' }
    });
    if (activeMiniPayung) {
      contractId = activeMiniPayung.id;
    } else {
      const activePayung = await prisma.contracts.findFirst({
        where: {
          tenant_id: log.tenant_id,
          contract_type: { in: ['Payung', 'PKS Payung Mozes Kilangin'] },
          status: { in: ['Aktif', 'Active'] }
        },
        orderBy: { id: 'desc' }
      });
      if (activePayung) contractId = activePayung.id;
    }
  }

  const invoiceDetails = {
    service_type: 'Mini Airport',
    log_id: log.id,
    application_id: log.application_id,
    application_number: log.rental_applications?.application_number || parsedNotes.application_number || '-',
    airport_name: parsedNotes.airport_name || 'Mini Airport Perintis',
    airport_code: parsedNotes.airport_code || '-',
    airport_location: parsedNotes.airport_location || 'Papua Tengah',
    registration_number: log.registration_number,
    aircraft_type: parsedNotes.aircraft_type || 'Pesawat Perintis',
    allocated_stand: parsedNotes.allocated_stand || log.parking_location || 'STAND 01',
    entry_time: log.entry_time,
    exit_time: log.exit_time || today,
    passengers_count: parsedNotes.passengers_count || 1,
    is_overnight: log.is_overnight,
    overnight_nights: parsedNotes.overnight_nights || (log.is_overnight ? 1 : 0),
    taxes: taxCalc.taxes,
    total_amount: taxCalc.totalAmount,
    issued_by: options.issued_by || 'Dinas Perhubungan Papua Tengah'
  };

  const [newInvoice] = await prisma.$transaction([
    prisma.invoices.create({
      data: {
        invoice_number: invoiceNumber,
        contract_id: contractId,
        tenant_id: log.tenant_id,
        invoice_type: 'Mini Airport',
        amount: taxCalc.totalAmount,
        due_date: dueDate,
        status: 'Unpaid',
        details: invoiceDetails
      },
      include: {
        tenants: true,
        contracts: true
      }
    }),
    prisma.operational_logs.update({
      where: { id: log.id },
      data: {
        billing_status: 'Billed',
        amount: taxCalc.totalAmount,
        exit_time: log.exit_time || today
      }
    })
  ]);

  await prisma.operational_logs.update({
    where: { id: log.id },
    data: { invoice_id: newInvoice.id }
  });

  return newInvoice;
};

exports.checkPublicInvoice = async (query) => {
  if (!query || typeof query !== 'string' || !query.trim()) {
    throw new Error('Nomor SKRD atau Kode Invoice wajib diisi.');
  }

  const cleanQuery = query.trim();

  // Search by exact or partial invoice_number, or tenant company name
  const invoices = await prisma.invoices.findMany({
    where: {
      OR: [
        { invoice_number: { contains: cleanQuery, mode: 'insensitive' } },
        { tenants: { nama_perusahaan: { contains: cleanQuery, mode: 'insensitive' } } }
      ]
    },
    include: {
      tenants: {
        select: {
          id: true,
          nama_perusahaan: true,
          tenant_id_str: true
        }
      },
      contracts: {
        select: {
          id: true,
          contract_number: true,
          jenis_pemanfaatan: true,
          assets: {
            select: {
              nama_aset: true,
              kode_aset: true,
              lokasi: true
            }
          }
        }
      }
    },
    orderBy: {
      id: 'desc'
    },
    take: 5
  });

  if (!invoices || invoices.length === 0) {
    return null;
  }

  const target = invoices[0];

  // Parse details if available
  let parsedDetails = null;
  try {
    parsedDetails = typeof target.details === 'string' ? JSON.parse(target.details) : target.details;
    if (Array.isArray(parsedDetails) && parsedDetails.length > 0) {
      parsedDetails = parsedDetails[0];
    }
  } catch (e) {
    parsedDetails = null;
  }

  const rawStatus = (target.status || '').toLowerCase();
  const isPaid = rawStatus === 'paid' || rawStatus === 'lunas' || rawStatus === 'verified';
  const isEmergency = (target.invoice_type || '').toLowerCase().includes('darurat') || target.invoice_type === 'Pendaratan Darurat';

  let statusUi = 'UNPAID';
  if (isPaid) {
    statusUi = 'PAID';
  } else if (isEmergency) {
    statusUi = 'EMERGENCY';
  }

  let layanan = target.invoice_type || 'Retribusi Jasa Kebandarudaraan';
  if (target.contracts?.jenis_pemanfaatan) {
    layanan = target.contracts.jenis_pemanfaatan;
  } else if (target.contracts?.assets?.nama_aset) {
    layanan = `${target.invoice_type} - ${target.contracts.assets.nama_aset}`;
  } else if (parsedDetails?.alasan) {
    layanan = parsedDetails.alasan;
  } else if (parsedDetails?.registration_number) {
    layanan = `${target.invoice_type} (${parsedDetails.registration_number})`;
  }

  // Virtual Account Bank Papua (format: 9388 + 4 digit tenant + 8 digit invoice)
  const tenantPad = String(target.tenant_id || 1).padStart(4, '0');
  const invPad = String(target.id || 1).padStart(8, '0');
  const noVa = `9388 ${tenantPad} ${invPad.slice(0, 4)} ${invPad.slice(4)}`;

  const tglTerbit = target.created_at
    ? new Date(target.created_at).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' })
    : '-';

  const jatuhTempo = target.due_date
    ? new Date(target.due_date).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' })
    : '-';

  const tglLunas = target.payment_date
    ? new Date(target.payment_date).toLocaleDateString('id-ID', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      }) + ' WIT'
    : (isPaid ? 'Tervalidasi Kas Daerah' : undefined);

  const ntb = isPaid
    ? (target.payment_receipt && typeof target.payment_receipt === 'string' && target.payment_receipt.startsWith('BP-TRX')
        ? target.payment_receipt
        : `BP-TRX-${new Date(target.payment_date || target.updated_at || Date.now()).toISOString().slice(0, 10).replace(/-/g, '')}-${String(target.id).padStart(4, '0')}`)
    : undefined;

  let keterangan = 'Menunggu pembayaran via Virtual Account Bank Papua (Kasda Kab. Mimika).';
  if (isPaid) {
    keterangan = 'Tagihan telah lunas tervalidasi ke Kas Daerah (Kasda) Kab. Mimika.';
  } else if (isEmergency) {
    keterangan = 'Tagihan pendaratan darurat. Dapat dibayar langsung via QRIS / Virtual Account Kasda.';
  }

  const skrdNo = target.invoice_number;
  const invoiceNo = skrdNo.startsWith('SKRD') ? skrdNo.replace('SKRD', 'INV') : `INV/${skrdNo}`;

  return {
    id: target.id,
    status: statusUi,
    skrdNo,
    invoiceNo,
    wajibRetribusi: target.tenants?.nama_perusahaan || 'Mitra Bandara Mozes Kilangin',
    layanan,
    tglTerbit,
    jatuhTempo: isPaid ? undefined : jatuhTempo,
    tglLunas: isPaid ? tglLunas : undefined,
    totalTagihan: Number(target.amount) + Number(target.penalty_amount || 0),
    noVa,
    ntb,
    tokenDarurat: parsedDetails?.emergency_payment_token || (isEmergency ? `emg-token-${target.id}-safe` : undefined),
    keterangan,
    totalMatches: invoices.length
  };
};

exports.scanReceipt = async (id) => {
  const invoiceId = Number.parseInt(id, 10);
  const invoice = await prisma.invoices.findUnique({
    where: { id: invoiceId },
    include: {
      invoice_payments: {
        orderBy: { created_at: 'desc' },
        take: 1
      }
    }
  });

  if (!invoice) throw new Error('Tagihan tidak ditemukan');
  const receiptUrl = invoice.payment_receipt || invoice.invoice_payments?.[0]?.payment_receipt;
  if (!receiptUrl) throw new Error('Tidak ada file bukti pembayaran yang dapat dipindai');

  const aiAnalysis = await aiVisionService.analyzePaymentReceipt(receiptUrl);
  let ocrData = null;
  let ocrStatus = 'Pending';

  if (aiAnalysis && aiAnalysis.status === 'Success' && aiAnalysis.data) {
    ocrData = aiAnalysis.data;
    ocrStatus = 'Success';
  } else {
    ocrStatus = aiAnalysis.status || 'Failed';
    ocrData = { notes: aiAnalysis.message };
  }

  const latestPayment = invoice.invoice_payments?.[0];
  if (latestPayment) {
    await prisma.invoice_payments.update({
      where: { id: latestPayment.id },
      data: {
        ocr_status: ocrStatus,
        ocr_data: ocrData,
        notes: ocrData?.notes ? ocrData.notes : latestPayment.notes,
        amount: (ocrData?.amount_detected && Number(ocrData.amount_detected) > 0)
          ? Number(ocrData.amount_detected)
          : latestPayment.amount
      }
    });
  }

  return await prisma.invoices.findUnique({
    where: { id: invoiceId },
    include: {
      invoice_payments: { orderBy: { created_at: 'desc' } },
      tenants: true,
      warnings: true
    }
  });
};


