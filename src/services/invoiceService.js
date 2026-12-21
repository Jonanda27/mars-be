const prisma = require('../config/db');
const crypto = require('crypto');
const emailService = require('./emailService');
const aiVisionService = require('./aiVisionService');
const { filterInvoicesByScope } = require('../utils/adminScope');
const { getNextSequenceValue, padSeq } = require('../utils/sequenceGenerator');
const { getWitDateParts, OFFICIAL_BANK_ACCOUNT, isPayungContract } = require('../utils/domainHelpers');

const safeJsonParse = (raw, fallback = []) => {
  if (typeof raw !== 'string') return raw ?? fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
};

const generateNextInvoiceNumber = async (prefix, date = new Date(), txClient = null) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const seqVal = await getNextSequenceValue('invoices', txClient);
  return `${prefix}/${year}/${month}/${padSeq(seqVal)}`;
};

/**
 * Menerbitkan invoice dan mengklaim operational_logs secara atomik di dalam 1 interactive transaction.
 * Mencegah double-billing (409 Conflict) serta memastikan invoice_id selalu terisi atomik.
 */
const createInvoiceAndClaimLogs = async ({
  logIds,
  numberPrefix,
  numberDate = new Date(),
  invoiceData,
  include,
  extraLogData = {}
}) => {
  const ids = Array.isArray(logIds) ? logIds : [logIds];
  return await prisma.$transaction(async (tx) => {
    const claimed = await tx.operational_logs.updateMany({
      where: {
        id: { in: ids },
        billing_status: 'Unbilled'
      },
      data: {
        billing_status: 'Billed',
        ...extraLogData
      }
    });

    if (claimed.count !== ids.length) {
      const err = new Error('Sebagian atau seluruh log operasional sudah ditagihkan oleh proses lain.');
      err.statusCode = 409;
      throw err;
    }

    const invoiceNumber = await generateNextInvoiceNumber(numberPrefix, numberDate, tx);
    const createdInvoice = await tx.invoices.create({
      data: {
        ...invoiceData,
        invoice_number: invoiceNumber
      },
      ...(include ? { include } : {})
    });

    await tx.operational_logs.updateMany({
      where: { id: { in: ids } },
      data: { invoice_id: createdInvoice.id }
    });

    return createdInvoice;
  });
};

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

  // For periodic, just ensure we don't generate multiple invoices on the EXACT same day (WIT) for the same contract
  const todayWitStart = getWitDateParts(new Date()).startOfDayUtc;
  return await prisma.invoices.findFirst({
    where: { 
      contract_id: contract.id,
      created_at: { gte: todayWitStart }
    }
  });
};

const isPaidStatus = (status) => ['paid', 'lunas'].includes((status || '').trim().toLowerCase());

const createRoomRentalUpfrontInvoice = async (contract, year, month, today = new Date()) => {
  let calculatedAmount = Number(contract.total_amount) || 0;
  if (contract.deposit_jaminan) {
    calculatedAmount += Number(contract.deposit_jaminan);
  }

  const invoiceNumber = await generateNextInvoiceNumber('SKRD', today);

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

const createMonthlyInvoices = async (contract, year, month, today = new Date()) => {
  let calculatedAmount = Number(contract.total_amount) || 0;
  const start = new Date(contract.start_date);
  const end = new Date(contract.end_date);
  let months = (end.getFullYear() - start.getFullYear()) * 12 + (end.getMonth() - start.getMonth());
  if (end.getDate() > start.getDate()) {
    months += 1;
  }
  months = Math.max(1, months);
  calculatedAmount /= months;

  const invoicesToCreate = [];
  const invType = contract.jenis_pemanfaatan?.includes('Ruangan') || contract.contract_number?.includes('PKS-RG') 
    ? 'Sewa Ruangan' 
    : 'Sewa Hanggar';

  for (let i = 0; i < months; i++) {
    // Calculate due date for the i-th month without day-31 month overflow
    const targetYear = start.getFullYear();
    const targetMonth = start.getMonth() + i;
    const daysInTargetMonth = new Date(targetYear, targetMonth + 1, 0).getDate();
    const dueDate = new Date(targetYear, targetMonth, Math.min(start.getDate(), daysInTargetMonth));
    dueDate.setDate(dueDate.getDate() + 14); // 14 days after start of that month

    // Invoice number (atomik per invoice)
    const invNumber = await generateNextInvoiceNumber('SKRD', today);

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

const createSingleInvoice = async (contract, year, month, isPeriodic, today = new Date()) => {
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

  const invoiceNumber = await generateNextInvoiceNumber('SKRD', today);
  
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
  const contractTypeLower = (contract.contract_type || '').toLowerCase();
  const assetKindLower = (contract.assets?.jenis_aset || '').toLowerCase();
  const assetCatLower = (contract.assets?.kategori || '').toLowerCase();
  const isPayung = contractTypeLower.includes('payung');
  const isEmergency = contractTypeLower.includes('darurat');
  const isAviationAsset = assetKindLower.includes('hanggar') || assetKindLower.includes('apron');
  const isRuangan = !isPayung && !isEmergency && !isAviationAsset && Boolean(
    assetKindLower.includes('ruang') ||
    assetCatLower.includes('ruang') ||
    contractTypeLower.includes('ruang') ||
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
  if (['paid', 'lunas', 'cancelled', 'dibatalkan', 'pending verification'].includes(invStatus)) {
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
  const detectedAmount = ocrData?.amount_detected && Number(ocrData.amount_detected) > 0 && Number(ocrData.amount_detected) <= remainingDue
    ? Number(ocrData.amount_detected)
    : null;

  let paymentAmount = remainingDue;
  if (amount !== null && amount !== undefined && amount !== '') {
    const parsed = Number(amount);
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > remainingDue) {
      const err = new Error(`Nominal setoran tidak valid atau melebihi sisa kewajiban (${remainingDue}).`);
      err.statusCode = 400;
      throw err;
    }
    paymentAmount = parsed;
  } else if (detectedAmount) {
    paymentAmount = detectedAmount;
  }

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
  if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
    const err = new Error('ID tagihan tidak valid');
    err.statusCode = 400;
    throw err;
  }

  let explicitAmount = null;
  if (payload.amount_paid !== undefined && payload.amount_paid !== null && payload.amount_paid !== '') {
    const parsedAmount = Number(payload.amount_paid);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      const err = new Error('Nominal pembayaran harus berupa angka positif lebih dari 0');
      err.statusCode = 400;
      throw err;
    }
    explicitAmount = parsedAmount;
  }

  return await prisma.$transaction(async (tx) => {
    const invoice = await tx.invoices.findUnique({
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
      const err = new Error('Tagihan tidak ditemukan');
      err.statusCode = 404;
      throw err;
    }

    const invStatus = (invoice.status || '').toLowerCase();
    if (['paid', 'lunas', 'cancelled', 'dibatalkan'].includes(invStatus)) {
      const err = new Error(`Pembayaran tidak dapat diverifikasi untuk tagihan berstatus ${invoice.status}`);
      err.statusCode = 400;
      throw err;
    }

    const pendingPayment = invoice.invoice_payments?.[0];
    const oldPaidCents = Math.round(Number(invoice.paid_amount || 0) * 100);
    const totalObligationCents = Math.round((Number(invoice.amount) + Number(invoice.penalty_amount || 0)) * 100);
    const remainingBeforeCents = Math.max(0, totalObligationCents - oldPaidCents);

    if (remainingBeforeCents <= 0) {
      const err = new Error('Tagihan ini tidak memiliki sisa kewajiban yang perlu diverifikasi.');
      err.statusCode = 400;
      throw err;
    }

    const paymentAmountCents = explicitAmount !== null
      ? Math.round(explicitAmount * 100)
      : (pendingPayment ? Math.round(Number(pendingPayment.amount) * 100) : remainingBeforeCents);

    if (paymentAmountCents <= 0) {
      const err = new Error('Nominal pembayaran harus lebih dari 0');
      err.statusCode = 400;
      throw err;
    }

    if (paymentAmountCents > remainingBeforeCents) {
      const err = new Error(
        `Nominal pembayaran (Rp${(paymentAmountCents / 100).toLocaleString('id-ID')}) melebihi sisa kewajiban tagihan (Rp${(remainingBeforeCents / 100).toLocaleString('id-ID')}).`
      );
      err.statusCode = 400;
      throw err;
    }

    const paymentAmount = paymentAmountCents / 100;
    const newPaidAmountCents = oldPaidCents + paymentAmountCents;
    const remainingObligationCents = Math.max(0, totalObligationCents - newPaidAmountCents);
    const newPaidAmount = newPaidAmountCents / 100;
    const remainingObligation = remainingObligationCents / 100;

    // Tentukan status akhir invoice sesuai Perbup Mimika 25/2024:
    const isFullyPaid = remainingObligationCents <= 0;
    const newStatus = isFullyPaid ? 'Paid' : 'Partially Paid';

    // Kunci atomik pada payment Pending atau pada baris invoice agar tidak double-counting saat concurrent
    if (pendingPayment) {
      const claimed = await tx.invoice_payments.updateMany({
        where: { id: pendingPayment.id, status: 'Pending' },
        data: {
          amount: paymentAmount,
          status: 'Verified',
          verified_by_id: verifierId ? Number(verifierId) : null,
          verified_at: new Date(),
          notes: payload.notes || pendingPayment.notes
        }
      });
      if (claimed.count === 0) {
        const err = new Error('Pembayaran ini sudah diverifikasi oleh petugas lain.');
        err.statusCode = 409;
        throw err;
      }

      await tx.invoices.update({
        where: { id: invoiceId },
        data: {
          status: newStatus,
          paid_amount: newPaidAmount,
          payment_date: new Date(),
          payment_method: payload.payment_method || invoice.payment_method
        }
      });
    } else {
      const claimedInvoice = await tx.invoices.updateMany({
        where: {
          id: invoiceId,
          status: invoice.status,
          paid_amount: invoice.paid_amount
        },
        data: {
          status: newStatus,
          paid_amount: newPaidAmount,
          payment_date: new Date(),
          payment_method: payload.payment_method || invoice.payment_method
        }
      });
      if (claimedInvoice.count === 0) {
        const err = new Error('Status tagihan berubah saat verifikasi. Silakan muat ulang dan coba lagi.');
        err.statusCode = 409;
        throw err;
      }

      await tx.invoice_payments.create({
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

    if (isFullyPaid) {
      // 1. Tandai seluruh surat peringatan / STRD terkait invoice ini menjadi Resolved / Lunas
      await tx.warnings.updateMany({
        where: { invoice_id: invoiceId },
        data: { status: 'Resolved' }
      });

      // 2. Jika tenant sudah tidak memiliki tunggakan/STRD aktif lain, pulihkan status pembayaran
      const remainingOverdue = await tx.invoices.count({
        where: {
          tenant_id: invoice.tenant_id,
          status: { in: ['Unpaid', 'Overdue', 'Partially Paid', 'Pending Verification'] },
          id: { not: invoiceId }
        }
      });
      if (remainingOverdue === 0) {
        await tx.tenants.update({
          where: { id: invoice.tenant_id },
          data: { status_pembayaran: 'Current' }
        });
      }

      // 3. Activate contract when paid (jika terikat kontrak PKS dan belum terminal)
      if (invoice.contract_id) {
        const existingContract = await tx.contracts.findUnique({
          where: { id: invoice.contract_id },
          include: { rental_applications: true }
        });

        const terminalContractStatuses = ['Expired', 'Expiring', 'Terminated', 'Dibatalkan', 'Rejected', 'Ditolak', 'Selesai'];
        const shouldActivateContract = existingContract &&
          !terminalContractStatuses.includes(existingContract.status) &&
          ['Menunggu Pembayaran', 'Waiting Payment'].includes(existingContract.status);

        if (existingContract) {
          let updatedContract = existingContract;
          if (shouldActivateContract) {
            updatedContract = await tx.contracts.update({
              where: { id: invoice.contract_id },
              data: { status: 'Aktif' },
              include: { rental_applications: true }
            });
          }

          const linkedApps = Array.isArray(updatedContract.rental_applications)
            ? updatedContract.rental_applications
            : [];

          const isPayung = (updatedContract.contract_type || '').toLowerCase().includes('payung');
          const invoiceDetailsObj = typeof invoice.details === 'string'
            ? (() => { try { return JSON.parse(invoice.details); } catch { return {}; } })()
            : (invoice.details || {});
          const targetAppId = invoiceDetailsObj?.application_id ? Number.parseInt(invoiceDetailsObj.application_id, 10) : null;

          // Link aircrafts to the asset only for target application (or non-Payung contracts)
          const relevantApps = targetAppId
            ? linkedApps.filter((a) => a.id === targetAppId)
            : (isPayung ? [] : linkedApps);

          const aircraftIds = relevantApps
            .flatMap((app) => (Array.isArray(app.specific_needs?.aircraft_ids) ? app.specific_needs.aircraft_ids : []))
            .map((aid) => Number.parseInt(aid, 10))
            .filter(Number.isFinite);

          if (aircraftIds.length > 0 && updatedContract.asset_id) {
            await tx.aircrafts.updateMany({
              where: {
                id: { in: aircraftIds },
                tenant_id: invoice.tenant_id
              },
              data: {
                asset_id: updatedContract.asset_id,
                status: 'In Use'
              }
            });
          }

          // Sinkronisasi hanya aplikasi yang memang menunggu pembayaran/aktivasi akhir (bukan app lain di Kontrak Payung)
          const activatableAppStatuses = ['Menunggu Pembayaran', 'Disetujui', 'Signed'];
          const appIdsToActivate = relevantApps
            .filter((app) => activatableAppStatuses.includes(app.status))
            .map((app) => app.id);

          if (appIdsToActivate.length > 0) {
            await tx.rental_applications.updateMany({
              where: { id: { in: appIdsToActivate } },
              data: { status: 'Aktif' }
            });
          }
        }
      }
    } else {
      // JIKA SISA / KURANG DIBAYAR (PARTIALLY PAID / SISA TAGIHAN STRD):
      // 1. Status pembayaran tenant tetap 'Restricted' (pembatasan hak pemanfaatan aset / layanan)
      await tx.tenants.update({
        where: { id: invoice.tenant_id },
        data: { status_pembayaran: 'Restricted' }
      });

      // 2. Update pesan catatan pada STRD warning terkait mutasi pembayaran
      const strdWarning = invoice.warnings?.find(w => (w.type || '').toUpperCase().includes('STRD'));
      if (strdWarning) {
        await tx.warnings.update({
          where: { id: strdWarning.id },
          data: {
            message: `STRD No. ${strdWarning.warning_number}: Telah diterima setoran sebagian sebesar Rp${paymentAmount.toLocaleString('id-ID')}. Sisa retribusi terutang kurang dibayar sebesar Rp${remainingObligation.toLocaleString('id-ID')}. Sanksi bunga administrasi 1% per bulan tetap berjalan pada sisa kewajiban.`
          }
        });
      }
    }

    return await tx.invoices.findUnique({
      where: { id: invoiceId },
      include: {
        invoice_payments: {
          orderBy: { created_at: 'desc' }
        },
        warnings: true,
        contracts: true,
        tenants: true
      }
    });
  });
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
      contracts: {
        include: {
          assets: { include: { master_tariffs: true } }
        }
      },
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
  let overstayAmount = 0;

  if (contract && !isPayungContract(contract.contract_type) && Number(contract.tarif_satuan || 0) > 0) {
    let dailyRate = 0;
    if (contract.periode_pembayaran === 'Bulanan') {
      dailyRate = Number(contract.tarif_satuan) / 30;
    } else if (contract.periode_pembayaran === 'Tahunan') {
      dailyRate = Number(contract.tarif_satuan) / 365;
    } else {
      dailyRate = Number(contract.tarif_satuan);
    }
    overstayAmount = dailyRate * log.overstay_days * Number(contract.luas || 1);
  } else {
    let aircraftRate = 0;
    if (log.registration_number) {
      const aircraft = await prisma.aircrafts.findUnique({
        where: { registration_number: log.registration_number },
        include: { aircraft_types: { include: { master_tariffs: true } } }
      });
      aircraftRate = Number(aircraft?.aircraft_types?.master_tariffs?.tarif || 0);
    }
    let logAssetRate = 0;
    if (!aircraftRate && log.asset_id) {
      const logAsset = await prisma.assets.findUnique({
        where: { id: Number(log.asset_id) },
        include: { master_tariffs: true }
      });
      logAssetRate = Number(logAsset?.master_tariffs?.tarif || 0);
    }
    const fallbackRate = aircraftRate || Number(contract?.assets?.master_tariffs?.tarif || 0) || logAssetRate;
    overstayAmount = fallbackRate * Number(log.overstay_days || 0);
  }

  if (overstayAmount <= 0) {
    throw new Error('Tarif overstay untuk log/kontrak ini belum tersedia atau bernilai 0');
  }

  const today = new Date();
  const dueDate = new Date();
  dueDate.setDate(dueDate.getDate() + 14);

  return await createInvoiceAndClaimLogs({
    logIds: [log.id],
    numberPrefix: 'SKRD-OVS',
    numberDate: today,
    invoiceData: {
      contract_id: contract?.id || null,
      tenant_id: log.tenant_id,
      amount: overstayAmount,
      invoice_type: 'SKRD Overstay',
      due_date: dueDate,
      status: 'Unpaid'
    }
  });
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

  // Hitung durasi inap real berdasarkan selisih tanggal kalender WIT (Asia/Jayapura)
  const entryWit = getWitDateParts(new Date(log.entry_time));
  const exitWit = getWitDateParts(log.exit_time ? new Date(log.exit_time) : new Date());

  const entryMidnight = Date.UTC(entryWit.year, entryWit.month, entryWit.day);
  const exitMidnight = Date.UTC(exitWit.year, exitWit.month, exitWit.day);
  const calendarDays = Math.max(0, Math.round((exitMidnight - entryMidnight) / (1000 * 60 * 60 * 24)));

  // Setiap pesawat yang sudah check-in (termasuk checkout < 1 jam di hari yang sama) dihitung minimal 1 malam.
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

  if ((log.parking_location || '').toLowerCase().includes('apron')) {
    const apronTariff = await prisma.master_tariffs.findFirst({
      where: { jenis_layanan: 'Sewa Apron', status: 'Active' }
    });
    if (apronTariff) {
      ratePerNight = Number(apronTariff.tarif);
      tariffCode = apronTariff.kode_tarif;
      aircraftTypeStr = 'Parkir Apron';
    } else {
      ratePerNight = 2000000;
      tariffCode = 'TRF-APRON-ALL';
      aircraftTypeStr = 'Parkir Apron';
    }
  } else if (aircraft?.aircraft_types?.master_tariffs && aircraft.aircraft_types.master_tariffs.length > 0) {
    const mt = aircraft.aircraft_types.master_tariffs[0];
    ratePerNight = Number(mt.tarif);
    tariffCode = mt.kode_tarif;
    aircraftTypeStr = mt.objek || aircraftTypeStr;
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
      where.entry_time.lte = getWitDateParts(filters.end_date).endOfDayUtc;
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
  const isEmergency = log.contracts?.contract_type === 'PKS Pendaratan Darurat';
  if (!isEmergency && totalAmount <= 0) {
    const err = new Error('Nominal tagihan harus lebih dari Rp 0 untuk menerbitkan e-SKRD.');
    err.statusCode = 400;
    throw err;
  }
  const emergencyPaymentToken = isEmergency ? crypto.randomBytes(24).toString('hex') : null;
  const invoicePrefix = isEmergency ? 'SKRD-EMG' : 'SKRD-HGR';
  const invoiceType = isEmergency
    ? 'Pendaratan Darurat'
    : ((log.parking_location || '').toLowerCase().includes('apron') ? 'Sewa Apron' : 'Sewa Hanggar');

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
        contract_type: { contains: 'Payung', mode: 'insensitive' },
        status: { in: ['Aktif', 'Active'] }
      },
      orderBy: { id: 'desc' }
    });
    if (activePayung) contractId = activePayung.id;
  }

  const effectiveExitTime = log.exit_time || new Date();
  const newInvoice = await createInvoiceAndClaimLogs({
    logIds: [log.id],
    numberPrefix: invoicePrefix,
    numberDate: today,
    invoiceData: {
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
    },
    extraLogData: {
      amount: totalAmount,
      exit_time: effectiveExitTime
    }
  });

  // Kirim email tagihan SKRD khusus untuk pendaratan darurat
  if (isEmergency && emergencyPaymentToken) {
    const fasilitas = safeJsonParse(log.contracts?.fasilitas, {});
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
    const hasCustomRate = custom_rates[log.id] !== undefined && custom_rates[log.id] !== null && custom_rates[log.id] !== '';
    let effectiveRate = calc.rate_per_night;
    if (hasCustomRate) {
      const parsedRate = Number(custom_rates[log.id]);
      if (!Number.isFinite(parsedRate) || parsedRate <= 0) {
        const err = new Error(`Tarif kustom untuk log ${log.registration_number || log.id} harus berupa angka lebih dari 0`);
        err.statusCode = 400;
        throw err;
      }
      effectiveRate = parsedRate;
    }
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

  const hasHanggar = logs.some(l => (l.parking_location || '').toLowerCase().includes('hanggar'));
  const hasApron = logs.some(l => (l.parking_location || '').toLowerCase().includes('apron'));
  const resolvedInvoiceType = hasHanggar && hasApron
    ? 'Sewa Hanggar & Apron'
    : (hasApron && !hasHanggar ? 'Sewa Apron' : 'Sewa Hanggar');

  // Jatuh tempo standar 30 hari kalender
  const dueDate = new Date();
  dueDate.setDate(dueDate.getDate() + 30);

  // Hubungkan ke kontrak payung aktif jika ada
  const activePayung = await prisma.contracts.findFirst({
    where: {
      tenant_id: tenantIdInt,
      contract_type: { contains: 'Payung', mode: 'insensitive' },
      status: { in: ['Aktif', 'Active'] }
    },
    orderBy: { id: 'desc' }
  });

  const contractId = activePayung ? activePayung.id : (logs[0]?.contract_id || null);

  return await createInvoiceAndClaimLogs({
    logIds: logs.map((l) => l.id),
    numberPrefix: 'SKRD-HGR',
    numberDate: today,
    invoiceData: {
      contract_id: contractId,
      tenant_id: tenantIdInt,
      invoice_type: resolvedInvoiceType,
      amount: grandTotal,
      due_date: dueDate,
      status: 'Unpaid',
      details: detailsList
    },
    include: {
      tenants: true,
      contracts: true
    }
  });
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

  if (isPaidStatus(principalInvoice.status)) {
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
    throw new Error(`SKRD ini belum melewati tanggal jatuh tempo (${dueDate.toLocaleDateString('id-ID', { timeZone: 'Asia/Jayapura' })}). SKRD Denda hanya dapat diterbitkan untuk tagihan yang telah lewat jatuh tempo.`);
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
  const principalAmount = Math.max(0, Number(principalInvoice.amount || 0) - Number(principalInvoice.paid_amount || 0));
  if (principalAmount <= 0) {
    const err = new Error('Pokok tagihan sudah terbayar penuh, tidak dapat dikenakan SKRD Denda');
    err.statusCode = 400;
    throw err;
  }
  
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
  const invoiceNumber = await generateNextInvoiceNumber('SKRD-DND', today);

  // Jatuh tempo SKRD denda 30 hari kalender
  const penaltyDueDate = new Date();
  penaltyDueDate.setDate(penaltyDueDate.getDate() + 30);

  const referenceNote = payload.notes || `Denda atas keterlambatan pembayaran SKRD Nomor ${principalInvoice.invoice_number} tgl ${dueDate.toLocaleDateString('id-ID', { timeZone: 'Asia/Jayapura' })}`;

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
const normalizeInvoiceDetailsObject = (rawDetails) => {
  if (Array.isArray(rawDetails)) {
    return { items: rawDetails };
  }
  if (typeof rawDetails === 'object' && rawDetails !== null) {
    return { ...rawDetails };
  }
  return {};
};

exports.cancelInvoice = async (invoiceId, dinasUserId, reason) => {
  const invId = Number.parseInt(invoiceId, 10);
  const invoice = await prisma.invoices.findUnique({
    where: { id: invId }
  });

  if (!invoice) {
    throw new Error('Tagihan SKRD tidak ditemukan');
  }

  if (isPaidStatus(invoice.status)) {
    throw new Error('SKRD yang sudah Lunas tidak dapat dibatalkan.');
  }

  if (invoice.status === 'Cancelled') {
    throw new Error('SKRD ini sudah berstatus Dibatalkan.');
  }

  const existingDetails = normalizeInvoiceDetailsObject(invoice.details);
  const updatedDetails = {
    ...existingDetails,
    cancellation: {
      reason: reason || 'Pembatalan SKRD oleh Dinas',
      cancelled_at: new Date(),
      cancelled_by_dinas_id: Number.parseInt(dinasUserId, 10) || null
    }
  };

  return await prisma.$transaction(async (tx) => {
    const cancelledInvoice = await tx.invoices.update({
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

    // Kembalikan log operasional yang terikat invoice ini agar dapat ditagihkan ulang
    await tx.operational_logs.updateMany({
      where: { invoice_id: invId },
      data: {
        billing_status: 'Unbilled',
        invoice_id: null
      }
    });

    return cancelledInvoice;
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

  if (isPaidStatus(oldInvoice.status)) {
    throw new Error('SKRD yang sudah Lunas tidak dapat dikoreksi/dibatalkan.');
  }

  if (oldInvoice.status === 'Partially Paid' || oldInvoice.status === 'Pending Verification' || Number(oldInvoice.paid_amount || 0) > 0) {
    const err = new Error(`SKRD berstatus "${oldInvoice.status}" yang sudah memiliki riwayat pembayaran/verifikasi tidak dapat diterbitkan ulang.`);
    err.statusCode = 400;
    throw err;
  }

  if (oldInvoice.status === 'Cancelled') {
    throw new Error('SKRD yang sudah dibatalkan tidak dapat diterbitkan ulang.');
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
  const newDueDate = payload.new_due_date
    ? new Date(payload.new_due_date)
    : (oldInvoice.due_date ? new Date(oldInvoice.due_date) : new Date(Date.now() + 14 * 86400000));

  const existingDetails = normalizeInvoiceDetailsObject(oldInvoice.details);
  const updatedOldDetails = {
    ...existingDetails,
    cancellation: {
      reason: reason,
      cancelled_at: new Date(),
      cancelled_by_dinas_id: Number.parseInt(dinasUserId, 10) || null,
      status: 'CANCELLED_AND_REISSUED'
    }
  };

  return await prisma.$transaction(async (tx) => {
    // 1. Batalkan SKRD Lama
    await tx.invoices.update({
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
    let prefix = 'SKRD-KOR';
    if (oldInvoice.invoice_type === 'SKRD Denda') prefix = 'SKRD-DND-KOR';
    const newInvoiceNumber = await generateNextInvoiceNumber(prefix, today, tx);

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

    const newInvoice = await tx.invoices.create({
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

    // 4. Pindahkan referensi log operasional ke SKRD pengganti
    await tx.operational_logs.updateMany({
      where: { invoice_id: invId },
      data: { invoice_id: newInvoice.id }
    });

    return newInvoice;
  });
};


const extractDetailItem = (rawDetails) => {
  const parsed = safeJsonParse(rawDetails, []);
  return Array.isArray(parsed) ? (parsed[0] || {}) : (parsed || {});
};

exports.getEmergencyInvoiceByToken = async (token) => {
  if (!token || typeof token !== 'string') {
    const err = new Error('Token pembayaran tidak valid');
    err.statusCode = 400;
    throw err;
  }

  const invoices = await prisma.invoices.findMany({
    where: {
      invoice_type: 'Pendaratan Darurat'
    },
    select: {
      id: true,
      invoice_number: true,
      invoice_type: true,
      status: true,
      amount: true,
      penalty_amount: true,
      paid_amount: true,
      due_date: true,
      payment_date: true,
      payment_method: true,
      details: true,
      tenants: {
        select: {
          nama_perusahaan: true,
          pic: true
        }
      },
      contracts: {
        select: {
          contract_number: true,
          assets: {
            select: {
              jenis_aset: true,
              nama_aset: true
            }
          }
        }
      }
    }
  });

  const invoice = invoices.find((inv) => {
    const detailItem = extractDetailItem(inv.details);
    return detailItem?.emergency_payment_token === token;
  });

  if (!invoice) {
    const err = new Error('Tagihan SKRD Pendaratan Darurat dengan tautan ini tidak ditemukan');
    err.statusCode = 404;
    throw err;
  }

  const detailItem = extractDetailItem(invoice.details);
  const { emergency_payment_token: _hiddenToken, ...safeDetailItem } = detailItem;

  return {
    id: invoice.id,
    invoice_number: invoice.invoice_number,
    invoice_type: invoice.invoice_type,
    status: invoice.status,
    amount: invoice.amount,
    penalty_amount: invoice.penalty_amount,
    paid_amount: invoice.paid_amount,
    due_date: invoice.due_date,
    payment_date: invoice.payment_date,
    payment_method: invoice.payment_method,
    tenants: invoice.tenants,
    contracts: invoice.contracts,
    parsed_details: safeDetailItem,
    bank_account: { ...OFFICIAL_BANK_ACCOUNT }
  };
};

exports.uploadEmergencyPaymentReceipt = async (token, file, body = {}) => {
  if (!token || typeof token !== 'string') {
    const err = new Error('Token pembayaran tidak valid');
    err.statusCode = 400;
    throw err;
  }
  if (!file) {
    const err = new Error('File bukti pembayaran wajib dilampirkan');
    err.statusCode = 400;
    throw err;
  }

  const invoiceSummary = await exports.getEmergencyInvoiceByToken(token);
  const statusLower = (invoiceSummary.status || '').toLowerCase();
  if (['paid', 'lunas', 'cancelled', 'dibatalkan', 'pending verification'].includes(statusLower)) {
    const err = new Error(`Bukti pembayaran tidak dapat diunggah karena tagihan sudah berstatus "${invoiceSummary.status}".`);
    err.statusCode = 400;
    throw err;
  }

  const existingInvoice = await prisma.invoices.findUnique({
    where: { id: invoiceSummary.id },
    select: { id: true, tenant_id: true, amount: true, penalty_amount: true, paid_amount: true, details: true }
  });
  if (!existingInvoice) {
    const err = new Error('Tagihan tidak ditemukan');
    err.statusCode = 404;
    throw err;
  }

  const { payment_method, sender_name, sender_bank, notes } = body;
  const detailItem = extractDetailItem(existingInvoice.details);
  const updatedDetailItem = {
    ...detailItem,
    sender_name: sender_name || '-',
    sender_bank: sender_bank || '-',
    payment_notes: notes || '-'
  };

  const receiptUrl = file.path || (file.filename ? `/uploads/receipts/${file.filename}` : null);
  const remainingAmount = Math.max(
    0,
    Number(existingInvoice.amount) + Number(existingInvoice.penalty_amount || 0) - Number(existingInvoice.paid_amount || 0)
  );

  return await prisma.$transaction(async (tx) => {
    await tx.invoice_payments.create({
      data: {
        invoice_id: existingInvoice.id,
        amount: remainingAmount,
        payment_method: payment_method || 'Transfer Bank',
        payment_receipt: receiptUrl,
        notes: notes || `Pembayaran Darurat via ${sender_bank || '-'} (${sender_name || '-'})`,
        status: 'Pending'
      }
    });

    return await tx.invoices.update({
      where: { id: existingInvoice.id },
      data: {
        status: 'Pending Verification',
        payment_receipt: receiptUrl,
        payment_method: payment_method || 'Transfer Bank',
        payment_date: new Date(),
        details: [updatedDetailItem]
      },
      select: {
        id: true,
        invoice_number: true,
        status: true,
        payment_date: true,
        payment_method: true,
        tenants: { select: { nama_perusahaan: true } }
      }
    });
  });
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
    ? new Date(target.created_at).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Jayapura' })
    : '-';

  const jatuhTempo = target.due_date
    ? new Date(target.due_date).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Jayapura' })
    : '-';

  const tglLunas = target.payment_date
    ? new Date(target.payment_date).toLocaleDateString('id-ID', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Asia/Jayapura'
      }) + ' WIT'
    : (isPaid ? 'Tervalidasi Kas Daerah' : undefined);

  const ntbDateKey = getWitDateParts(target.payment_date || target.updated_at || new Date()).dateKey.replace(/-/g, '');
  const ntb = isPaid
    ? (target.payment_receipt && typeof target.payment_receipt === 'string' && target.payment_receipt.startsWith('BP-TRX')
        ? target.payment_receipt
        : `BP-TRX-${ntbDateKey}-${String(target.id).padStart(4, '0')}`)
    : undefined;

  let keterangan = 'Menunggu pembayaran transfer ke Rekening Bank Papua (Kasda Kab. Mimika).';
  if (isPaid) {
    keterangan = 'Tagihan telah lunas tervalidasi ke Kas Daerah (Kasda) Kab. Mimika.';
  } else if (isEmergency) {
    keterangan = 'Tagihan pendaratan darurat. Dapat dibayar langsung via transfer ke Rekening Bank Papua & unggah bukti setor.';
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
    const maxPlausibleAmount = (Number(invoice.amount || 0) + Number(invoice.penalty_amount || 0)) * 2;
    const detectedAmount = Number(ocrData?.amount_detected);
    const isValidDetected =
      Number.isFinite(detectedAmount) &&
      detectedAmount > 0 &&
      (maxPlausibleAmount <= 0 || detectedAmount <= maxPlausibleAmount);

    await prisma.invoice_payments.update({
      where: { id: latestPayment.id },
      data: {
        ocr_status: ocrStatus,
        ocr_data: ocrData,
        notes: ocrData?.notes ? ocrData.notes : latestPayment.notes,
        amount: isValidDetected ? detectedAmount : latestPayment.amount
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


