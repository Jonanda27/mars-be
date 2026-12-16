const prisma = require('../config/db');
const emailService = require('./emailService');
const pushNotificationService = require('./pushNotificationService');
const { safeJsonParse, getWitDateParts, parseWitDateTime } = require('../utils/domainHelpers');
const { getNextSequenceValue, padSeq } = require('../utils/sequenceGenerator');

// Helper: Generate Schedule Number: SCH/YYYY/MM/XXXX (WIT, atomik anti-P2002)
const generateScheduleNumber = async () => {
  const wit = getWitDateParts(new Date());
  const year = wit.year;
  const month = String(wit.month + 1).padStart(2, '0');
  const seqVal = await getNextSequenceValue('flight_schedules');
  return `SCH/${year}/${month}/${padSeq(seqVal, 4)}`;
};

/**
 * 1. Pengajuan Jadwal Pemakaian Hanggar oleh Tenant (Sewaktu-waktu)
 * Syarat Mutlak: Tenant wajib memiliki Kontrak Payung aktif dan belum Expired.
 * Armada wajib dipilih dari armada resmi yang terdaftar di bawah naungan tenant.
 */
exports.createSchedule = async (tenantId, payload, fileUrl) => {
  const parsedTenantId = Number.parseInt(tenantId, 10);

  // 1. Validasi Kontrak Payung Aktif & Belum Expired
  let activePayung = await prisma.contracts.findFirst({
    where: {
      tenant_id: parsedTenantId,
      OR: [
        { contract_type: 'PKS Payung Mozes Kilangin' },
        { contract_type: 'Payung' },
        { contract_number: { contains: 'MOZES', mode: 'insensitive' } }
      ],
      status: { in: ['Aktif', 'Active'] }
    },
    include: {
      assets: true,
      rental_applications: {
        where: { application_type: { in: ['Sewa Hanggar', 'Sewa Apron', 'Hybrid', 'Sewa Hybrid'] } },
        orderBy: { id: 'desc' }
      }
    },
    orderBy: { id: 'desc' }
  });

  if (!activePayung) {
    activePayung = await prisma.contracts.findFirst({
      where: {
        tenant_id: parsedTenantId,
        OR: [
          { contract_type: { contains: 'Payung', mode: 'insensitive' } },
          { contract_number: { contains: 'PAYUNG', mode: 'insensitive' } }
        ],
        status: { in: ['Aktif', 'Active'] }
      },
      include: {
        assets: true,
        rental_applications: {
          where: { application_type: { in: ['Sewa Hanggar', 'Sewa Apron', 'Hybrid', 'Sewa Hybrid'] } },
          orderBy: { id: 'desc' }
        }
      },
      orderBy: { id: 'desc' }
    });
  }

  if (!activePayung) {
    throw new Error('Anda belum memiliki Kontrak Payung (PKS Induk) yang aktif. Silakan ajukan Kontrak Payung terlebih dahulu.');
  }

  const today = getWitDateParts(new Date()).startOfDayUtc;
  if (activePayung.end_date && getWitDateParts(activePayung.end_date).startOfDayUtc < today) {
    throw new Error(`Masa berlaku Kontrak Payung Anda telah berakhir pada ${new Date(activePayung.end_date).toLocaleDateString('id-ID', { timeZone: 'Asia/Jayapura' })}. Silakan lakukan perpanjangan Kontrak Payung terlebih dahulu.`);
  }

  // 2. Validasi Armada Pesawat
  if (!payload.aircraft_id && !payload.registration_number) {
    throw new Error('Pilih armada pesawat terdaftar milik maskapai Anda');
  }

  let selectedAircraft = null;
  if (payload.aircraft_id) {
    selectedAircraft = await prisma.aircrafts.findFirst({
      where: {
        id: Number.parseInt(payload.aircraft_id, 10),
        tenant_id: parsedTenantId
      },
      include: {
        aircraft_types: true
      }
    });

    if (!selectedAircraft) {
      throw new Error('Armada pesawat yang dipilih tidak terdaftar di bawah naungan akun maskapai Anda');
    }
  }

  const regNumber = selectedAircraft ? selectedAircraft.registration_number : payload.registration_number.toUpperCase().trim();
  const aircraftType = selectedAircraft?.aircraft_types?.jenis_pesawat || payload.aircraft_type || 'Standar';

  // 2b. Validasi Ketersediaan Armada:
  // Armada yang sudah membuat pengajuan (Menunggu Verifikasi), sudah diverifikasi (Disetujui),
  // atau sudah di-check in (sedang berada di hanggar/apron) TIDAK BISA mengajukan jadwal baru
  // sampai armada tersebut telah di-checkout.

  // 1) Cek apakah armada sedang aktif terparkir (checked-in di operational_logs dan belum checkout)
  const activeLog = await prisma.operational_logs.findFirst({
    where: {
      registration_number: regNumber,
      exit_time: null
    }
  });

  if (activeLog) {
    throw new Error(
      `Armada ${regNumber} saat ini masih aktif berada di dalam ${activeLog.parking_location || 'Hanggar'} (sudah Check-In) dan belum melakukan Check-Out. Pengajuan jadwal baru hanya dapat dilakukan setelah armada melakukan Check-Out.`
    );
  }

  // 2) Cek apakah armada sedang memiliki pengajuan jadwal yang aktif (Menunggu Verifikasi, Disetujui, atau Checked-In)
  const activeSchedule = await prisma.flight_schedules.findFirst({
    where: {
      registration_number: regNumber,
      status: {
        in: ['Menunggu Verifikasi Petugas', 'Disetujui', 'Checked-In']
      }
    },
    orderBy: { created_at: 'desc' }
  });

  if (activeSchedule) {
    let reasonText = '';
    if (activeSchedule.status === 'Menunggu Verifikasi Petugas') {
      reasonText = `masih memiliki pengajuan jadwal yang sedang menunggu verifikasi petugas (No. Jadwal: ${activeSchedule.schedule_number})`;
    } else if (activeSchedule.status === 'Disetujui') {
      reasonText = `sudah memiliki jadwal yang telah diverifikasi/disetujui dan sedang menunggu kedatangan armada di lokasi (No. Jadwal: ${activeSchedule.schedule_number})`;
    } else {
      reasonText = `sedang dalam status ${activeSchedule.status} (No. Jadwal: ${activeSchedule.schedule_number})`;
    }

    throw new Error(
      `Armada ${regNumber} ${reasonText}. Anda tidak dapat mengajukan jadwal baru untuk armada ini sampai jadwal tersebut selesai dan armada telah di-checkout.`
    );
  }

  // 3. Periode Layanan Sewa Hanggar (Murni dari Tanggal yang Dipilih saat Step Pilih Layanan Permohonan Sewa, BUKAN Masa Kontrak Payung 1 Tahun)
  const arrivalDate = parseWitDateTime(payload.estimated_arrival);
  if (!arrivalDate || isNaN(arrivalDate.getTime())) {
    throw new Error('Format tanggal dan jam estimasi kedatangan tidak valid');
  }

  // Cari rental_application Sewa Hanggar/Apron/Hybrid aktif untuk tenant ini (bukan Mini Airport)
  const MOZES_AVIATION_APPLICATION_TYPES = [
    'Sewa Hanggar',
    'Sewa Apron',
    'Hybrid',
    'Sewa Hybrid',
    'Sewa Hanggar & Apron (Hybrid)',
    'Sewa Hanggar & Apron',
    'Perpanjangan Sewa Hanggar',
    'Perpanjangan Sewa Apron',
    'Perpanjangan Sewa Hybrid'
  ];
  const TERMINAL_APP_STATUSES = ['Selesai', 'Expired', 'Ditolak', 'Rejected', 'Batal', 'Dibatalkan', 'Cancelled'];

  let hanggarApp = null;
  if (payload.rental_application_id) {
    hanggarApp = await prisma.rental_applications.findFirst({
      where: {
        id: Number.parseInt(payload.rental_application_id, 10),
        tenant_id: parsedTenantId,
        application_type: { in: MOZES_AVIATION_APPLICATION_TYPES },
        status: { notIn: TERMINAL_APP_STATUSES }
      },
      include: { assets: true }
    });
    if (!hanggarApp) {
      throw new Error('Permohonan yang dipilih bukan permohonan Sewa Hanggar/Apron Bandara Mozes Kilangin yang aktif');
    }
  }

  if (!hanggarApp) {
    const allTenantHanggarApps = await prisma.rental_applications.findMany({
      where: {
        tenant_id: parsedTenantId,
        application_type: { in: MOZES_AVIATION_APPLICATION_TYPES },
        status: { in: ['Aktif', 'Active', 'Disetujui', 'Approved', 'Signed', 'Draft Kontrak', 'Surat Disetujui'] },
        start_date: { not: null },
        end_date: { not: null }
      },
      include: { assets: true },
      orderBy: { id: 'desc' }
    });

    if (selectedAircraft) {
      hanggarApp = allTenantHanggarApps.find(a => {
        const spec = safeJsonParse(a.specific_needs, {});
        const ids = spec.aircraft_ids || [];
        return ids.map(String).includes(String(selectedAircraft.id));
      });
    }

    if (!hanggarApp && allTenantHanggarApps.length > 0) {
      hanggarApp = allTenantHanggarApps[0];
    }
  }

  if (!hanggarApp || !hanggarApp.start_date || !hanggarApp.end_date) {
    throw new Error('Periode sewa hanggar belum ditentukan pada permohonan sewa. Silakan tentukan periode sewa pada menu Permohonan Sewa terlebih dahulu.');
  }

  const serviceStartDate = hanggarApp.start_date;
  const serviceEndDate = hanggarApp.end_date;

  const serviceStart = getWitDateParts(serviceStartDate).startOfDayUtc;
  const serviceEnd = getWitDateParts(serviceEndDate).endOfDayUtc;

  const startFormatted = serviceStart.toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Jayapura' });
  const endFormatted = serviceEnd.toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Jayapura' });

  if (arrivalDate < serviceStart || arrivalDate > serviceEnd) {
    throw new Error(`Waktu kedatangan wajib berada dalam periode sewa hanggar yang dipilih (${startFormatted} s/d ${endFormatted})`);
  }

  let departureDate = payload.estimated_departure ? parseWitDateTime(payload.estimated_departure) : null;
  let estimatedNights = 1;

  if (departureDate && !isNaN(departureDate.getTime())) {
    if (departureDate < arrivalDate) {
      throw new Error('Waktu estimasi keberangkatan harus setelah waktu kedatangan');
    }

    if (departureDate > serviceEnd) {
      throw new Error(`Waktu keberangkatan melebihi batas akhir periode sewa hanggar (${endFormatted})`);
    }

    const diffTime = Math.abs(departureDate.getTime() - arrivalDate.getTime());
    estimatedNights = Math.max(1, Math.ceil(diffTime / (1000 * 60 * 60 * 24)));
  }

  const scheduleNumber = await generateScheduleNumber();

  const newSchedule = await prisma.flight_schedules.create({
    data: {
      schedule_number: scheduleNumber,
      tenant_id: parsedTenantId,
      contract_id: activePayung.id,
      aircraft_id: selectedAircraft ? selectedAircraft.id : null,
      registration_number: regNumber,
      aircraft_type: aircraftType,
      parking_location: payload.parking_location || (hanggarApp?.assets?.jenis_aset || 'Hanggar'),
      purpose: payload.purpose || 'Inap Reguler / RON',
      estimated_arrival: arrivalDate,
      estimated_departure: departureDate,
      estimated_nights: estimatedNights,
      notes: payload.notes || null,
      flight_plan_url: fileUrl || null,
      status: 'Menunggu Verifikasi Petugas'
    },
    include: {
      aircraft: true,
      contract: true,
      tenant: true
    }
  });

  // Fire-and-forget push notification ke perangkat mobile Petugas Lapangan
  void pushNotificationService.sendPushToRoles(['petugas', 'pengawas_rekap'], {
    title: 'Jadwal Masuk Baru Menunggu Verifikasi',
    body: `${regNumber} (${newSchedule.tenant?.nama_perusahaan || 'Tenant'}) mengajukan masuk ke ${newSchedule.parking_location || 'Apron / Hanggar'}.`,
    channelId: 'mars_operasional',
    data: {
      screen: 'Verifikasi',
      scheduleId: newSchedule.id
    }
  });

  return newSchedule;
};

// 2. Ambil Riwayat Jadwal Milik Tenant
exports.getTenantSchedules = async (tenantId) => {
  return await prisma.flight_schedules.findMany({
    where: { tenant_id: Number.parseInt(tenantId, 10) },
    include: {
      aircraft: true,
      contract: true,
      tenant: {
        select: { nama_perusahaan: true, tenant_id_str: true, email: true, nomor_telepon: true, pic: true }
      },
      verified_by_officer: {
        select: { username: true, role: true }
      }
    },
    orderBy: { created_at: 'desc' }
  });
};

// 3. Ambil Seluruh Jadwal (Khusus Petugas Lapangan Mozes Kilangin & Admin)
exports.getAllSchedules = async (filters = {}) => {
  const where = {};
  if (filters.status) {
    where.status = filters.status;
  }
  if (filters.tenant_id) {
    where.tenant_id = Number.parseInt(filters.tenant_id, 10);
  }
  if (filters.parking_location) {
    where.parking_location = filters.parking_location;
  } else {
    // Pastikan HANYA jadwal pemakaian fasilitas Bandara Mozes Kilangin (Hanggar & Apron)
    // dan tidak memuat jadwal/pendaratan Mini Airport
    where.OR = [
      { parking_location: { contains: 'Hanggar', mode: 'insensitive' } },
      { parking_location: { contains: 'Apron', mode: 'insensitive' } }
    ];
  }

  return await prisma.flight_schedules.findMany({
    where,
    include: {
      tenant: {
        select: { nama_perusahaan: true, tenant_id_str: true, email: true, nomor_telepon: true, pic: true }
      },
      aircraft: true,
      contract: true,
      verified_by_officer: {
        select: { username: true }
      }
    },
    orderBy: { created_at: 'desc' }
  });
};

// 4. Verifikasi Izin Masuk oleh Petugas Lapangan
exports.verifyScheduleByOfficer = async (scheduleId, officerId, data, file) => {
  const sId = Number.parseInt(scheduleId, 10);
  const { status, parking_location, officer_notes } = data;

  if (!['Disetujui', 'Ditolak'].includes(status)) {
    throw new Error('Status verifikasi hanya boleh "Disetujui" atau "Ditolak"');
  }

  const schedule = await prisma.flight_schedules.findUnique({
    where: { id: sId },
    include: { tenant: true }
  });

  if (!schedule) {
    throw new Error('Data pengajuan jadwal tidak ditemukan');
  }

  if (schedule.status !== 'Menunggu Verifikasi Petugas') {
    throw new Error('Jadwal ini sudah diverifikasi sebelumnya dan tidak dapat diubah lagi');
  }

  const updatedSchedule = await prisma.flight_schedules.update({
    where: { id: sId },
    data: {
      status,
      parking_location: parking_location || schedule.parking_location || 'Hanggar',
      officer_notes: officer_notes || null,
      verified_by_officer_id: Number.parseInt(officerId, 10),
      verified_at: new Date()
    },
    include: {
      tenant: {
        include: { users: true }
      },
      aircraft: true,
      verified_by_officer: { select: { username: true } }
    }
  });

  // Jika izin masuk disetujui, kirimkan e-Tiket Izin Masuk ke email resmi tenant
  if (status === 'Disetujui') {
    const tenantEmail = updatedSchedule.tenant?.email || updatedSchedule.tenant?.users?.username;
    if (tenantEmail) {
      const pdfAttachment = file ? {
        filename: `Tiket_Izin_Masuk_${updatedSchedule.schedule_number.replace(/\//g, '_')}_${updatedSchedule.registration_number}.pdf`,
        path: file.path
      } : null;

      emailService.sendHangarEntryPermitEmail({
        to: tenantEmail,
        schedule: updatedSchedule,
        tenant: updatedSchedule.tenant,
        officer: updatedSchedule.verified_by_officer,
        pdfAttachment
      }).catch(err => {
        console.error('Gagal mengirim email tiket izin masuk hanggar:', err);
      });
    }
  }

  return updatedSchedule;
};

// Kirim ulang tiket izin masuk hanggar ke email tenant
exports.resendEntryPermitTicket = async (scheduleId) => {
  const sId = Number.parseInt(scheduleId, 10);
  const schedule = await prisma.flight_schedules.findUnique({
    where: { id: sId },
    include: {
      tenant: {
        include: { users: true }
      },
      aircraft: true,
      verified_by_officer: { select: { username: true } }
    }
  });

  if (!schedule) {
    throw new Error('Data pengajuan jadwal tidak ditemukan');
  }

  if (schedule.status !== 'Disetujui' && schedule.status !== 'Checked-In' && schedule.status !== 'Checked-Out' && schedule.status !== 'Completed' && schedule.status !== 'Selesai') {
    throw new Error('Tiket izin masuk hanya dapat dikirimkan untuk jadwal yang telah disetujui');
  }

  const tenantEmail = schedule.tenant?.email || schedule.tenant?.users?.username;
  if (!tenantEmail) {
    throw new Error('Alamat email resmi tenant tidak ditemukan');
  }

  const result = await emailService.sendHangarEntryPermitEmail({
    to: tenantEmail,
    schedule: schedule,
    tenant: schedule.tenant,
    officer: schedule.verified_by_officer
  });

  if (!result.success) {
    throw new Error(result.error || 'Gagal mengirimkan email tiket');
  }

  return { success: true, email: tenantEmail, message: `Tiket izin masuk berhasil dikirim ke ${tenantEmail}` };
};

// 5. Ambil Daftar Rencana Kedatangan (Disetujui & Siap Check-In)
exports.getTodayExpectedArrivals = async () => {
  return await prisma.flight_schedules.findMany({
    where: {
      status: 'Disetujui',
      OR: [
        { parking_location: { contains: 'Hanggar', mode: 'insensitive' } },
        { parking_location: { contains: 'Apron', mode: 'insensitive' } }
      ]
    },
    include: {
      tenant: {
        select: { nama_perusahaan: true, tenant_id_str: true, email: true, nomor_telepon: true, pic: true }
      },
      aircraft: true,
      contract: true
    },
    orderBy: { estimated_arrival: 'asc' }
  });
};

// 6. Check-In Kedatangan Langsung dari Jadwal yang Disetujui
exports.checkInFromSchedule = async (scheduleId, officerId, payload = {}) => {
  const sId = Number.parseInt(scheduleId, 10);
  const schedule = await prisma.flight_schedules.findUnique({
    where: { id: sId },
    include: { tenant: true, contract: true }
  });

  if (!schedule) {
    throw new Error('Jadwal tidak ditemukan');
  }

  if (schedule.status !== 'Disetujui') {
    throw new Error(`Jadwal berstatus "${schedule.status}". Hanya jadwal yang "Disetujui" yang dapat di-check in.`);
  }

  if (schedule.contract && ['Expired', 'Terminated', 'Rejected', 'Ditolak', 'Dibatalkan', 'Selesai'].includes(schedule.contract.status)) {
    throw new Error(`Kontrak terkait jadwal ini berstatus "${schedule.contract.status}" sehingga tidak dapat di-check in.`);
  }

  // Cari application_id & asset_id terkait agar sinkronisasi Opsi A saat checkout dapat berjalan
  let linkedApplicationId = null;
  let linkedAssetId = null;
  if (schedule.contract_id) {
    const linkedApp = await prisma.rental_applications.findFirst({
      where: {
        contract_id: schedule.contract_id,
        status: { notIn: ['Ditolak', 'Rejected', 'Batal', 'Dibatalkan', 'Cancelled', 'Selesai', 'Expired'] }
      },
      orderBy: { id: 'desc' },
      select: { id: true, asset_id: true }
    });
    linkedApplicationId = linkedApp?.id || null;
    linkedAssetId = linkedApp?.asset_id || null;
  }

  const result = await prisma.$transaction(async (tx) => {
    // 1. Buat log operasional masuk
    const newLog = await tx.operational_logs.create({
      data: {
        registration_number: schedule.registration_number,
        tenant_id: schedule.tenant_id,
        asset_id: linkedAssetId || schedule.contract?.asset_id || null,
        contract_id: schedule.contract_id,
        application_id: linkedApplicationId,
        schedule_id: schedule.id,
        parking_location: payload.parking_location || schedule.parking_location || 'Hanggar',
        entry_time: new Date(),
        officer_id: Number.parseInt(officerId, 10),
        billing_status: 'Unbilled',
        notes: payload.notes || schedule.notes || `Check-In dari Jadwal No. ${schedule.schedule_number}`
      }
    });

    // 2. Update status jadwal menjadi 'Checked-In'
    await tx.flight_schedules.update({
      where: { id: schedule.id },
      data: {
        status: 'Checked-In'
      }
    });

    return newLog;
  });

  return result;
};

// 7. Ambil Tiket Jadwal Publik untuk Akses Langsung (Tanpa Login / WhatsApp Link)
exports.getPublicTicket = async (paramId) => {
  const sId = Number.parseInt(paramId, 10);
  let where = {};
  if (!Number.isNaN(sId) && String(sId) === String(paramId)) {
    where = { id: sId };
  } else {
    where = { schedule_number: paramId };
  }

  return await prisma.flight_schedules.findFirst({
    where,
    include: {
      tenant: {
        select: { nama_perusahaan: true, tenant_id_str: true }
      },
      aircraft: true,
      contract: {
        select: {
          contract_number: true,
          contract_type: true,
          status: true,
          start_date: true,
          end_date: true
        }
      },
      verified_by_officer: {
        select: { username: true, role: true }
      }
    }
  });
};
