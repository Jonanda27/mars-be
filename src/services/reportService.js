const prisma = require('../config/db');
const { isApronLocation, isPaidStatus, isUnpaidOrPendingStatus, getWitDateParts } = require('../utils/domainHelpers');
const { filterInvoicesByScope } = require('../utils/adminScope');

const WIT_OFFSET_MS = 9 * 60 * 60 * 1000;
const witStartOfDay = (year, month0, day) => new Date(Date.UTC(year, month0, day, 0, 0, 0, 0) - WIT_OFFSET_MS);
const witEndOfDay = (year, month0, day) => new Date(Date.UTC(year, month0, day, 23, 59, 59, 999) - WIT_OFFSET_MS);

/**
 * Helper to compute date range from period filters (WIT Asia/Jayapura UTC+9)
 */
function resolveDateRange(params) {
  const nowWit = getWitDateParts(new Date());
  const year = Number(params.year) || nowWit.year;
  const periodType = (params.period_type || 'monthly').toLowerCase();

  let startDate;
  let endDate;
  let periodLabel = '';

  const monthNames = [
    'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
  ];

  switch (periodType) {
    case 'monthly': {
      const month = Number(params.month) || (nowWit.month + 1); // 1-12
      startDate = witStartOfDay(year, month - 1, 1);
      endDate = witEndOfDay(year, month, 0);
      periodLabel = `Bulan ${monthNames[month - 1]} ${year}`;
      break;
    }
    case 'quarterly': {
      const quarter = Number(params.quarter) || Math.ceil((nowWit.month + 1) / 3); // 1-4
      const startMonth = (quarter - 1) * 3;
      const endMonth = startMonth + 2;
      startDate = witStartOfDay(year, startMonth, 1);
      endDate = witEndOfDay(year, endMonth + 1, 0);
      const romanQuarters = ['I', 'II', 'III', 'IV'];
      periodLabel = `Triwulan ${romanQuarters[quarter - 1]} Tahun ${year} (${monthNames[startMonth]} - ${monthNames[endMonth]})`;
      break;
    }
    case 'semester': {
      const semester = Number(params.semester) || ((nowWit.month + 1) <= 6 ? 1 : 2); // 1-2
      const startMonth = semester === 1 ? 0 : 6;
      const endMonth = semester === 1 ? 5 : 11;
      startDate = witStartOfDay(year, startMonth, 1);
      endDate = witEndOfDay(year, endMonth + 1, 0);
      periodLabel = `Semester ${semester === 1 ? 'I' : 'II'} Tahun ${year} (${monthNames[startMonth]} - ${monthNames[endMonth]})`;
      break;
    }
    case 'annual': {
      startDate = witStartOfDay(year, 0, 1);
      endDate = witEndOfDay(year, 11, 31);
      periodLabel = `Tahun Anggaran ${year}`;
      break;
    }
    case 'custom':
    default: {
      if (params.start_date && params.end_date) {
        startDate = getWitDateParts(params.start_date).startOfDayUtc;
        endDate = getWitDateParts(params.end_date).endOfDayUtc;
        periodLabel = `Periode ${startDate.toLocaleDateString('id-ID', { timeZone: 'Asia/Jayapura' })} s/d ${endDate.toLocaleDateString('id-ID', { timeZone: 'Asia/Jayapura' })}`;
      } else {
        // Default to current month
        const m = nowWit.month;
        startDate = witStartOfDay(year, m, 1);
        endDate = witEndOfDay(year, m + 1, 0);
        periodLabel = `Bulan ${monthNames[m]} ${year}`;
      }
      break;
    }
  }

  return { startDate, endDate, periodLabel, year };
}

/**
 * Mengklasifikasikan kode rekening dan nama kategori untuk setiap SKRD
 */
function classifyInvoice(inv) {
  const isDenda = Boolean(
    inv.invoice_type === 'SKRD Denda' ||
    inv.invoice_number?.includes('DND') ||
    inv.details?.type === 'PENALTY_INVOICE'
  );

  if (isDenda) {
    return {
      account_code: '4.1.4.01.01',
      account_name: 'Pendapatan Denda Retribusi Daerah',
      service_category: 'DENDA'
    };
  }

  const isRuangan = Boolean(
    inv.invoice_type === 'Sewa Ruangan' ||
    inv.contracts?.jenis_pemanfaatan?.toLowerCase().includes('ruang') ||
    inv.contracts?.assets?.jenis_aset?.toLowerCase().includes('ruang') ||
    inv.contracts?.contract_number?.includes('PKS-RG')
  );

  if (isRuangan) {
    return {
      account_code: '4.1.2.02.01',
      account_name: 'Retribusi Sewa Ruangan & Lahan Terminal',
      service_category: 'RUANGAN'
    };
  }

  // Identifikasi apakah pemakaian ini spesifik untuk Apron
  const invType = (inv.invoice_type || '').toLowerCase();
  const invNum = (inv.invoice_number || '').toUpperCase();
  const assetJenis = (inv.contracts?.assets?.jenis_aset || '').toLowerCase();
  const assetNama = (inv.contracts?.assets?.nama_aset || '').toLowerCase();

  let hasApronLog = false;
  let hasHanggarLog = false;
  if (Array.isArray(inv.operational_logs) && inv.operational_logs.length > 0) {
    hasApronLog = inv.operational_logs.some(l => (l.parking_location || '').toLowerCase().includes('apron'));
    hasHanggarLog = inv.operational_logs.some(l => (l.parking_location || '').toLowerCase().includes('hanggar'));
  }

  let detailsHasApron = false;
  let detailsHasHanggar = false;
  if (inv.details) {
    if (Array.isArray(inv.details)) {
      for (const item of inv.details) {
        const itemStr = JSON.stringify(item).toLowerCase();
        if (itemStr.includes('trf-apron') || itemStr.includes('parkir apron') || item.parking_location === 'Apron' || (item.parking_location || '').toLowerCase().includes('apron')) {
          detailsHasApron = true;
        }
        if (itemStr.includes('trf-hgr') || itemStr.includes('hanggar') || (item.parking_location || '').toLowerCase().includes('hanggar')) {
          detailsHasHanggar = true;
        }
      }
    } else {
      const dStr = JSON.stringify(inv.details).toLowerCase();
      if (dStr.includes('trf-apron') || dStr.includes('parkir apron') || dStr.includes('"apron"')) {
        detailsHasApron = true;
      }
      if (dStr.includes('trf-hgr') || dStr.includes('"hanggar"')) {
        detailsHasHanggar = true;
      }
    }
  }

  const isApron = Boolean(
    invType.includes('apron') ||
    invNum.includes('APRN') ||
    invNum.includes('APN') ||
    isApronLocation(assetJenis) ||
    (assetNama.includes('apron') && !assetNama.includes('hanggar')) ||
    (hasApronLog && !hasHanggarLog) ||
    (detailsHasApron && !detailsHasHanggar)
  );

  if (isApron) {
    return {
      account_code: '4.1.2.02.03',
      account_name: 'Retribusi Sewa Apron Pesawat',
      service_category: 'APRON'
    };
  }

  return {
    account_code: '4.1.2.02.02',
    account_name: 'Retribusi Sewa Hanggar Pesawat',
    service_category: 'HANGGAR'
  };
}

/**
 * Menghasilkan Laporan Rekapitulasi Realisasi Penerimaan Retribusi Daerah (Slide 6 & 7 PPT)
 */
exports.getRetributionReport = async (queryParams, user = null) => {
  const { startDate, endDate, periodLabel, year } = resolveDateRange(queryParams);

  // Ambil semua invoice yang relevan:
  // 1. Yang dibayar pada periode ini (payment_date between startDate & endDate)
  // 2. Yang diterbitkan pada periode ini (created_at between startDate & endDate)
  // 3. Yang memiliki cicilan terverifikasi pada periode ini (Partially Paid)
  // 4. Piutang aktif yang terbit s.d. endDate (belum lunas dari periode berjalan maupun sebelumnya)
  const invoices = await prisma.invoices.findMany({
    where: {
      OR: [
        {
          payment_date: {
            gte: startDate,
            lte: endDate
          }
        },
        {
          created_at: {
            gte: startDate,
            lte: endDate
          }
        },
        {
          invoice_payments: {
            some: {
              status: 'Verified',
              verified_at: {
                gte: startDate,
                lte: endDate
              }
            }
          }
        },
        {
          created_at: { lte: endDate },
          status: { in: ['Unpaid', 'Overdue', 'Partially Paid', 'Pending Verification'] }
        }
      ]
    },
    include: {
      tenants: true,
      contracts: {
        include: {
          assets: true
        }
      },
      operational_logs: true,
      invoice_payments: {
        where: { status: 'Verified' }
      }
    },
    orderBy: {
      created_at: 'desc'
    }
  });

  // Terapkan scope filtering berdasarkan peran admin (Hanggar, Apron, Ruangan, Mini Airport, Global)
  const scopedInvoices = filterInvoicesByScope(invoices, user);

  // Filter optional: service_type, tenant_id, status
  const filteredInvoices = scopedInvoices.filter((inv) => {
    const classification = classifyInvoice(inv);

    // Filter service_type: 'ALL' | 'HANGGAR' | 'RUANGAN' | 'DENDA'
    if (queryParams.service_type && queryParams.service_type !== 'ALL') {
      if (classification.service_category !== queryParams.service_type) {
        return false;
      }
    }

    // Filter tenant_id
    if (queryParams.tenant_id && queryParams.tenant_id !== 'ALL') {
      if (Number(inv.tenant_id) !== Number(queryParams.tenant_id)) {
        return false;
      }
    }

    // Filter status (selaras dengan dropdown UI: ALL, PAID, UNPAID, CANCELLED)
    if (queryParams.status && queryParams.status !== 'ALL') {
      const targetStatus = queryParams.status.trim().toUpperCase();
      if (targetStatus === 'PAID') {
        if (!isPaidStatus(inv.status)) return false;
      } else if (targetStatus === 'UNPAID') {
        if (!isUnpaidOrPendingStatus(inv.status)) return false;
      } else if (targetStatus === 'CANCELLED') {
        if (!['cancelled', 'dibatalkan'].includes((inv.status || '').trim().toLowerCase())) return false;
      } else if ((inv.status || '').toLowerCase() !== queryParams.status.toLowerCase()) {
        return false;
      }
    }

    return true;
  });

  // Struktur Akumulator untuk Rekapitulasi Kode Rekening
  const accountSummaryMap = {
    '4.1.2.02.01': {
      account_code: '4.1.2.02.01',
      account_name: 'Retribusi Sewa Ruangan & Lahan Terminal',
      realisasi_pokok: 0,
      realisasi_denda: 0,
      total_realisasi: 0,
      piutang_menunggak: 0,
      total_ketetapan_terbit: 0,
      jumlah_skrd_lunas: 0,
      jumlah_skrd_piutang: 0,
      jumlah_skrd_batal: 0
    },
    '4.1.2.02.02': {
      account_code: '4.1.2.02.02',
      account_name: 'Retribusi Sewa Hanggar Pesawat',
      realisasi_pokok: 0,
      realisasi_denda: 0,
      total_realisasi: 0,
      piutang_menunggak: 0,
      total_ketetapan_terbit: 0,
      jumlah_skrd_lunas: 0,
      jumlah_skrd_piutang: 0,
      jumlah_skrd_batal: 0
    },
    '4.1.2.02.03': {
      account_code: '4.1.2.02.03',
      account_name: 'Retribusi Sewa Apron Pesawat',
      realisasi_pokok: 0,
      realisasi_denda: 0,
      total_realisasi: 0,
      piutang_menunggak: 0,
      total_ketetapan_terbit: 0,
      jumlah_skrd_lunas: 0,
      jumlah_skrd_piutang: 0,
      jumlah_skrd_batal: 0
    },
    '4.1.4.01.01': {
      account_code: '4.1.4.01.01',
      account_name: 'Pendapatan Denda Retribusi Daerah',
      realisasi_pokok: 0,
      realisasi_denda: 0,
      total_realisasi: 0,
      piutang_menunggak: 0,
      total_ketetapan_terbit: 0,
      jumlah_skrd_lunas: 0,
      jumlah_skrd_piutang: 0,
      jumlah_skrd_batal: 0
    }
  };

  let grandTotalRealisasi = 0;
  let grandTotalPiutang = 0;
  let grandTotalKetetapan = 0;
  let grandTotalDenda = 0;

  const invoiceList = filteredInvoices.map((inv) => {
    const classification = classifyInvoice(inv);
    const amount = Number(inv.amount || 0);
    const penaltyAmount = Number(inv.penalty_amount || 0);
    const totalAmount = amount + penaltyAmount;

    const isPaid = isPaidStatus(inv.status);
    const isPartiallyPaid = (inv.status || '').trim().toLowerCase() === 'partially paid';
    const isCancelled = ['cancelled', 'dibatalkan'].includes((inv.status || '').trim().toLowerCase());
    const isUnpaid = isUnpaidOrPendingStatus(inv.status);

    // Apakah pelunasan terjadi di periode laporan?
    const isPaidInPeriod = isPaid && inv.payment_date && (
      new Date(inv.payment_date) >= startDate && new Date(inv.payment_date) <= endDate
    );

    // Hitung cicilan terverifikasi di periode ini (termasuk saat status sedang Pending Verification untuk cicilan berikutnya)
    let partialPaidInPeriod = 0;
    if (!isPaid && !isCancelled && (isPartiallyPaid || Number(inv.paid_amount || 0) > 0 || (inv.invoice_payments || []).length > 0)) {
      const paymentsInPeriod = (inv.invoice_payments || []).filter((p) => {
        const dt = p.verified_at || p.payment_date || p.created_at;
        return dt && new Date(dt) >= startDate && new Date(dt) <= endDate;
      });
      if (paymentsInPeriod.length > 0) {
        partialPaidInPeriod = paymentsInPeriod.reduce((sum, p) => sum + Number(p.amount || 0), 0);
      } else if (Number(inv.paid_amount || 0) > 0 && inv.created_at && new Date(inv.created_at) >= startDate && new Date(inv.created_at) <= endDate) {
        partialPaidInPeriod = Number(inv.paid_amount || 0);
      }
    }

    // Apakah ketetapan diterbitkan di periode laporan?
    const isCreatedInPeriod = inv.created_at && (
      new Date(inv.created_at) >= startDate && new Date(inv.created_at) <= endDate
    );

    const acc = accountSummaryMap[classification.account_code];

    if (isPaidInPeriod && acc) {
      if (classification.account_code === '4.1.4.01.01') {
        // SKRD Denda murni
        acc.realisasi_denda += amount;
        acc.total_realisasi += amount;
        grandTotalDenda += amount;
        grandTotalRealisasi += amount;
      } else {
        acc.realisasi_pokok += amount;
        acc.total_realisasi += amount;
        grandTotalRealisasi += totalAmount;
        if (penaltyAmount > 0) {
          grandTotalDenda += penaltyAmount;
          // Catat komponen denda hanya di akun Denda agar total breakdown tidak double-count
          accountSummaryMap['4.1.4.01.01'].realisasi_denda += penaltyAmount;
          accountSummaryMap['4.1.4.01.01'].total_realisasi += penaltyAmount;
        }
      }
      acc.jumlah_skrd_lunas += 1;
    } else if (partialPaidInPeriod > 0 && acc) {
      if (classification.account_code === '4.1.4.01.01') {
        acc.realisasi_denda += partialPaidInPeriod;
        acc.total_realisasi += partialPaidInPeriod;
        grandTotalDenda += partialPaidInPeriod;
      } else {
        acc.realisasi_pokok += partialPaidInPeriod;
        acc.total_realisasi += partialPaidInPeriod;
      }
      grandTotalRealisasi += partialPaidInPeriod;
    }

    if (isCreatedInPeriod) {
      if (!isCancelled) {
        if (acc) acc.total_ketetapan_terbit += totalAmount;
        grandTotalKetetapan += totalAmount;
      } else {
        if (acc) acc.jumlah_skrd_batal += 1;
      }
    }

    if (!isCancelled && isUnpaid) {
      const unpaidNet = Math.max(0, totalAmount - Number(inv.paid_amount || 0));
      if (unpaidNet > 0) {
        if (acc) {
          acc.piutang_menunggak += unpaidNet;
          acc.jumlah_skrd_piutang += 1;
        }
        grandTotalPiutang += unpaidNet;
      }
    }

    return {
      id: inv.id,
      invoice_number: inv.invoice_number,
      account_code: classification.account_code,
      account_name: classification.account_name,
      service_category: classification.service_category,
      tenant_name: inv.tenants?.nama_perusahaan || 'Tenant Umum',
      contract_number: inv.contracts?.contract_number || null,
      asset_name: inv.contracts?.assets?.nama_aset || (
        classification.service_category === 'APRON' ? 'Apron Mozes Kilangin' :
        classification.service_category === 'HANGGAR' ? 'Hanggar Mozes Kilangin' :
        classification.service_category === 'DENDA' ? 'Sanksi Denda Keterlambatan' :
        'Sewa Ruangan'
      ),
      amount,
      penalty_amount: penaltyAmount,
      total_amount: totalAmount,
      status: inv.status,
      created_at: inv.created_at,
      due_date: inv.due_date,
      payment_date: inv.payment_date,
      payment_method: inv.payment_method,
      payment_receipt: inv.payment_receipt,
      details: inv.details
    };
  });

  const accountBreakdown = Object.values(accountSummaryMap);

  return {
    meta: {
      period_type: queryParams.period_type || 'monthly',
      period_label: periodLabel,
      start_date: startDate,
      end_date: endDate,
      generated_at: new Date(),
      year
    },
    summary: {
      total_realisasi_kas_masuk: grandTotalRealisasi,
      total_piutang_menunggak: grandTotalPiutang,
      total_ketetapan_terbit: grandTotalKetetapan,
      total_denda_terkumpul: grandTotalDenda,
      total_skrd_count: invoiceList.length
    },
    account_breakdown: accountBreakdown,
    invoices: invoiceList
  };
};
