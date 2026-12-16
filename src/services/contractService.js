const prisma = require('../config/db');
const invoiceService = require('./invoiceService');
const pushNotificationService = require('./pushNotificationService');
const { filterContractsByScope } = require('../utils/adminScope');
const { getNextSequenceValue, padSeq } = require('../utils/sequenceGenerator');

const CONTRACT_DETAIL_INCLUDE = {
  tenants: true,
  assets: { include: { master_tariffs: true } },
  contract_assets: {
    include: {
      assets: { include: { master_tariffs: true } }
    }
  },
  rental_applications: true
};

exports.getAllContracts = async (user = null) => {
  const contracts = await prisma.contracts.findMany({
    include: CONTRACT_DETAIL_INCLUDE,
    orderBy: { created_at: 'desc' }
  });

  return filterContractsByScope(contracts, user);
};

exports.getContractById = async (id) => {
  const contract = await prisma.contracts.findUnique({
    where: { id: Number.parseInt(id, 10) },
    include: {
      ...CONTRACT_DETAIL_INCLUDE,
      invoices: true
    }
  });
  if (!contract) throw new Error('Contract not found');
  return contract;
};

const ALLOWED_CONTRACT_STATUSES = new Set([
  'Draft', 'Menunggu TTD Tenant', 'Menunggu Pengesahan Kadis', 'Menunggu Validasi Admin',
  'Waiting Payment', 'Perlu Revisi', 'Expiring',
  'Aktif', 'Active', 'Revisi', 'Ditolak', 'Rejected', 'Terminated', 'Selesai', 'Expired'
]);

exports.updateContract = async (id, payload) => {
  let depositJaminan = undefined;
  if (payload.deposit_jaminan !== undefined) {
    depositJaminan = Number.parseFloat(payload.deposit_jaminan);
    if (!Number.isFinite(depositJaminan) || depositJaminan < 0) {
      const err = new Error('Deposit jaminan tidak boleh negatif atau tidak valid');
      err.statusCode = 400;
      throw err;
    }
  }

  let totalAmount = undefined;
  if (payload.total_amount !== undefined) {
    totalAmount = Number.parseFloat(payload.total_amount);
    if (!Number.isFinite(totalAmount) || totalAmount < 0) {
      const err = new Error('Total nilai kontrak tidak boleh negatif atau tidak valid');
      err.statusCode = 400;
      throw err;
    }
  }

  if (payload.status !== undefined && !ALLOWED_CONTRACT_STATUSES.has(payload.status)) {
    const err = new Error(`Status kontrak "${payload.status}" tidak valid`);
    err.statusCode = 400;
    throw err;
  }

  return await prisma.contracts.update({
    where: { id: Number.parseInt(id, 10) },
    data: {
      contract_number: payload.contract_number,
      deposit_jaminan: depositJaminan,
      total_amount: totalAmount,
      status: payload.status,
      fasilitas: payload.fasilitas !== undefined ? payload.fasilitas : undefined,
      denda: payload.denda !== undefined ? payload.denda : undefined,
      periode_pembayaran: payload.periode_pembayaran !== undefined ? payload.periode_pembayaran : undefined,
      admin_signature: payload.admin_signature !== undefined ? payload.admin_signature : undefined
    }
  });
};

exports.getContractsByTenant = async (tenantId) => {
  return await prisma.contracts.findMany({
    where: { tenant_id: Number.parseInt(tenantId, 10) },
    include: CONTRACT_DETAIL_INCLUDE,
    orderBy: { id: 'desc' }
  });
};

exports.getContractByIdAndTenant = async (id, tenantId) => {
  const contract = await prisma.contracts.findFirst({
    where: { 
      id: Number.parseInt(id, 10),
      tenant_id: Number.parseInt(tenantId, 10)
    },
    include: CONTRACT_DETAIL_INCLUDE
  });
  if (!contract) throw new Error('Contract not found or access denied');
  return contract;
};

exports.updateContractStatusByTenant = async (id, tenantId, status, tenant_signature) => {
  const contract = await this.getContractByIdAndTenant(id, tenantId);
  
  const allowedSourceStatuses = new Set(['review', 'menunggu ttd tenant', 'menunggu tanda tangan', 'draft', 'perlu revisi', 'revisi']);
  if (!allowedSourceStatuses.has((contract.status || '').toLowerCase())) {
    const err = new Error(`Kontrak berstatus "${contract.status}" tidak dapat ditandatangani oleh tenant`);
    err.statusCode = 400;
    throw err;
  }

  const updatedContract = await prisma.contracts.update({
    where: { id: Number.parseInt(id, 10) },
    data: { 
      status,
      tenant_signature: tenant_signature !== undefined ? tenant_signature : undefined
    }
  });

  return updatedContract;
};

exports.extendContract = async (id, tenantId, newEndDate) => {
  const contract = await this.getContractByIdAndTenant(id, tenantId);
  
  if (!['Expiring', 'Active', 'Aktif'].includes(contract.status)) {
    throw new Error('Only Active or Expiring contracts can be extended');
  }

  // Generate new application number atomically
  const appSeq = await getNextSequenceValue('rental_applications');
  const applicationNumber = `EXT-${new Date().getFullYear()}-${padSeq(appSeq, 4)}`;

  // Calculate new dates
  const oldEndDate = contract.end_date ? new Date(contract.end_date) : new Date();
  const newStartDate = new Date(oldEndDate);
  newStartDate.setDate(newStartDate.getDate() + 1);

  const parsedNewEndDate = new Date(newEndDate);
  if (Number.isNaN(parsedNewEndDate.getTime()) || parsedNewEndDate <= newStartDate) {
    throw new Error('New end date must be a valid date after the start date of the extension');
  }

  // Preserve specific needs from original application if available
  const originalApp = Array.isArray(contract.rental_applications)
    ? contract.rental_applications[0]
    : contract.rental_applications;
  const specificNeeds = originalApp?.specific_needs || null;

  const isPayung = (contract.contract_type || '').toLowerCase().includes('payung');
  const assetKindLower = (contract.assets?.jenis_aset || '').toLowerCase();
  const appType = isPayung || assetKindLower.includes('hanggar')
    ? 'Perpanjangan Sewa Hanggar'
    : assetKindLower.includes('apron')
      ? 'Perpanjangan Sewa Apron'
      : 'Perpanjangan Sewa Ruangan';

  const newApplication = await prisma.rental_applications.create({
    data: {
      application_number: applicationNumber,
      application_type: appType,
      contract_id: isPayung ? contract.id : null,
      tenant_id: Number.parseInt(tenantId, 10),
      asset_id: contract.asset_id,
      purpose: `Perpanjangan Kontrak No: ${contract.contract_number}`,
      specific_needs: specificNeeds ? structuredClone(specificNeeds) : null,
      start_date: newStartDate,
      end_date: parsedNewEndDate,
      status: 'Menunggu Verifikasi Kadis'
    }
  });

  return newApplication;
};

exports.terminateContract = async (id) => {
  const contract = await prisma.contracts.findUnique({
    where: { id: Number.parseInt(id, 10) },
    include: { contract_assets: true }
  });

  if (!contract) throw new Error('Contract not found');
  if (['Terminated', 'Dibatalkan', 'Selesai', 'Rejected', 'Ditolak'].includes(contract.status)) {
    const err = new Error(`Kontrak berstatus ${contract.status} tidak dapat diakhiri ulang`);
    err.statusCode = 400;
    throw err;
  }

  // Update contract status to Terminated
  const updatedContract = await prisma.contracts.update({
    where: { id: Number.parseInt(id, 10) },
    data: { status: 'Terminated' }
  });

  const terminalContractStatuses = ['Expired', 'Terminated', 'Rejected', 'Ditolak', 'Dibatalkan', 'Selesai'];

  // Guard clause: Check if any other non-expired contract uses each linked asset
  const linkedAssetIds = [
    ...(contract.contract_assets || []).map((ca) => ca.asset_id),
    ...(contract.asset_id ? [contract.asset_id] : [])
  ];
  const uniqueAssetIds = [...new Set(linkedAssetIds.filter(Boolean))];

  for (const linkedAssetId of uniqueAssetIds) {
    const otherActiveContracts = await prisma.contracts.count({
      where: {
        id: { not: contract.id },
        status: { notIn: terminalContractStatuses },
        OR: [
          { asset_id: linkedAssetId },
          { contract_assets: { some: { asset_id: linkedAssetId } } }
        ]
      }
    });

    if (otherActiveContracts === 0) {
      await prisma.assets.update({
        where: { id: linkedAssetId },
        data: { status: 'Available' }
      });
    }
  }

  if (contract.asset_id) {
    // Guard clause for aircraft: Check if THIS tenant has another active contract for this asset
    const sameTenantOtherContracts = await prisma.contracts.count({
      where: {
        asset_id: contract.asset_id,
        tenant_id: contract.tenant_id,
        id: { not: contract.id },
        status: { notIn: terminalContractStatuses }
      }
    });

    if (sameTenantOtherContracts === 0) {
      // Release tied aircraft for this tenant
      await prisma.aircrafts.updateMany({
        where: {
          asset_id: contract.asset_id,
          tenant_id: contract.tenant_id
        },
        data: {
          asset_id: null,
          status: 'Active'
        }
      });
    }
  }

  // Sinkronisasi rental_applications & armada yang terhubung (termasuk Kontrak Payung dengan asset_id = null)
  const linkedApps = await prisma.rental_applications.findMany({
    where: {
      contract_id: contract.id,
      status: { notIn: ['Selesai', 'Expired', 'Ditolak', 'Rejected', 'Batal', 'Dibatalkan', 'Cancelled'] }
    },
    select: { id: true, specific_needs: true }
  });

  if (linkedApps.length > 0) {
    await prisma.rental_applications.updateMany({
      where: { id: { in: linkedApps.map((a) => a.id) } },
      data: { status: 'Dibatalkan' }
    });

    const linkedAircraftIds = linkedApps
      .flatMap((a) => (Array.isArray(a.specific_needs?.aircraft_ids) ? a.specific_needs.aircraft_ids : []))
      .map((aid) => Number.parseInt(aid, 10))
      .filter(Number.isFinite);

    if (linkedAircraftIds.length > 0) {
      await prisma.aircrafts.updateMany({
        where: {
          id: { in: linkedAircraftIds },
          tenant_id: contract.tenant_id
        },
        data: {
          asset_id: null,
          status: 'Active'
        }
      });
    }
  }

  return updatedContract;
};

exports.uploadSignature = async (id, tenantId, fileUrl) => {
  const contractId = Number.parseInt(id, 10);
  const contract = await prisma.contracts.findUnique({ where: { id: contractId } });
  if (!contract) {
    const err = new Error('Kontrak tidak ditemukan');
    err.statusCode = 404;
    throw err;
  }
  if (['Terminated', 'Dibatalkan', 'Selesai', 'Rejected', 'Ditolak'].includes(contract.status)) {
    const err = new Error(`Kontrak berstatus ${contract.status} tidak dapat diunggah tanda tangan`);
    err.statusCode = 400;
    throw err;
  }
  if (contract.tenant_id !== Number.parseInt(tenantId, 10)) {
    const err = new Error('Unauthorized');
    err.statusCode = 403;
    throw err;
  }
  
  if (!['Menunggu TTD Tenant', 'Draft', 'Review', 'Perlu Revisi', 'Revisi'].includes(contract.status)) {
    const err = new Error(`Kontrak berstatus ${contract.status} tidak sedang menunggu tanda tangan tenant`);
    err.statusCode = 400;
    throw err;
  }

  // Update the contract: signed document uploaded, waiting for Kadis endorsement
  const isPayung = (contract.contract_type || '').toLowerCase().includes('payung');
  const updatedContract = await prisma.$transaction(async (tx) => {
    const updated = await tx.contracts.update({
      where: { id: contractId },
      data: {
        signed_document_url: fileUrl,
        tenant_signature: new Date().toISOString(),
        status: 'Menunggu Pengesahan Kadis'
      }
    });

    await tx.rental_applications.updateMany({
      where: {
        contract_id: contractId,
        status: { in: ['Perlu Revisi', 'Revisi', 'Menunggu TTD Kontrak Payung'] }
      },
      data: {
        status: isPayung ? 'Menunggu Pengesahan Kadis' : 'Draft Kontrak'
      }
    });

    return updated;
  });

  return updatedContract;
};

exports.approveContractByKadis = async (id, kadisName = 'Kepala Dinas', kadisSignedDocUrl = null) => {
  const contractId = Number.parseInt(id, 10);
  const contract = await prisma.contracts.findUnique({ 
    where: { id: contractId },
    include: { rental_applications: true, assets: true, contract_assets: true, tenants: true }
  });
  if (!contract) throw new Error('Contract not found');
  if (['Terminated', 'Dibatalkan', 'Selesai', 'Rejected', 'Ditolak'].includes(contract.status)) {
    const err = new Error(`Kontrak berstatus ${contract.status} tidak dapat disahkan oleh Kepala Dinas`);
    err.statusCode = 400;
    throw err;
  }

  const updatedContract = await prisma.$transaction(async (tx) => {
    // 1. Update contract status to Aktif and record Kadis signature timestamp / name (+ final wet-signed PDF if uploaded)
    const updatePayload = {
      status: 'Aktif',
      admin_signature: `Disahkan oleh ${kadisName} pada ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jayapura' })} WIT`
    };
    if (kadisSignedDocUrl) {
      updatePayload.signed_document_url = kadisSignedDocUrl;
    }

    const updated = await tx.contracts.update({
      where: { id: contractId },
      data: updatePayload
    });

    // 2. Also update the linked rental_application status
    // For Payung contract: status permohonan menjadi 'Surat Disetujui' (sehingga tenant bisa lanjut memilih detail aset / armada)
    // For regular/room contract: status permohonan menjadi 'Aktif'
    const isPayung = contract.contract_type === 'Payung' || 
                     contract.contract_type === 'PKS Payung Mini Airport' || 
                     contract.contract_type === 'PKS Payung Mozes Kilangin' ||
                     (contract.contract_type || '').toLowerCase().includes('payung');
    const appTargetStatus = isPayung ? 'Surat Disetujui' : 'Aktif';

    await tx.rental_applications.updateMany({
      where: { contract_id: contractId },
      data: { status: appTargetStatus }
    });

    if (!isPayung) {
      const linkedAssetIds = [
        ...(contract.contract_assets || []).map((ca) => ca.asset_id),
        ...(contract.asset_id ? [contract.asset_id] : [])
      ];
      const uniqueAssetIds = [...new Set(linkedAssetIds.filter(Boolean))];
      if (uniqueAssetIds.length > 0) {
        await tx.assets.updateMany({
          where: { id: { in: uniqueAssetIds } },
          data: { status: 'Occupied' }
        });
      }
    }

    // 3. Link aircrafts to this asset if they were selected in the application
    if (contract.rental_applications && contract.rental_applications.length > 0) {
      const app = contract.rental_applications[0];
      if (app.specific_needs && Array.isArray(app.specific_needs.aircraft_ids)) {
        const aircraftIds = app.specific_needs.aircraft_ids
          .map(aid => Number.parseInt(aid, 10))
          .filter(aid => !Number.isNaN(aid));
        if (aircraftIds.length > 0) {
          await tx.aircrafts.updateMany({
            where: { id: { in: aircraftIds } },
            data: { asset_id: contract.asset_id }
          });
        }
      }
    }

    return updated;
  });

  // Untuk sewa ruangan reguler (bukan payung/mini airport): terbitkan penetapan SKRD di awal secara otomatis saat kontrak aktif
  const isPayungContract = contract.contract_type === 'Payung' || 
                           contract.contract_type === 'PKS Payung Mini Airport' || 
                           contract.contract_type === 'PKS Payung Mozes Kilangin' ||
                           (contract.contract_type || '').toLowerCase().includes('payung');
  const assetKindLower = (contract.assets?.jenis_aset || '').toLowerCase();
  const contractTypeLower = (contract.contract_type || '').toLowerCase();
  const isEmergency = contractTypeLower.includes('darurat');
  const isAviationAsset = assetKindLower.includes('hanggar') || assetKindLower.includes('apron');
  const isRuangan = !isPayungContract && !isEmergency && !isAviationAsset && Boolean(
    assetKindLower.includes('ruang') ||
    contractTypeLower.includes('ruang') ||
    contract.asset_id
  );
  if (isRuangan) {
    try {
      await invoiceService.generateInvoice(contract.id);
    } catch (invErr) {
      console.error('Auto generate SKRD for room rental error:', invErr);
    }
  }

  return updatedContract;
};

exports.rejectContractByKadis = async (id, reason = 'Dokumen PKS belum lengkap atau perlu revisi') => {
  const contractId = Number.parseInt(id, 10);
  const contract = await prisma.contracts.findUnique({ 
    where: { id: contractId },
    include: { rental_applications: true, tenants: true }
  });
  if (!contract) throw new Error('Contract not found');
  if (['Terminated', 'Dibatalkan', 'Selesai', 'Rejected', 'Ditolak'].includes(contract.status)) {
    const err = new Error(`Kontrak berstatus ${contract.status} tidak dapat disahkan oleh Kepala Dinas`);
    err.statusCode = 400;
    throw err;
  }

  const updatedContract = await prisma.$transaction(async (tx) => {
    const updated = await tx.contracts.update({
      where: { id: contractId },
      data: {
        status: 'Perlu Revisi',
        admin_signature: `Catatan Revisi: ${reason} (${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jayapura' })} WIT)`
      }
    });

    await tx.rental_applications.updateMany({
      where: { contract_id: contractId },
      data: { status: 'Perlu Revisi' }
    });

    return updated;
  });

  return updatedContract;
};

exports.verifyContract = async (id) => {
  return await exports.approveContractByKadis(id, 'Admin / Dinas');
};

exports.createEmergencyContract = async (data, officerUser) => {
  const {
    airline_name,
    registration_number,
    aircraft_type_id,
    pic_name,
    pic_phone,
    pic_email,
    emergency_reason,
    estimated_location,
    tenant_signature,
    admin_signature
  } = data;

  const cleanAirlineName = (airline_name || '').trim();
  if (!cleanAirlineName) throw new Error('Nama Maskapai / Operator wajib diisi');
  if (!pic_name?.trim()) throw new Error('Nama PIC / Perwakilan Maskapai wajib diisi');
  if (!tenant_signature) throw new Error('Tanda tangan perwakilan maskapai wajib dibubuhkan');

  const regNo = (registration_number || '').trim().toUpperCase();

  // 1. Find or create Tenant (Insidentil / Darurat)
  let tenant = await prisma.tenants.findFirst({
    where: {
      nama_perusahaan: { equals: cleanAirlineName, mode: 'insensitive' }
    }
  });

  if (!tenant) {
    const tenantSeq = await getNextSequenceValue('tenants');
    const tenantIdStr = `TNT-EMG-${padSeq(tenantSeq, 3)}`;
    tenant = await prisma.tenants.create({
      data: {
        tenant_id_str: tenantIdStr,
        nama_perusahaan: cleanAirlineName,
        pic: pic_name.trim(),
        nomor_telepon: pic_phone?.trim() || '-',
        email: pic_email?.trim() || (regNo ? `${regNo.toLowerCase()}@emergency.bandara-timika.id` : `darurat-${Date.now()}@bandara-timika.id`),
        jenis_tenant: 'Insidentil / Darurat',
        status_verifikasi: 'Verified',
        status_pembayaran: 'Current'
      }
    });
  }

  // 2. Resolve Asset ID and Location (Default Apron jika belum ditentukan)
  const isHanggar = Boolean(estimated_location && estimated_location.toLowerCase().includes('hanggar'));
  const asset = await prisma.assets.findFirst({
    where: { jenis_aset: { contains: isHanggar ? 'Hanggar' : 'Apron', mode: 'insensitive' } }
  });
  const assetId = asset ? asset.id : (isHanggar ? 1 : 2);

  // 3. Upsert Aircraft (jika nomor registrasi sudah diketahui, jika belum akan dicatat oleh petugas lapangan)
  const parsedTypeId = aircraft_type_id ? parseInt(aircraft_type_id, 10) : null;
  let aircraft = null;

  if (regNo) {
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
  }

  // 4. Create Contract: PKS Pendaratan Darurat
  const today = new Date();
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, '0');
  const contractSeq = await getNextSequenceValue('contracts');
  const contractNumber = `PKS-EMG/${year}/${month}/${padSeq(contractSeq, 3)}`;

  const defaultAdminSig = admin_signature || `Dinas Perhubungan Kab. Mimika (${officerUser?.nama_lengkap || officerUser?.username || 'Admin Bandara'})`;

  const contract = await prisma.contracts.create({
    data: {
      contract_number: contractNumber,
      contract_type: 'PKS Pendaratan Darurat',
      tenant_id: tenant.id,
      asset_id: assetId,
      status: 'Aktif',
      start_date: today,
      jenis_pemanfaatan: `Pendaratan Darurat / Ad-Hoc di Bandara Mozes Kilangin`,
      tenant_signature: tenant_signature,
      admin_signature: defaultAdminSig,
      ketentuan_pembayaran: 'Pembayaran retribusi pasca-checkout setelah e-SKRD diterbitkan oleh Dinas Perhubungan Kab. Mimika',
      fasilitas: {
        emergency_reason: emergency_reason || 'Pendaratan Darurat Teknis/Operasional',
        pic_name: pic_name.trim(),
        pic_phone: pic_phone?.trim() || '-',
        pic_email: pic_email?.trim() || tenant.email,
        registration_number: regNo || null,
        aircraft_type_id: parsedTypeId,
        airline_name: cleanAirlineName,
        parking_location: estimated_location || 'Menunggu Penempatan Petugas Lapangan'
      }
    },
    include: {
      assets: true,
      tenants: true
    }
  });

  // Fire-and-forget push notification ke petugas lapangan untuk PKS Darurat baru
  void pushNotificationService.sendPushToRoles(['petugas', 'pengawas_rekap'], {
    title: 'PKS Pendaratan Darurat Aktif',
    body: `Kontrak ${contract.contract_number} (${cleanAirlineName}) telah disahkan Dinas dan siap Check-In.`,
    channelId: 'mars_darurat',
    data: {
      screen: 'Darurat',
      contractId: contract.id
    }
  });

  return {
    contract,
    tenant,
    aircraft
  };
};

exports.getEmergencyActiveContracts = async () => {
  return await prisma.contracts.findMany({
    where: {
      contract_type: 'PKS Pendaratan Darurat',
      status: { in: ['Aktif', 'Active'] }
    },
    include: {
      tenants: true,
      assets: true,
      operational_logs: {
        orderBy: { entry_time: 'desc' }
      }
    },
    orderBy: { created_at: 'desc' }
  });
};


