const prisma = require('../config/db');
const { getNextSequenceValue, padSeq } = require('../utils/sequenceGenerator');
const {
  safeJsonParse,
  isApronLocation,
  getWitDateParts,
  parseWitDateTime
} = require('../utils/domainHelpers');

exports.emergencyCheckin = async (data) => {
  const {
    contract_id,
    registration_number,
    aircraft_type_id,
    airline_name,
    pic_name,
    pic_phone,
    pic_email,
    parking_location = 'Hanggar',
    asset_id,
    emergency_reason,
    pic_signature,
    evidence_photo,
    officer_id
  } = data;

  let contract = null;
  let tenant = null;
  let aircraft = null;

  // 1. Resolve Asset ID and Parking Location
  let resolvedAssetId = asset_id ? parseInt(asset_id, 10) : null;
  let resolvedLocation = parking_location;

  if (resolvedAssetId) {
    const assetFound = await prisma.assets.findUnique({ where: { id: resolvedAssetId } });
    if (assetFound) {
      resolvedLocation = assetFound.jenis_aset;
    }
  } else {
    const isApronType = isApronLocation(parking_location);
    const asset = await prisma.assets.findFirst({
      where: {
        jenis_aset: { contains: isApronType ? 'Apron' : 'Hanggar', mode: 'insensitive' }
      }
    });
    resolvedAssetId = asset ? asset.id : (isApronType ? 2 : 1);
    resolvedLocation = asset ? asset.jenis_aset : (isApronType ? 'Apron' : 'Hanggar');
  }

  const isApron = isApronLocation(resolvedLocation);
  const assetId = resolvedAssetId;

  // If contract_id is provided, use the emergency contract already validated by Dinas
  if (contract_id) {
    contract = await prisma.contracts.findUnique({
      where: { id: parseInt(contract_id, 10) },
      include: { assets: true, tenants: true }
    });

    if (!contract) throw new Error('Kontrak PKS Darurat tidak ditemukan');
    if (contract.status !== 'Aktif' && contract.status !== 'Active') throw new Error('Kontrak PKS Darurat belum berstatus Aktif');

    tenant = contract.tenants;

    const contractFasilitas = safeJsonParse(contract.fasilitas, {});

    const regNo = (registration_number || contractFasilitas.registration_number || '').trim().toUpperCase();
    if (!regNo) throw new Error('Nomor Registrasi (Tail Number) wajib tersedia');

    const parsedTypeId = aircraft_type_id ? parseInt(aircraft_type_id, 10) : (contractFasilitas.aircraft_type_id ? parseInt(contractFasilitas.aircraft_type_id, 10) : null);

    // Upsert aircraft ke aset penempatan aktual
    aircraft = await prisma.aircrafts.findUnique({
      where: { registration_number: regNo }
    });
    if (aircraft) {
      aircraft = await prisma.aircrafts.update({
        where: { id: aircraft.id },
        data: {
          asset_id: assetId,
          ...(parsedTypeId && { aircraft_type_id: parsedTypeId }),
          status: 'In Use'
        }
      });
    } else {
      aircraft = await prisma.aircrafts.create({
        data: {
          registration_number: regNo,
          aircraft_type_id: parsedTypeId,
          operator: tenant.nama_perusahaan,
          tenant_id: tenant.id,
          asset_id: assetId,
          status: 'In Use'
        }
      });
    }

    // Update fasilitas kontrak darurat & aset aktual dengan hasil pencatatan fisik petugas lapangan
    const updatedFasilitas = {
      ...contractFasilitas,
      registration_number: regNo,
      ...(parsedTypeId && { aircraft_type_id: parsedTypeId }),
      parking_location: isApron ? 'Apron' : 'Hanggar'
    };

    await prisma.contracts.update({
      where: { id: contract.id },
      data: {
        asset_id: assetId,
        fasilitas: updatedFasilitas
      }
    });

    // 2. Create Operational Log linked to this existing Dinas contract
    const today = new Date();
    const finalReason = emergency_reason || contractFasilitas.emergency_reason || 'Pendaratan Darurat';
    const finalPic = pic_name || contractFasilitas.pic_name || tenant?.pic || 'PIC Lapangan';
    const finalPhone = pic_phone || contractFasilitas.pic_phone || tenant?.nomor_telepon || '-';

    const log = await prisma.operational_logs.create({
      data: {
        registration_number: regNo,
        tenant_id: tenant.id,
        asset_id: assetId,
        contract_id: contract.id,
        entry_time: today,
        parking_location: isApron ? 'Apron' : 'Hanggar',
        notes: `[PKS Darurat: ${contract.contract_number}] ${finalReason}. PIC: ${finalPic} (${finalPhone})`,
        evidence_photo,
        officer_id: officer_id ? parseInt(officer_id, 10) : 1,
        billing_status: 'Unbilled'
      },
      include: {
        tenants: true,
        contracts: {
          include: {
            assets: true,
            tenants: true
          }
        },
        officer: { select: { username: true } }
      }
    });

    return {
      log,
      contract,
      tenant,
      aircraft
    };
  }

  // Fallback: If no contract_id provided (legacy direct flow)
  const regNo = (registration_number || '').trim().toUpperCase();
  if (!regNo) throw new Error('Nomor Registrasi (Tail Number) wajib diisi');
  if (!pic_name) throw new Error('Nama PIC (Pilot In Command) di lokasi wajib diisi');

  const cleanAirlineName = (airline_name || `Operator ${regNo}`).trim();
  tenant = await prisma.tenants.findFirst({
    where: {
      nama_perusahaan: {
        equals: cleanAirlineName,
        mode: 'insensitive'
      }
    }
  });

  if (!tenant) {
    const tenantSeq = await getNextSequenceValue('tenants');
    const tenantIdStr = `TNT-EMG-${padSeq(tenantSeq, 3)}`;
    tenant = await prisma.tenants.create({
      data: {
        tenant_id_str: tenantIdStr,
        nama_perusahaan: cleanAirlineName,
        pic: pic_name,
        nomor_telepon: pic_phone || '-',
        email: pic_email || `${regNo.toLowerCase()}@emergency.bandara-timika.id`,
        jenis_tenant: 'Insidentil / Darurat',
        status_verifikasi: 'Verified',
        status_pembayaran: 'Current'
      }
    });
  }

  const parsedTypeId = aircraft_type_id ? parseInt(aircraft_type_id, 10) : null;
  aircraft = await prisma.aircrafts.findUnique({
    where: { registration_number: regNo }
  });

  if (!aircraft) {
    aircraft = await prisma.aircrafts.create({
      data: {
        registration_number: regNo,
        aircraft_type_id: parsedTypeId,
        operator: cleanAirlineName,
        tenant_id: tenant.id,
        asset_id: assetId,
        status: 'In Use'
      }
    });
  } else {
    aircraft = await prisma.aircrafts.update({
      where: { id: aircraft.id },
      data: {
        ...(parsedTypeId && { aircraft_type_id: parsedTypeId }),
        tenant_id: tenant.id,
        asset_id: assetId,
        status: 'In Use'
      }
    });
  }

  const today = new Date();
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, '0');
  const contractSeq = await getNextSequenceValue('contracts');
  const contractNumber = `PKS-EMG/${year}/${month}/${padSeq(contractSeq, 3)}`;

  contract = await prisma.contracts.create({
    data: {
      contract_number: contractNumber,
      contract_type: 'PKS Pendaratan Darurat',
      tenant_id: tenant.id,
      asset_id: assetId,
      status: 'Aktif',
      start_date: today,
      jenis_pemanfaatan: `Pendaratan Darurat / Ad-Hoc di ${isApron ? 'Apron' : 'Hanggar'}`,
      tenant_signature: pic_signature || 'Ditandatangani di Lokasi Lapangan',
      ketentuan_pembayaran: 'Pembayaran retribusi pasca-checkout setelah e-SKRD diterbitkan oleh Dinas Perhubungan Kab. Mimika',
      fasilitas: {
        emergency_reason: emergency_reason || 'Pendaratan Darurat Teknis/Operasional',
        pic_name,
        pic_phone,
        pic_email,
        parking_location: isApron ? 'Apron' : 'Hanggar',
        registration_number: regNo,
        aircraft_type_id: parsedTypeId
      }
    },
    include: {
      assets: true,
      tenants: true
    }
  });

  const log = await prisma.operational_logs.create({
    data: {
      registration_number: regNo,
      tenant_id: tenant.id,
      asset_id: assetId,
      contract_id: contract.id,
      entry_time: today,
      parking_location: isApron ? 'Apron' : 'Hanggar',
      notes: `[PKS Pendaratan Darurat] ${emergency_reason || 'Pendaratan Darurat'}. PIC: ${pic_name} (${pic_phone || '-'})`,
      evidence_photo,
      officer_id: officer_id ? parseInt(officer_id, 10) : 1,
      billing_status: 'Unbilled'
    },
    include: {
      tenants: true,
      contracts: {
        include: {
          assets: true,
          tenants: true
        }
      },
      officer: { select: { username: true } }
    }
  });

  return {
    log,
    contract,
    tenant,
    aircraft
  };
};

exports.createLogEntry = async (data) => {
  const { registration_number, tenant_id, asset_id, contract_id, application_id, entry_time, parking_location, notes, evidence_photo, officer_id } = data;

  if (application_id) {
    const app = await prisma.rental_applications.findUnique({
      where: { id: parseInt(application_id, 10) },
      select: { id: true, status: true }
    });
    if (!app) {
      throw new Error('Permohonan sewa tidak ditemukan');
    }
    if (['Selesai', 'Expired', 'Ditolak', 'Rejected', 'Batal', 'Dibatalkan', 'Cancelled'].includes(app.status)) {
      throw new Error(`Permohonan berstatus "${app.status}" tidak dapat digunakan untuk Check-In.`);
    }
  }

  if (contract_id) {
    const contract = await prisma.contracts.findUnique({
      where: { id: parseInt(contract_id, 10) },
      select: { id: true, status: true }
    });
    if (!contract) {
      throw new Error('Kontrak tidak ditemukan');
    }
    if (['Expired', 'Terminated', 'Rejected', 'Ditolak', 'Dibatalkan', 'Selesai'].includes(contract.status)) {
      throw new Error(`Kontrak berstatus "${contract.status}" sudah tidak aktif dan tidak dapat digunakan untuk Check-In.`);
    }
  }

  const parsedEntryTime = entry_time ? parseWitDateTime(entry_time) : new Date();
  if (!parsedEntryTime || Number.isNaN(parsedEntryTime.getTime())) {
    const err = new Error('Format waktu masuk (entry_time) tidak valid.');
    err.statusCode = 400;
    throw err;
  }

  return await prisma.operational_logs.create({
    data: {
      registration_number,
      tenant_id: parseInt(tenant_id),
      asset_id: asset_id ? parseInt(asset_id) : null,
      contract_id: contract_id ? parseInt(contract_id) : null,
      application_id: application_id ? parseInt(application_id) : null,
      entry_time: parsedEntryTime,
      parking_location: parking_location || 'Hanggar',
      notes,
      evidence_photo,
      officer_id,
      billing_status: 'Unbilled'
    }
  });
};

const TERMINAL_APPLICATION_STATUSES = [
  'Selesai',
  'Expired',
  'Ditolak',
  'Rejected',
  'Batal',
  'Dibatalkan',
  'Cancelled'
];

const isIncidentalOrDailyApplication = (app) => {
  const appType = (app.application_type || '').toLowerCase();
  const scheme = (app.specific_needs?.rental_scheme || '').toLowerCase();

  if (
    appType.includes('mini') ||
    appType.includes('insidental') ||
    appType.includes('harian') ||
    scheme.includes('insidental') ||
    scheme.includes('harian')
  ) {
    return true;
  }

  if (!app.contract_id && app.start_date && app.end_date) {
    const start = getWitDateParts(app.start_date).startOfDayUtc;
    const end = getWitDateParts(app.end_date).startOfDayUtc;
    const durationDays = Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)) + 1;
    return durationDays <= 7;
  }

  return false;
};

/**
 * Opsi A: Sinkronisasi status rental_applications menjadi 'Selesai' setelah checkout
 * hanya jika seluruh armada sudah Checked-Out dan (insidental/harian atau melewati end_date).
 * Jika masih dalam masa kontrak aktif (<= end_date), status tetap dipertahankan.
 */
const syncApplicationStatusOnCheckout = async (rentalApplicationId, exitTime = new Date()) => {
  if (!rentalApplicationId) return null;

  const app = await prisma.rental_applications.findUnique({
    where: { id: Number(rentalApplicationId) },
    include: { contracts: true }
  });

  if (!app || TERMINAL_APPLICATION_STATUSES.includes(app.status)) {
    return null;
  }

  // 1. Pastikan tidak ada armada pada permohonan ini yang masih parkir (exit_time: null)
  const activeLogsCount = await prisma.operational_logs.count({
    where: {
      application_id: app.id,
      exit_time: null
    }
  });
  if (activeLogsCount > 0) {
    return { updated: false, status: app.status };
  }

  // 2. Pastikan tidak ada jadwal penerbangan aktif/tertunda pada kontrak atau armada permohonan ini
  if (app.contract_id) {
    const activeContractSchedules = await prisma.flight_schedules.count({
      where: {
        contract_id: app.contract_id,
        status: { in: ['Menunggu Verifikasi Petugas', 'Disetujui', 'Checked-In'] }
      }
    });
    if (activeContractSchedules > 0) {
      return { updated: false, status: app.status };
    }
  } else {
    const aircraftDetails = Array.isArray(app.specific_needs?.aircraft_details)
      ? app.specific_needs.aircraft_details
      : [];
    const regNumbers = aircraftDetails
      .map((a) => String(a?.registration_number || '').trim())
      .filter(Boolean);

    if (regNumbers.length > 0) {
      const pendingRegSchedules = await prisma.flight_schedules.count({
        where: {
          tenant_id: app.tenant_id,
          registration_number: { in: regNumbers },
          status: { in: ['Menunggu Verifikasi Petugas', 'Disetujui', 'Checked-In'] }
        }
      });
      if (pendingRegSchedules > 0) {
        return { updated: false, status: app.status };
      }
    }
  }

  // 3. Cek apakah bersifat insidental/harian atau sudah melewati end_date (WIT)
  const exitDay = getWitDateParts(exitTime).startOfDayUtc;

  const effectiveEndDate = app.contracts?.end_date || app.end_date;
  let isPastEndDate = false;
  if (effectiveEndDate) {
    const endDay = getWitDateParts(effectiveEndDate).startOfDayUtc;
    isPastEndDate = exitDay.getTime() > endDay.getTime();
  }

  if (isIncidentalOrDailyApplication(app) || isPastEndDate) {
    await prisma.rental_applications.update({
      where: { id: app.id },
      data: { status: 'Selesai' }
    });
    return { updated: true, status: 'Selesai' };
  }

  return { updated: false, status: app.status };
};

exports.syncApplicationStatusOnCheckout = syncApplicationStatusOnCheckout;

exports.updateLogExit = async (id, data) => {
  const { exit_time, notes } = data;
  const log = await prisma.operational_logs.findUnique({ 
    where: { id: parseInt(id) },
    include: { rental_applications: true }
  });
  
  if (!log) {
    throw new Error('Log not found');
  }

  if (log.exit_time) {
    throw new Error('Armada pada log ini sudah di-checkout sebelumnya');
  }

  const actualExitTime = exit_time ? parseWitDateTime(exit_time) : new Date();
  if (!actualExitTime || Number.isNaN(actualExitTime.getTime())) {
    const err = new Error('Format waktu keluar (exit_time) tidak valid.');
    err.statusCode = 400;
    throw err;
  }
  if (log.entry_time && actualExitTime.getTime() < new Date(log.entry_time).getTime()) {
    const err = new Error('Waktu keluar (exit_time) tidak boleh lebih awal dari waktu masuk.');
    err.statusCode = 400;
    throw err;
  }
  const entryWit = getWitDateParts(log.entry_time);
  const exitWit = getWitDateParts(actualExitTime);

  // Setiap pesawat yang sudah check-in dan check-out (berapa menit pun durasinya) tetap dihitung minimal 1 malam
  const is_overnight = true;

  let is_overstay = false;
  let overstay_days = 0;

  const billingService = require('./billingService');

  // Check overstay against rental_applications (booking) end_date in WIT
  if (log.rental_applications && log.rental_applications.end_date) {
    const bookingEndWit = getWitDateParts(log.rental_applications.end_date);
    if (exitWit.startOfDayUtc.getTime() > bookingEndWit.startOfDayUtc.getTime()) {
      is_overstay = true;
      const diffTime = exitWit.startOfDayUtc.getTime() - bookingEndWit.startOfDayUtc.getTime();
      overstay_days = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    }
  }

  // Calculate parking fee (amount) based on logic
  let aircraft_type_id = null;
  if (log.rental_applications && log.rental_applications.specific_needs) {
    const specificNeeds = safeJsonParse(log.rental_applications.specific_needs, {});
    if (Array.isArray(specificNeeds.aircraft_details) && specificNeeds.aircraft_details.length > 0) {
      const matchedDetail = log.registration_number
        ? specificNeeds.aircraft_details.find((d) => d.registration_number === log.registration_number)
        : null;
      aircraft_type_id = (matchedDetail || specificNeeds.aircraft_details[0]).aircraft_type_id || null;
    }
  }
  if (!aircraft_type_id && log.registration_number) {
    const aircraftRec = await prisma.aircrafts.findUnique({
      where: { registration_number: log.registration_number }
    });
    aircraft_type_id = aircraftRec?.aircraft_type_id || null;
  }

  const actualNights = is_overnight
    ? Math.max(1, Math.round((exitWit.startOfDayUtc.getTime() - entryWit.startOfDayUtc.getTime()) / (1000 * 60 * 60 * 24)))
    : 0;
  const parkingFee = await billingService.calculateParkingFee(log.parking_location || 'Hanggar', is_overnight, aircraft_type_id, actualNights);

  const updatedLog = await prisma.operational_logs.update({
    where: { id: parseInt(id) },
    data: {
      exit_time: actualExitTime,
      is_overnight,
      is_overstay,
      overstay_days,
      amount: parkingFee,
      ...(notes !== undefined && { notes })
    }
  });

  // Sinkronisasi status flight_schedules menjadi 'Checked-Out' jika armada checkout
  if (log.schedule_id) {
    await prisma.flight_schedules.update({
      where: { id: log.schedule_id },
      data: { status: 'Checked-Out' }
    }).catch(err => console.error('Failed to update schedule status to Checked-Out on exit:', err));
  } else if (log.registration_number) {
    await prisma.flight_schedules.updateMany({
      where: {
        tenant_id: log.tenant_id,
        registration_number: log.registration_number,
        ...(log.contract_id && { contract_id: log.contract_id }),
        status: { in: ['Checked-In', 'Disetujui'] }
      },
      data: { status: 'Checked-Out' }
    }).catch(err => console.error('Failed to update schedule status by regNo to Checked-Out on exit:', err));
  }

  // Sinkronisasi status rental_applications (Opsi A: Selesai jika semua armada Checked-Out & insidental/lewat end_date)
  let appSyncResult = null;
  if (log.application_id) {
    appSyncResult = await syncApplicationStatusOnCheckout(log.application_id, actualExitTime)
      .catch(err => {
        console.error('Failed to sync rental_application status on exit:', err);
        return null;
      });
  }

  // Lepaskan status pesawat ('In Use' -> 'Active') jika tidak terikat kontrak aktif atau permohonan sudah Selesai
  if (log.registration_number) {
    const shouldReleaseAircraft = !log.contract_id || appSyncResult?.status === 'Selesai';
    if (shouldReleaseAircraft) {
      const otherOpenLogs = await prisma.operational_logs.count({
        where: {
          tenant_id: log.tenant_id,
          registration_number: log.registration_number,
          exit_time: null,
          id: { not: updatedLog.id }
        }
      });
      if (otherOpenLogs === 0) {
        await prisma.aircrafts.updateMany({
          where: {
            tenant_id: log.tenant_id,
            registration_number: log.registration_number,
            status: 'In Use'
          },
          data: {
            asset_id: null,
            status: 'Active'
          }
        }).catch(err => console.error('Failed to release aircraft status on exit:', err));
      }
    }
  }

  return updatedLog;
};

exports.getAllLogs = async () => {
  return await prisma.operational_logs.findMany({
    include: {
      tenants: {
        select: { nama_perusahaan: true }
      },
      officer: {
        select: { username: true, role: true }
      },
      contracts: true,
      rental_applications: true
    },
    orderBy: { entry_time: 'desc' }
  });
};

exports.getActiveLogs = async () => {
  return await prisma.operational_logs.findMany({
    where: {
      exit_time: null
    },
    include: {
      tenants: {
        select: { nama_perusahaan: true }
      },
      officer: {
        select: { username: true }
      },
      contracts: {
        include: {
          assets: true,
          tenants: true
        }
      },
      rental_applications: true
    },
    orderBy: { entry_time: 'desc' }
  });
};

exports.getOverstayLogs = async () => {
  return await prisma.operational_logs.findMany({
    where: {
      is_overstay: true,
      billing_status: 'Unbilled'
    },
    include: {
      tenants: {
        select: { nama_perusahaan: true }
      },
      officer: {
        select: { username: true }
      },
      contracts: true,
      rental_applications: true
    },
    orderBy: { exit_time: 'desc' }
  });
};
