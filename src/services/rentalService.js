const prisma = require('../config/db');
const assetService = require('./assetService');
const { getNextSequenceValue, padSeq } = require('../utils/sequenceGenerator');
const {
  safeJsonParse,
  isApronLocation,
  isHanggarLocation,
  isPayungContract,
  getAircraftEffectiveArea,
  getWitDateParts
} = require('../utils/domainHelpers');

// Generate Application Number: REQ/MARS/YYYY/MM/XXXX (atomik)
const generateApplicationNumber = async () => {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const seqVal = await getNextSequenceValue('rental_applications');
  return `REQ/MARS/${year}/${month}/${padSeq(seqVal, 4)}`;
};

// Roman numeral helper
const toRoman = (num) => {
  const romanNumerals = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
  return romanNumerals[num] || String(num);
};

const getDocumentCode = (jenisAset) => {
  const map = {
    'Hanggar': 'SKH',     // Surat Kontrak Hanggar
    'Kantor': 'PKS-KT',   // Perjanjian Kerja Sama Kantor
    'Office': 'PKS-KT',
    'Ruangan': 'PKS-RG',  // Perjanjian Kerja Sama Ruangan
    'Apron': 'PKS-AP',    // Perjanjian Kerja Sama Apron
    'Gudang': 'PKS-GD',   // Perjanjian Kerja Sama Gudang
    'Kargo': 'PKS-GD',
    'Lahan': 'PKS-LH',    // Perjanjian Kerja Sama Lahan
  };
  return map[jenisAset] || 'PKS'; // Default: Perjanjian Kerja Sama
};

// Extract company initials from tenant name
// "PT. Jaya Dirgantara" -> "PT.JD"
// "CV. Merpati Nusantara Airlines" -> "CV.MNA"
const getCompanyInitials = (companyName) => {
  if (!companyName) return 'XX';
  // Split prefix (PT., CV., etc.) from the rest
  const prefixMatch = companyName.match(/^(PT\.?|CV\.?|UD\.?)\s*/i);
  let prefix = '';
  let rest = companyName;
  if (prefixMatch) {
    prefix = prefixMatch[1].replace(/\.?$/, '.'); // Normalize to "PT."
    rest = companyName.substring(prefixMatch[0].length);
  }
  // Get initials from remaining words
  const initials = rest
    .split(/\s+/)
    .filter(w => w.length > 0)
    .map(w => w.charAt(0).toUpperCase())
    .join('');
  return prefix ? `${prefix}${initials}` : initials;
};

// Generate Contract Number: 045/SKH-PT.ABC/VIII/2026
const generateContractNumber = async (jenisAset, namaPerusahaan) => {
  const date = new Date();
  const year = date.getFullYear();
  const month = date.getMonth() + 1; // 1-12
  const romanMonth = toRoman(month);
  const docCode = getDocumentCode(jenisAset);
  const companyInitials = getCompanyInitials(namaPerusahaan);

  // Ambil nomor urut atomik untuk kontrak
  const nextNum = await getNextSequenceValue('contracts');
  const formattedNum = padSeq(nextNum);
  return `${formattedNum}/${docCode}-${companyInitials}/${romanMonth}/${year}`;
};

exports.createApplication = async (tenantId, payload, file) => {
  const parsedTenantId = Number.parseInt(tenantId, 10);
  const appNumber = await generateApplicationNumber();
  
  let officialLetterUrl = null;
  if (file) {
    const rawPath = file.secure_url || file.path || '';
    officialLetterUrl = rawPath ? rawPath.replaceAll('\\', '/') : null;
  }

  let specificNeeds = {};
  if (payload.specific_needs) {
    if (typeof payload.specific_needs === 'string') {
      try {
        specificNeeds = JSON.parse(payload.specific_needs);
      } catch (e) {
        specificNeeds = { raw: payload.specific_needs };
      }
    } else if (typeof payload.specific_needs === 'object') {
      specificNeeds = { ...payload.specific_needs };
    }
  }

  if (payload.extend_from_contract_id) {
    specificNeeds.extend_from_contract_id = Number.parseInt(payload.extend_from_contract_id, 10);
  }
  if (payload.airport_id) {
    specificNeeds.airport_id = Number.parseInt(payload.airport_id, 10);
  }
  if (payload.airport_code) {
    specificNeeds.airport_code = payload.airport_code;
  }
  if (payload.airport_name) {
    specificNeeds.airport_name = payload.airport_name;
  }
  if (payload.airport_location) {
    specificNeeds.airport_location = payload.airport_location;
  }

  const appType = payload.application_type || null;
  const isMini = Boolean(appType && appType.toLowerCase().includes('mini'));
  const isHanggar = Boolean(appType && appType.toLowerCase().includes('hanggar'));
  const isApron = Boolean(appType && appType.toLowerCase().includes('apron'));

  const tenant = await prisma.tenants.findUnique({
    where: { id: parsedTenantId },
    select: { id: true, jenis_tenant: true }
  });
  if (tenant?.jenis_tenant === 'Umum' && (isHanggar || isApron || isMini)) {
    const error = new Error('Akun kategori Perusahaan Umum hanya dapat mengajukan sewa ruangan/non-aviasi (tidak diperbolehkan mengajukan Sewa Hanggar, Apron, atau Mini Airport).');
    error.statusCode = 403;
    throw error;
  }

  // Cek apakah tenant memiliki Kontrak Payung yang berstatus Aktif
  let contractId = null;
  if (!isMini && (isHanggar || isApron || !appType)) {
    const activePayung = await prisma.contracts.findFirst({
      where: {
        tenant_id: parsedTenantId,
        contract_type: { in: ['Payung', 'PKS Payung Mozes Kilangin'] },
        status: { in: ['Aktif', 'Active', 'Signed'] }
      },
      orderBy: { created_at: 'desc' }
    });
    if (activePayung) {
      contractId = activePayung.id;
    }
  }

  return await prisma.rental_applications.create({
    data: {
      application_number: appNumber,
      tenant_id: parsedTenantId,
      asset_id: null, // intentionally null at step 1
      application_type: appType,
      contract_id: contractId,
      official_letter_url: officialLetterUrl,
      purpose: payload.purpose,
      specific_needs: specificNeeds,
      status: 'Menunggu Verifikasi Kadis' // Step 1 status
    },
    include: {
      assets: true,
      contracts: true
    }
  });
};

const createPayungContractForApplication = async (app) => {
  const currentYear = new Date().getFullYear();
  const sequenceNumber = await getNextSequenceValue('contracts');
  const startDate = new Date();
  const endDate = new Date();
  endDate.setFullYear(startDate.getFullYear() + 1);

  const masterTariffs = await prisma.master_tariffs.findMany({
    where: { status: 'Active' },
    orderBy: { id: 'asc' }
  });

  return await prisma.contracts.create({
    data: {
      contract_number: `PKS-PAYUNG/MOZES/${currentYear}/${sequenceNumber.toString().padStart(3, '0')}`,
      contract_type: 'PKS Payung Mozes Kilangin',
      tenant_id: app.tenant_id,
      status: 'Menunggu TTD Tenant',
      start_date: startDate,
      end_date: endDate,
      jenis_pemanfaatan: 'Perjanjian Kerja Sama Induk (Kontrak Payung) Sewa Hanggar & Apron Bandara Mozes Kilangin',
      fasilitas: masterTariffs,
      ketentuan_pembayaran: 'Tarif retribusi sewa hanggar dan apron dihitung berdasarkan luas pemanfaatan (m2) dan masa pemakaian di Bandara Mozes Kilangin.'
    },
    include: {
      tenants: true,
      assets: true
    }
  });
};

const createMiniAirportPayungContractForApplication = async (app, airportInfo) => {
  const currentYear = new Date().getFullYear();
  const airportCode = (airportInfo?.kode_bandara || airportInfo?.airport_code || 'MINI').toUpperCase();
  const airportName = airportInfo?.nama_bandara || airportInfo?.airport_name || 'Mini Airport Perintis';
  const airportId = airportInfo?.id || airportInfo?.airport_id || null;

  const sequenceNumber = await getNextSequenceValue('contracts');
  const startDate = new Date();
  const endDate = new Date();
  endDate.setFullYear(startDate.getFullYear() + 1);

  const masterTaxes = await prisma.master_taxes.findMany({
    where: { status: 'Active' },
    include: { aircraft_types: true },
    orderBy: { id: 'asc' }
  });

  return await prisma.contracts.create({
    data: {
      contract_number: `PKS-PAYUNG/${airportCode}/${currentYear}/${sequenceNumber.toString().padStart(3, '0')}`,
      contract_type: 'PKS Payung Mini Airport',
      tenant_id: app.tenant_id,
      status: 'Menunggu TTD Tenant',
      start_date: startDate,
      end_date: endDate,
      jenis_pemanfaatan: `Perjanjian Kerja Sama Induk (PKS Payung) Pelayanan Penerbangan Bandara ${airportName} (${airportCode})`,
      fasilitas: {
        category: 'Mini Airport',
        mini_airport_id: airportId,
        airport_code: airportCode,
        airport_name: airportName,
        airport_location: airportInfo?.lokasi || airportInfo?.airport_location || 'Papua Tengah',
        master_taxes: masterTaxes
      },
      ketentuan_pembayaran: 'Pembayaran retribusi pelayanan kebandarudaraan berbasis realisasi fisik kedatangan (Tax Pendaratan, Pax, Airport, dan Parkir/Nginap) sesuai SKRD resmi dari Dinas Perhubungan.',
      periode_pembayaran: 'Per Realisasi Kedatangan (SKRD Pasca-Flight)'
    },
    include: {
      tenants: true,
      assets: true
    }
  });
};

exports.verifyLetter = async (id, status) => {
  const appId = Number.parseInt(id, 10);
  const app = await prisma.rental_applications.findUnique({
    where: { id: appId },
    include: { tenants: true, assets: true }
  });
  if (!app) throw new Error('Permohonan tidak ditemukan');

  const contractInclude = {
    include: {
      tenants: true,
      assets: true
    }
  };

  if (status !== 'Surat Disetujui') {
    return await prisma.rental_applications.update({
      where: { id: appId },
      data: { status },
      include: { tenants: true, contracts: contractInclude }
    });
  }

  const appTypeLower = (app.application_type || '').toLowerCase();
  const assetJenisLower = (app.assets?.jenis_aset || '').toLowerCase();
  const isRuangan = appTypeLower.includes('ruang') || (assetJenisLower.includes('ruang') && !appTypeLower.includes('hanggar') && !appTypeLower.includes('apron'));

  const isHanggar = !isRuangan && Boolean(
    appTypeLower.includes('hanggar') ||
    app.assets?.kategori?.toLowerCase().includes('hanggar')
  );
  const isApron = !isRuangan && Boolean(
    appTypeLower.includes('apron') ||
    app.assets?.kategori?.toLowerCase().includes('apron')
  );

  // ALUR MOZES KILANGIN (Hanggar / Apron)
  if (isHanggar || isApron) {
    const activePayungMozes = await prisma.contracts.findFirst({
      where: {
        tenant_id: app.tenant_id,
        contract_type: { in: ['Payung', 'PKS Payung Mozes Kilangin'] },
        status: { in: ['Aktif', 'Active', 'Signed'] },
        end_date: { gte: new Date() }
      },
      orderBy: { created_at: 'desc' }
    });

    if (activePayungMozes) {
      return await prisma.rental_applications.update({
        where: { id: appId },
        data: {
          status: 'Surat Disetujui',
          contract_id: activePayungMozes.id
        },
        include: { tenants: true, contracts: contractInclude }
      });
    }

    const payungContract = await createPayungContractForApplication(app);
    return await prisma.rental_applications.update({
      where: { id: appId },
      data: {
        status: 'Menunggu TTD Kontrak Payung',
        contract_id: payungContract.id
      },
      include: { tenants: true, contracts: contractInclude }
    });
  }

  // ALUR C: SEWA RUANGAN & LAINNYA
  return await prisma.rental_applications.update({
    where: { id: appId },
    data: {
      status: 'Surat Disetujui'
    },
    include: { tenants: true, contracts: contractInclude }
  });
};

exports.uploadPayungSignature = async (id, filePath) => {
  const appId = Number.parseInt(id, 10);
  const app = await prisma.rental_applications.findUnique({
    where: { id: appId },
    include: { contracts: true, tenants: true }
  });
  if (!app) throw new Error('Permohonan tidak ditemukan');
  if (!app.contract_id) throw new Error('Kontrak Payung belum terkait pada permohonan ini');

  // Perbarui kontrak payung: tandai berkas scan TTD basah terunggah dan status Menunggu Pengesahan Kadis
  await prisma.contracts.update({
    where: { id: app.contract_id },
    data: {
      signed_document_url: filePath,
      tenant_signature: new Date().toISOString(),
      status: 'Menunggu Pengesahan Kadis'
    }
  });

  // Perbarui status permohonan sewa menjadi 'Menunggu Pengesahan Kadis' (tahap pengesahan PKS Induk)
  return await prisma.rental_applications.update({
    where: { id: appId },
    data: {
      status: 'Menunggu Pengesahan Kadis'
    },
    include: {
      tenants: true,
      contracts: {
        include: {
          tenants: true,
          assets: true
        }
      },
      assets: true
    }
  });
};

const parseSelectedAssetIds = (payload) => {
  const ids = [];
  if (Array.isArray(payload.asset_ids)) {
    for (const rawId of payload.asset_ids) {
      const parsed = Number.parseInt(rawId, 10);
      if (Number.isInteger(parsed) && parsed > 0 && !ids.includes(parsed)) {
        ids.push(parsed);
      }
    }
  }
  if (payload.asset_id) {
    const primary = Number.parseInt(payload.asset_id, 10);
    if (Number.isInteger(primary) && primary > 0 && !ids.includes(primary)) {
      ids.unshift(primary);
    }
  }
  return ids;
};

exports.completeDetails = async (id, payload) => {
  const appId = Number.parseInt(id, 10);
  const existingApp = await prisma.rental_applications.findUnique({
    where: { id: appId },
    include: {
      tenants: { select: { id: true, jenis_tenant: true } },
      contracts: true
    }
  });
  if (!existingApp) {
    const err = new Error('Permohonan tidak ditemukan');
    err.statusCode = 404;
    throw err;
  }
  if (!['Surat Disetujui', 'Menunggu Validasi Admin'].includes(existingApp.status)) {
    const err = new Error(`Permohonan berstatus "${existingApp.status}" tidak dapat diubah detail layanannya.`);
    err.statusCode = 400;
    throw err;
  }

  const selectedAssetIds = parseSelectedAssetIds(payload);
  const selectedAssets = selectedAssetIds.length > 0
    ? await prisma.assets.findMany({
        where: { id: { in: selectedAssetIds } },
        include: { master_tariffs: true }
      })
    : [];

  if (existingApp?.tenants?.jenis_tenant === 'Umum') {
    const reqAppType = (payload.application_type || existingApp.application_type || '').toLowerCase();
    if (reqAppType.includes('hanggar') || reqAppType.includes('apron') || reqAppType.includes('mini')) {
      const error = new Error('Akun kategori Perusahaan Umum tidak diperbolehkan mengajukan Sewa Hanggar, Apron, atau Mini Airport.');
      error.statusCode = 403;
      throw error;
    }
    for (const chosenAsset of selectedAssets) {
      const assetKind = (chosenAsset?.jenis_aset || '').toLowerCase();
      if (assetKind.includes('hanggar') || assetKind.includes('apron')) {
        const error = new Error('Akun kategori Perusahaan Umum tidak diperbolehkan memilih aset Hanggar atau Apron.');
        error.statusCode = 403;
        throw error;
      }
    }
  }

  const reqAppTypeLower = (payload.application_type || existingApp?.application_type || '').toLowerCase();
  const isRuanganSubmission = reqAppTypeLower.includes('ruang') ||
    (selectedAssets.length > 0 && selectedAssets.every(a => (a?.jenis_aset || '').toLowerCase().includes('ruang')) && !reqAppTypeLower.includes('hanggar') && !reqAppTypeLower.includes('apron') && !reqAppTypeLower.includes('mini'));
  const needsPayungAttachment = !isRuanganSubmission && (
    reqAppTypeLower.includes('hanggar') ||
    reqAppTypeLower.includes('apron') ||
    reqAppTypeLower.includes('mini') ||
    !reqAppTypeLower
  );

  let contractId = isRuanganSubmission && isPayungContract(existingApp?.contracts?.contract_type)
    ? null
    : existingApp?.contract_id;
  if (!contractId && needsPayungAttachment && existingApp?.tenant_id) {
    const activePayung = await prisma.contracts.findFirst({
      where: {
        tenant_id: existingApp.tenant_id,
        contract_type: { contains: 'Payung', mode: 'insensitive' },
        status: { in: ['Aktif', 'Active'] }
      },
      orderBy: { created_at: 'desc' }
    });
    if (activePayung) {
      contractId = activePayung.id;
    }
  }

  // Validasi: Pastikan armada pesawat tidak sedang digunakan/dipilih pada permohonan lain yang aktif (baik Sewa Hanggar maupun Mini Airport)
  const chosenIds = new Set();
  const chosenRegs = new Set();
  if (payload.specific_needs) {
    let spec = payload.specific_needs;
    if (typeof spec === 'string') {
      try { spec = JSON.parse(spec); } catch (e) {}
    }
    if (spec) {
      if (spec.aircraft_id) chosenIds.add(Number.parseInt(spec.aircraft_id, 10));
      if (spec.registration_number) chosenRegs.add(spec.registration_number.trim().toUpperCase());
      if (Array.isArray(spec.aircraft_ids)) {
        spec.aircraft_ids.forEach(id => {
          if (id) chosenIds.add(Number.parseInt(id, 10));
        });
      }
      if (Array.isArray(spec.aircraft_details)) {
        spec.aircraft_details.forEach(d => {
          if (d.aircraft_id || d.id) chosenIds.add(Number.parseInt(d.aircraft_id || d.id, 10));
          if (d.registration_number) chosenRegs.add(d.registration_number.trim().toUpperCase());
        });
      }
    }
  }

  if (chosenIds.size > 0 || chosenRegs.size > 0) {
    let existingSpec = existingApp.specific_needs;
    if (typeof existingSpec === 'string') {
      try { existingSpec = JSON.parse(existingSpec); } catch (e) { existingSpec = {}; }
    }
    const extendFromContractId = existingSpec?.extend_from_contract_id
      ? Number.parseInt(existingSpec.extend_from_contract_id, 10)
      : null;

    const reqStart = payload.start_date ? new Date(payload.start_date) : null;
    const reqEnd = payload.end_date ? new Date(payload.end_date) : null;

    const conflictingApps = await prisma.rental_applications.findMany({
      where: {
        id: { not: appId },
        tenant_id: existingApp.tenant_id,
        status: { notIn: ['Ditolak', 'Rejected', 'Batal', 'Cancelled', 'Selesai', 'Expired'] }
      },
      select: {
        id: true,
        application_number: true,
        contract_id: true,
        status: true,
        start_date: true,
        end_date: true,
        specific_needs: true
      }
    });

    for (const cApp of conflictingApps) {
      if (extendFromContractId && cApp.contract_id === extendFromContractId) {
        continue;
      }
      if (reqStart && reqEnd && cApp.start_date && cApp.end_date) {
        const cStart = new Date(cApp.start_date);
        const cEnd = new Date(cApp.end_date);
        if (cEnd < reqStart || cStart > reqEnd) {
          continue;
        }
      }
      let cSpec = cApp.specific_needs;
      if (typeof cSpec === 'string') {
        try { cSpec = JSON.parse(cSpec); } catch (e) {}
      }
      if (cSpec) {
        const cIds = new Set();
        const cRegs = new Set();
        if (cSpec.aircraft_id) cIds.add(Number.parseInt(cSpec.aircraft_id, 10));
        if (cSpec.registration_number) cRegs.add(cSpec.registration_number.trim().toUpperCase());
        if (Array.isArray(cSpec.aircraft_ids)) {
          cSpec.aircraft_ids.forEach(id => {
            if (id) cIds.add(Number.parseInt(id, 10));
          });
        }
        if (Array.isArray(cSpec.aircraft_details)) {
          cSpec.aircraft_details.forEach(d => {
            if (d.aircraft_id || d.id) cIds.add(Number.parseInt(d.aircraft_id || d.id, 10));
            if (d.registration_number) cRegs.add(d.registration_number.trim().toUpperCase());
          });
        }

        // Cek irisan (conflict detection)
        let hasConflict = false;
        let conflictIdentifier = null;
        for (const cid of chosenIds) {
          if (cIds.has(cid)) {
            hasConflict = true;
            conflictIdentifier = `ID ${cid}`;
            break;
          }
        }
        if (!hasConflict) {
          for (const creg of chosenRegs) {
            if (cRegs.has(creg)) {
              hasConflict = true;
              conflictIdentifier = creg;
              break;
            }
          }
        }

        if (hasConflict) {
          const err = new Error(`Armada ${conflictIdentifier || 'tersebut'} sedang terhubung / digunakan pada permohonan lain (${cApp.application_number || 'ID ' + cApp.id} - Status: ${cApp.status}). Silakan pilih armada lain.`);
          err.statusCode = 400;
          throw err;
        }
      }
    }
  }

  const updateData = {
    application_type: payload.application_type,
    asset_id: selectedAssetIds[0] || null,
    specific_needs: payload.specific_needs,
    start_date: payload.start_date ? new Date(payload.start_date) : null,
    end_date: payload.end_date ? new Date(payload.end_date) : null,
    status: 'Menunggu Validasi Admin'
  };

  if (contractId) {
    updateData.contract_id = contractId;
  }

  // Update the rental application with new details & sync multi-room pivot
  const updatedApp = await prisma.$transaction(async (tx) => {
    await tx.rental_application_assets.deleteMany({
      where: { rental_application_id: appId }
    });
    if (selectedAssets.length > 0) {
      await tx.rental_application_assets.createMany({
        data: selectedAssets.map((a) => ({
          rental_application_id: appId,
          asset_id: a.id,
          luas: a.luas || null,
          tarif_satuan: a.master_tariffs ? Number(a.master_tariffs.tarif) : null
        }))
      });
    }

    return await tx.rental_applications.update({
      where: { id: appId },
      data: updateData,
      include: {
        tenants: true,
        assets: { include: { master_tariffs: true } },
        rental_application_assets: {
          include: { assets: { include: { master_tariffs: true } } }
        },
        contracts: true
      }
    });
  });

  return updatedApp;
};

const getTariffForAircraftType = async (typeId) => {
  if (!typeId) return 0;
  const masterTariff = await prisma.master_tariffs.findFirst({
    where: { aircraft_type_id: Number.parseInt(typeId, 10) }
  });
  return masterTariff ? Number(masterTariff.tarif) : 0;
};

const calculateFromAircraftDetails = async (aircraftDetails) => {
  let total = 0;
  for (const detail of aircraftDetails) {
    total += await getTariffForAircraftType(detail.aircraft_type_id);
  }
  return total;
};

const calculateFromAircraftIds = async (aircraftIds) => {
  let total = 0;
  for (const acId of aircraftIds) {
    const aircraft = await prisma.aircrafts.findUnique({
      where: { id: Number.parseInt(acId, 10) }
    });
    total += await getTariffForAircraftType(aircraft?.aircraft_type_id);
  }
  return total;
};

const calculateHanggarTariff = async (specificNeeds) => {
  if (!specificNeeds) return 0;

  const parsed = safeJsonParse(specificNeeds, {});

  if (Array.isArray(parsed.aircraft_details)) {
    return calculateFromAircraftDetails(parsed.aircraft_details);
  }
  if (Array.isArray(parsed.aircraft_ids)) {
    return calculateFromAircraftIds(parsed.aircraft_ids);
  }

  return 0;
};

const calculateContractAmounts = async (application, asset) => {
  if (!application.start_date || !application.end_date) {
    return { totalAmount: 0, tarifSatuan: 0 };
  }

  const startDate = new Date(application.start_date);
  const endDate = new Date(application.end_date);
  const diffTime = Math.abs(endDate.getTime() - startDate.getTime());
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

  let diffMonths = (endDate.getFullYear() - startDate.getFullYear()) * 12 + (endDate.getMonth() - startDate.getMonth());
  if (endDate.getDate() > startDate.getDate()) {
    diffMonths += 1;
  }
  const months = Math.max(1, diffMonths);

  const isHanggar = asset.jenis_aset?.toLowerCase().includes('hanggar');
  const isApron = asset.jenis_aset?.toLowerCase().includes('apron');
  if (isHanggar && application.specific_needs) {
    const totalTarifPerMalam = await calculateHanggarTariff(application.specific_needs);
    return {
      totalAmount: diffDays * totalTarifPerMalam,
      tarifSatuan: totalTarifPerMalam
    };
  }
  if (isApron) {
    const spec = typeof application.specific_needs === 'string'
      ? JSON.parse(application.specific_needs || '{}')
      : (application.specific_needs || {});
    const aircraftCount = Math.max(1, Array.isArray(spec.aircraft_ids) ? spec.aircraft_ids.length : (Array.isArray(spec.aircraft_details) ? spec.aircraft_details.length : 1));
    let apronRate = 2000000;
    if (asset.master_tariff_id) {
      const mt = await prisma.master_tariffs.findUnique({ where: { id: Number.parseInt(asset.master_tariff_id, 10) } });
      if (mt?.tarif) apronRate = Number(mt.tarif);
    }
    const totalTarifPerMalam = apronRate * aircraftCount;
    return {
      totalAmount: Math.max(1, diffDays) * totalTarifPerMalam,
      tarifSatuan: totalTarifPerMalam
    };
  }

  if (asset.master_tariff_id) {
    const masterTariff = await prisma.master_tariffs.findUnique({
      where: { id: Number.parseInt(asset.master_tariff_id, 10) }
    });
    if (masterTariff) {
      const tarifSatuan = Number(masterTariff.tarif);
      const satuanLower = masterTariff.satuan?.toLowerCase() || '';
      const isPerM2 = satuanLower.includes('m2') || satuanLower.includes('m²');
      const totalAmount = isPerM2
        ? months * tarifSatuan * (asset.luas || 1)
        : months * tarifSatuan;
      return { totalAmount, tarifSatuan };
    }
  }

  return { totalAmount: 0, tarifSatuan: 0 };
};

exports.approveAndDraftContract = async (id, _user) => {
  const application = await prisma.rental_applications.findUnique({
    where: { id: Number.parseInt(id, 10) },
    include: {
      tenants: true,
      assets: { include: { master_tariffs: true } },
      rental_application_assets: {
        include: { assets: { include: { master_tariffs: true } } }
      }
    }
  });

  if (!application) throw new Error('Application not found');
  if (['Selesai', 'Expired', 'Ditolak', 'Rejected', 'Batal', 'Dibatalkan', 'Cancelled'].includes(application.status)) {
    throw new Error(`Permohonan berstatus "${application.status}" tidak dapat diproses menjadi kontrak.`);
  }
  if (application.status === 'Disetujui' || application.contract_id) {
    throw new Error('Application is already approved or has a contract');
  }

  const assetItems = (application.rental_application_assets && application.rental_application_assets.length > 0)
    ? application.rental_application_assets.map((item) => item.assets).filter(Boolean)
    : (application.assets ? [application.assets] : []);

  // We need asset details to draft the contract
  if (assetItems.length === 0) {
    throw new Error('Asset must be assigned before approval');
  }

  const asset = assetItems[0];
  const tenant = application.tenants;

  // Generate draft contract number
  const contractNum = await generateContractNumber(asset.jenis_aset, tenant.nama_perusahaan);
  let totalAmount = 0;
  let totalLuas = 0;
  let tarifSatuan = 0;
  const contractAssetRows = [];

  for (const itemAsset of assetItems) {
    const calc = await calculateContractAmounts(application, itemAsset);
    totalAmount += Number(calc.totalAmount || 0);
    totalLuas += Number(itemAsset.luas || 0);
    if (!tarifSatuan && calc.tarifSatuan) tarifSatuan = Number(calc.tarifSatuan);
    contractAssetRows.push({
      asset_id: itemAsset.id,
      luas: itemAsset.luas || null,
      tarif_satuan: calc.tarifSatuan || null,
      subtotal: calc.totalAmount || 0
    });
  }

  // Start transaction to update application and create draft contract
  return await prisma.$transaction(async (tx) => {
    // 1. Create Draft Contract
    const draftContract = await tx.contracts.create({
      data: {
        contract_number: contractNum,
        contract_type: application.application_type?.includes('Perpanjangan') ? 'Perpanjangan' : 'Sewa Baru',
        tenant_id: tenant.id,
        asset_id: asset.id,
        status: 'Draft',
        start_date: application.start_date,
        end_date: application.end_date,
        jenis_pemanfaatan: application.purpose,
        luas: totalLuas || asset.luas,
        tarif_satuan: tarifSatuan,
        periode_pembayaran: 'Sekaligus di Awal',
        total_amount: totalAmount,
      }
    });

    await tx.contract_assets.createMany({
      data: contractAssetRows.map((row) => ({
        contract_id: draftContract.id,
        ...row
      }))
    });

    // 2. Update Application Status & link contract
    return await tx.rental_applications.update({
      where: { id: Number.parseInt(id, 10) },
      data: {
        status: 'Draft Kontrak',
        contract_id: draftContract.id
      },
      include: {
        contracts: {
          include: {
            contract_assets: { include: { assets: true } }
          }
        },
        tenants: true,
        assets: true,
        rental_application_assets: { include: { assets: true } }
      }
    });
  });
};

exports.getApplicationsByTenant = async (tenantId) => {
  return await prisma.rental_applications.findMany({
    where: { tenant_id: Number.parseInt(tenantId, 10) },
    include: {
      tenants: true,
      assets: {
        include: { master_tariffs: true }
      },
      rental_application_assets: {
        include: { assets: { include: { master_tariffs: true } } }
      },
      contracts: {
        include: {
          tenants: true,
          assets: {
            include: { master_tariffs: true }
          },
          contract_assets: {
            include: { assets: { include: { master_tariffs: true } } }
          },
          invoices: {
            orderBy: { id: 'asc' }
          }
        }
      }
    },
    orderBy: { id: 'desc' }
  });
};

exports.getAllApplications = async (airportId, miniAirportId) => {
  const allApps = await prisma.rental_applications.findMany({
    include: {
      tenants: true,
      assets: {
        include: { master_tariffs: true }
      },
      rental_application_assets: {
        include: { assets: { include: { master_tariffs: true } } }
      },
      contracts: {
        include: {
          tenants: true,
          assets: {
            include: { master_tariffs: true }
          },
          contract_assets: {
            include: { assets: { include: { master_tariffs: true } } }
          },
          invoices: {
            orderBy: { id: 'asc' }
          }
        }
      }
    },
    orderBy: { id: 'desc' }
  });

  if (miniAirportId) {
    if (miniAirportId === 'ALL_MINI') {
      return allApps.filter((app) => (app.application_type || '').toLowerCase().includes('mini'));
    }
    const targetMiniId = Number.parseInt(miniAirportId, 10);
    return allApps.filter((app) => {
      const isMini = (app.application_type || '').toLowerCase().includes('mini');
      if (!isMini) return false;

      let spec = app.specific_needs;
      if (typeof spec === 'string') {
        try { spec = JSON.parse(spec); } catch (e) { spec = {}; }
      }

      const appMiniId = spec?.mini_airport_id || spec?.airport_id;
      return Number(appMiniId) === targetMiniId;
    });
  }

  if (airportId) {
    const targetAirportId = Number.parseInt(airportId, 10);
    return allApps.filter((app) => {
      const isMini = (app.application_type || '').toLowerCase().includes('mini');
      if (isMini) return false;

      if (app.assets?.airport_id) {
        return Number(app.assets.airport_id) === targetAirportId;
      }
      return true;
    });
  }

  return allApps;
};

exports.getApplicationById = async (id) => {
  const app = await prisma.rental_applications.findUnique({
    where: { id: Number.parseInt(id, 10) },
    include: {
      tenants: true,
      assets: {
        include: { master_tariffs: true }
      },
      rental_application_assets: {
        include: {
          assets: {
            include: { master_tariffs: true }
          }
        }
      },
      contracts: {
        include: {
          tenants: true,
          assets: {
            include: { master_tariffs: true }
          },
          contract_assets: {
            include: {
              assets: {
                include: { master_tariffs: true }
              }
            }
          },
          invoices: {
            include: {
              tenants: true,
              contracts: {
                include: {
                  tenants: true,
                  assets: true
                }
              }
            },
            orderBy: { id: 'asc' }
          }
        }
      }
    }
  });
  if (!app) throw new Error('Application not found');
  
  if (app.specific_needs && Array.isArray(app.specific_needs.aircraft_ids) && app.specific_needs.aircraft_ids.length > 0) {
    const aircraftIds = app.specific_needs.aircraft_ids.map(aid => Number.parseInt(aid, 10));
    const aircrafts = await prisma.aircrafts.findMany({
      where: { id: { in: aircraftIds } },
      include: {
        aircraft_types: {
          include: {
            master_tariffs: true
          }
        }
      }
    });
    
    app.specific_needs.aircraft_details = aircrafts;
  }
  
  app.requires_payung = await checkAppRequiresPayung(app);

  return app;
};

const checkAppRequiresPayung = async (app) => {
  const appTypeLower = (app.application_type || '').toLowerCase();
  const assetJenisLower = (app.assets?.jenis_aset || '').toLowerCase();
  const isRuangan = appTypeLower.includes('ruang') || (assetJenisLower.includes('ruang') && !appTypeLower.includes('hanggar') && !appTypeLower.includes('apron'));
  if (isRuangan) return false;

  const isAviation = Boolean(
    appTypeLower.includes('hanggar') ||
    appTypeLower.includes('apron') ||
    appTypeLower.includes('hybrid') ||
    app.assets?.kategori?.toLowerCase().includes('hanggar') ||
    app.assets?.kategori?.toLowerCase().includes('apron') ||
    isPayungContract(app.contracts?.contract_type)
  );
  if (!isAviation) return false;

  if (['Menunggu TTD Kontrak Payung', 'Menunggu Pengesahan Kadis', 'Perlu Revisi', 'Revisi'].includes(app.status)) {
    return true;
  }

  // If the linked Payung contract is already active & not expired, repeat booking skips Step 3
  if (isPayungContract(app.contracts?.contract_type)) {
    const cStatus = (app.contracts?.status || '').toLowerCase();
    const isContractActive = ['aktif', 'active', 'signed'].includes(cStatus);
    if (isContractActive) return false;
    return true;
  }

  const activePayung = await prisma.contracts.findFirst({
    where: {
      tenant_id: app.tenant_id,
      contract_type: { contains: 'Payung', mode: 'insensitive' },
      status: { in: ['Aktif', 'Active', 'Signed'] },
      OR: [{ end_date: null }, { end_date: { gte: new Date() } }]
    }
  });
  return !activePayung;
};

const validateHangarCapacity = async (app, finalAssetId) => {
  const asset = await prisma.assets.findUnique({ where: { id: finalAssetId } });
  if (!isHanggarLocation(asset?.jenis_aset)) return;

  let requestedArea = 0;
  if (app.specific_needs && Array.isArray(app.specific_needs.aircraft_ids)) {
    for (const acId of app.specific_needs.aircraft_ids) {
      const aircraft = await prisma.aircrafts.findUnique({
        where: { id: Number.parseInt(acId, 10) },
        include: { aircraft_types: true }
      });
      if (aircraft?.aircraft_types) {
        requestedArea += Number.parseFloat(aircraft.aircraft_types.luas_efektif_m2 || 0);
      }
    }
  }

  const capacity = await assetService.getHangarCapacity(finalAssetId, app.id);
  if (requestedArea > capacity.remainingArea) {
    throw new Error(`Kapasitas Hanggar tidak mencukupi. Sisa ruang: ${capacity.remainingArea} m2, Dibutuhkan: ${requestedArea} m2.`);
  }
};

const createNewRentalContract = async (app, finalAssetId) => {
  const appWithRooms = await prisma.rental_applications.findUnique({
    where: { id: app.id },
    include: {
      rental_application_assets: {
        include: { assets: { include: { master_tariffs: true } } }
      }
    }
  });

  const primaryAsset = await prisma.assets.findUnique({
    where: { id: finalAssetId },
    include: { master_tariffs: true }
  });
  const assetItems = (appWithRooms?.rental_application_assets && appWithRooms.rental_application_assets.length > 0)
    ? appWithRooms.rental_application_assets.map((r) => r.assets).filter(Boolean)
    : (primaryAsset ? [primaryAsset] : []);

  const tenant = await prisma.tenants.findUnique({
    where: { id: app.tenant_id }
  });

  const contractNum = await generateContractNumber(primaryAsset?.jenis_aset || 'Ruangan', tenant?.nama_perusahaan);
  let totalAmount = 0;
  let totalLuas = 0;
  let tarifSatuan = 0;
  const contractAssetRows = [];

  for (const itemAsset of assetItems) {
    const calc = await calculateContractAmounts(app, itemAsset);
    totalAmount += Number(calc.totalAmount || 0);
    totalLuas += Number(itemAsset.luas || 0);
    if (!tarifSatuan && calc.tarifSatuan) tarifSatuan = Number(calc.tarifSatuan);
    contractAssetRows.push({
      asset_id: itemAsset.id,
      luas: itemAsset.luas || null,
      tarif_satuan: calc.tarifSatuan || null,
      subtotal: calc.totalAmount || 0
    });
  }

  const roomNames = assetItems.map((a) => a.nama_aset).filter(Boolean).join(', ');
  return await prisma.$transaction(async (tx) => {
    const created = await tx.contracts.create({
      data: {
        contract_number: contractNum,
        contract_type: app.application_type?.includes('Perpanjangan') ? 'Perpanjangan' : 'Sewa Baru',
        tenant_id: app.tenant_id,
        asset_id: finalAssetId,
        status: 'Menunggu TTD Tenant',
        start_date: app.start_date,
        end_date: app.end_date,
        jenis_pemanfaatan: app.purpose || `Sewa Ruangan - ${roomNames || primaryAsset?.nama_aset || 'Aset'}`,
        luas: totalLuas || primaryAsset?.luas,
        tarif_satuan: tarifSatuan,
        periode_pembayaran: 'Sekaligus di Awal',
        total_amount: totalAmount
      }
    });

    if (contractAssetRows.length > 0) {
      await tx.contract_assets.createMany({
        data: contractAssetRows.map((row) => ({
          contract_id: created.id,
          ...row
        }))
      });
    }
    return created;
  });
};

exports.updateApplicationStatus = async (id, status, assetIdOverride, allocatedStand, locationSegments) => {
  const app = await exports.getApplicationById(id);
  if (['Selesai', 'Expired', 'Ditolak', 'Rejected', 'Batal', 'Dibatalkan', 'Cancelled'].includes(app.status)) {
    throw new Error(`Permohonan berstatus terminal "${app.status}" tidak dapat diubah lagi.`);
  }
  const updateData = { status };
  if (assetIdOverride) {
    updateData.asset_id = Number.parseInt(assetIdOverride, 10);
  }

  let parsedSpec = app.specific_needs;
  if (typeof parsedSpec === 'string') {
    try { parsedSpec = JSON.parse(parsedSpec); } catch (e) { parsedSpec = {}; }
  } else if (!parsedSpec) {
    parsedSpec = {};
  }

  if (Array.isArray(locationSegments) && locationSegments.length > 0) {
    parsedSpec = { ...parsedSpec, location_segments: locationSegments };
    updateData.specific_needs = parsedSpec;
    if (!updateData.asset_id && locationSegments[0]?.asset_id) {
      updateData.asset_id = Number.parseInt(locationSegments[0].asset_id, 10);
    }
  }

  const isMini = (app.application_type || '').toLowerCase().includes('mini');
  const isRuangan = (app.application_type || '').toLowerCase().includes('ruang') ||
                    ((app.assets?.jenis_aset || '').toLowerCase().includes('ruang') && !(app.application_type || '').toLowerCase().includes('hanggar'));
  const isHangar = !isRuangan && (
                   (app.application_type || '').toLowerCase().includes('hanggar') || 
                   (app.assets?.kategori || '').toLowerCase().includes('hanggar') || 
                   isPayungContract(app.contracts?.contract_type)
  );

  if (isMini) {
    if (status === 'Aktif' || status === 'Approved') {
      updateData.status = 'Aktif';
    }
    // Pastikan contract_id terhubung ke Kontrak Payung aktif jika belum tersambung
    if (!app.contract_id && !updateData.contract_id) {
      const activePayung = await prisma.contracts.findFirst({
        where: {
          tenant_id: app.tenant_id,
          contract_type: { contains: 'Payung', mode: 'insensitive' },
          status: { in: ['Aktif', 'Active'] }
        },
        orderBy: { created_at: 'desc' }
      });
      if (activePayung) {
        updateData.contract_id = activePayung.id;
      }
    }
    if (allocatedStand) {
      let spec = app.specific_needs;
      if (typeof spec === 'string') {
        try { spec = JSON.parse(spec); } catch (e) { spec = {}; }
      } else if (!spec) {
        spec = {};
      }
      spec.allocated_stand = allocatedStand;
      updateData.specific_needs = spec;
    }
  } else if (status === 'Aktif' && isHangar) {
    const activeSegments = Array.isArray(parsedSpec?.location_segments) ? parsedSpec.location_segments : [];
    if (activeSegments.length > 0) {
      const uniqueAssetIds = [...new Set(activeSegments.map(s => Number.parseInt(s.asset_id, 10)).filter(Boolean))];
      for (const segAssetId of uniqueAssetIds) {
        await validateHangarCapacity(app, segAssetId);
      }
    } else {
      const finalAssetId = assetIdOverride ? Number.parseInt(assetIdOverride, 10) : app.asset_id;
      if (finalAssetId) {
        await validateHangarCapacity(app, finalAssetId);
      }
    }
  } else if (status === 'Approved' || status === 'Draft Kontrak') {
    const finalAssetId = assetIdOverride ? Number.parseInt(assetIdOverride, 10) : app.asset_id;
    if (!finalAssetId) throw new Error('Asset ID must be assigned before approval');

    if (isHangar) {
      await validateHangarCapacity(app, finalAssetId);
      updateData.status = 'Aktif';
    } else {
      const newContract = await createNewRentalContract(app, finalAssetId);
      updateData.contract_id = newContract.id;
      updateData.status = 'Draft Kontrak';
    }
  }

  return await prisma.rental_applications.update({
    where: { id: Number.parseInt(id, 10) },
    data: updateData,
    include: {
      assets: {
        include: {
          master_tariffs: true
        }
      },
      tenants: true,
      contracts: {
        include: {
          tenants: true,
          assets: true
        }
      }
    }
  });
};

exports.getApprovedApplications = async () => {
  return await prisma.rental_applications.findMany({
    where: { 
      status: { in: ['Signed', 'Aktif'] },
      application_type: {
        in: [
          'Sewa Hanggar',
          'Sewa Apron',
          'Hybrid',
          'Sewa Hybrid',
          'Sewa Hanggar & Apron (Hybrid)',
          'Sewa Hanggar & Apron',
          'Perpanjangan Sewa Hanggar',
          'Perpanjangan Sewa Apron',
          'Perpanjangan Sewa Hybrid'
        ]
      }
    }, // Signed / Aktif Hanggar & Apron applications can be checked in by Petugas Mozes
    include: {
      tenants: true,
      assets: {
        include: { master_tariffs: true }
      },
      contracts: true
    },
    orderBy: { created_at: 'desc' }
  });
};

exports.updateSignature = async (id, filePath) => {
  const appId = Number.parseInt(id, 10);
  const existing = await prisma.rental_applications.findUnique({ where: { id: appId } });
  if (!existing) {
    const err = new Error('Permohonan tidak ditemukan');
    err.statusCode = 404;
    throw err;
  }
  if (['Ditolak', 'Rejected', 'Dibatalkan'].includes(existing.status)) {
    const err = new Error(`Permohonan berstatus ${existing.status} tidak dapat ditandatangani`);
    err.statusCode = 400;
    throw err;
  }

  return await prisma.rental_applications.update({
    where: { id: appId },
    data: { 
      signed_document_url: filePath,
      status: 'Aktif'
    },
    include: {
      tenants: true
    }
  });
};

exports.uploadOfficialLetter = async (id, filePath) => {
  return await prisma.rental_applications.update({
    where: { id: Number.parseInt(id, 10) },
    data: { official_letter_url: filePath },
    include: { tenants: true, contracts: true, assets: true }
  });
};

// =========================================================================
// FITUR PERPANJANGAN MASA SEWA (LEASE EXTENSION & ASSET RELOCATION)
// =========================================================================

exports.requestExtension = async (applicationId, tenantId, payload) => {
  const { requested_end_date, reason } = payload;
  if (!requested_end_date) {
    throw new Error('Tanggal akhir perpanjangan (requested_end_date) wajib diisi');
  }
  if (!reason || !reason.trim()) {
    throw new Error('Alasan perpanjangan sewa wajib diisi');
  }

  const app = await prisma.rental_applications.findUnique({
    where: { id: parseInt(applicationId) },
    include: { tenants: true, assets: true, contracts: true }
  });

  if (!app) {
    throw new Error('Permohonan sewa tidak ditemukan');
  }

  if (['Selesai', 'Expired', 'Ditolak', 'Rejected', 'Batal', 'Dibatalkan', 'Cancelled'].includes(app.status)) {
    throw new Error(`Permohonan berstatus "${app.status}" tidak dapat diproses perpanjangannya.`);
  }

  if (app.contracts && ['Terminated', 'Dibatalkan', 'Rejected', 'Ditolak', 'Selesai', 'Expired'].includes(app.contracts.status)) {
    throw new Error(`Kontrak terkait berstatus "${app.contracts.status}" sehingga perpanjangan tidak dapat diproses.`);
  }

  if (tenantId && app.tenant_id !== parseInt(tenantId)) {
    throw new Error('Anda tidak memiliki izin untuk permohonan ini');
  }

  const currentEndWit = getWitDateParts(app.end_date ? new Date(app.end_date) : new Date());
  const newEndWit = getWitDateParts(new Date(requested_end_date));

  if (newEndWit.startOfDayUtc.getTime() <= currentEndWit.startOfDayUtc.getTime()) {
    throw new Error(`Tanggal perpanjangan (${requested_end_date}) harus lebih besar dari tanggal akhir sewa saat ini (${app.end_date ? currentEndWit.dateKey : 'N/A'})`);
  }

  const diffTime = newEndWit.startOfDayUtc.getTime() - currentEndWit.startOfDayUtc.getTime();
  const additionalDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

  const spec = safeJsonParse(app.specific_needs, {});

  spec.extension_request = {
    status: 'Pending',
    original_end_date: app.end_date ? currentEndWit.dateKey : null,
    requested_end_date: requested_end_date,
    additional_days: additionalDays,
    reason: reason.trim(),
    requested_at: new Date().toISOString()
  };

  const updatedApp = await prisma.rental_applications.update({
    where: { id: parseInt(applicationId) },
    data: {
      specific_needs: spec
    },
    include: { tenants: true, assets: true, contracts: true }
  });

  return updatedApp;
};

const extractAppRegistrations = async (app, spec) => {
  const regs = new Set();
  if (Array.isArray(spec?.aircraft_details)) {
    spec.aircraft_details.forEach((d) => {
      if (d?.registration_number) regs.add(String(d.registration_number).trim().toUpperCase());
    });
  }
  if (regs.size === 0 && Array.isArray(spec?.aircraft_ids) && spec.aircraft_ids.length > 0) {
    const aircrafts = await prisma.aircrafts.findMany({
      where: { id: { in: spec.aircraft_ids.map((id) => parseInt(id, 10)).filter(Boolean) } },
      select: { registration_number: true }
    });
    aircrafts.forEach((a) => {
      if (a.registration_number) regs.add(String(a.registration_number).trim().toUpperCase());
    });
  }
  return [...regs];
};

const resolveApplicationArea = async (spec) => {
  if (Array.isArray(spec?.aircraft_details) && spec.aircraft_details.length > 0) {
    let area = 0;
    for (const detail of spec.aircraft_details) {
      const val = Number.parseFloat(detail?.luas_efektif_m2 || detail?.aircraft_types?.luas_efektif_m2 || 0);
      if (val > 0) area += val;
    }
    if (area > 0) return area;
  }

  if (Array.isArray(spec?.aircraft_ids) && spec.aircraft_ids.length > 0) {
    const ids = spec.aircraft_ids.map((id) => Number.parseInt(id, 10)).filter(Number.isFinite);
    if (ids.length > 0) {
      const aircraftRows = await prisma.aircrafts.findMany({
        where: { id: { in: ids } },
        include: { aircraft_types: true }
      });
      if (aircraftRows.length > 0) {
        return aircraftRows.reduce(
          (sum, ac) => sum + Number.parseFloat(ac?.aircraft_types?.luas_efektif_m2 || 250),
          0
        );
      }
      return ids.length * 250;
    }
  }

  return 250;
};

exports.getPendingExtensions = async (airportId) => {
  let whereClause = {
    status: {
      in: ['Aktif', 'Active', 'Approved', 'Disetujui', 'Signed', 'Draft Kontrak']
    }
  };

  const apps = await prisma.rental_applications.findMany({
    where: whereClause,
    include: {
      tenants: true,
      assets: {
        include: { master_tariffs: true }
      },
      contracts: true
    },
    orderBy: { updated_at: 'desc' }
  });

  const pendingApps = apps.filter(app => {
    const spec = safeJsonParse(app.specific_needs, {});
    return spec.extension_request && spec.extension_request.status === 'Pending';
  });

  const activeLogs = await prisma.operational_logs.findMany({
    where: { exit_time: null },
    select: { registration_number: true, parking_location: true }
  });
  const activeLogMap = new Map(
    activeLogs.map((l) => [String(l.registration_number || '').trim().toUpperCase(), l.parking_location || 'Hanggar'])
  );

  const enriched = [];
  for (const app of pendingApps) {
    const spec = safeJsonParse(app.specific_needs, {});
    const regs = await extractAppRegistrations(app, spec);
    const activeLocations = regs.map((r) => activeLogMap.get(r)).filter(Boolean);
    const isPhysicallyInHangar = activeLocations.some((loc) => loc.toLowerCase().includes('hanggar'));

    // Cek apakah pada rentang tanggal perpanjangan sudah ada armada/penyewa lain yang memesan aset ini
    let extensionConflict = {
      has_booking: false,
      is_capacity_full: false,
      overlapping_count: 0,
      conflicting_bookings: []
    };

    const extReq = spec.extension_request;
    const extStartRaw = extReq?.original_end_date || app.end_date;
    const extEndRaw = extReq?.requested_end_date;

    if (app.asset_id && extStartRaw && extEndRaw) {
      const extStart = new Date(extStartRaw);
      const extEnd = new Date(extEndRaw);

      const overlappingApps = await prisma.rental_applications.findMany({
        where: {
          id: { not: app.id },
          asset_id: app.asset_id,
          status: {
            in: [
              'Aktif', 'Active', 'Approved', 'Disetujui', 'Signed',
              'Draft Kontrak', 'Menunggu Validasi Admin'
            ]
          },
          AND: [
            { start_date: { lte: extEnd } },
            {
              OR: [
                { end_date: null },
                { end_date: { gte: extStart } }
              ]
            }
          ]
        },
        include: {
          tenants: { select: { nama_perusahaan: true } }
        },
        orderBy: { start_date: 'asc' }
      });

      const isHangarAsset = isHanggarLocation(app.assets?.jenis_aset);
      let isCapacityFull = false;

      if (overlappingApps.length > 0) {
        if (!isHangarAsset) {
          isCapacityFull = true;
        } else {
          const totalArea = Number(app.assets?.luas || 0);
          const applicantArea = await resolveApplicationArea(spec);

          let usedArea = 0;
          for (const ov of overlappingApps) {
            const ovSpec = typeof ov.specific_needs === 'string'
              ? (() => { try { return JSON.parse(ov.specific_needs); } catch { return {}; } })()
              : (ov.specific_needs || {});
            usedArea += await resolveApplicationArea(ovSpec);
          }
          isCapacityFull = totalArea > 0 ? (usedArea + applicantArea) > totalArea : true;
        }
      }

      extensionConflict = {
        has_booking: overlappingApps.length > 0,
        is_capacity_full: isCapacityFull,
        overlapping_count: overlappingApps.length,
        conflicting_bookings: overlappingApps.map((ov) => ({
          id: ov.id,
          application_number: ov.application_number,
          tenant_name: ov.tenants?.nama_perusahaan || 'Penyewa Lain',
          start_date: ov.start_date,
          end_date: ov.end_date,
          status: ov.status
        }))
      };
    }

    enriched.push({
      ...app,
      is_physically_in_hangar: isPhysicallyInHangar,
      active_parking_location: activeLocations[0] || null,
      extension_conflict: extensionConflict
    });
  }

  // Prioritaskan pesawat yang sudah masuk/dibongkar di hanggar di urutan teratas
  enriched.sort((a, b) => Number(b.is_physically_in_hangar) - Number(a.is_physically_in_hangar));
  return enriched;
};

exports.getAssetAvailabilityForExtension = async (airportId, startDateStr, endDateStr, excludeApplicationId = null, category = null) => {
  const startDate = startDateStr ? new Date(startDateStr) : new Date();
  const endDate = endDateStr ? new Date(endDateStr) : new Date(startDate.getTime() + 7 * 86400000);

  // 1. Dapatkan detail permohonan yang sedang di-review perpanjangannya jika excludeApplicationId ada
  let applicantApp = null;
  if (excludeApplicationId) {
    applicantApp = await prisma.rental_applications.findUnique({
      where: { id: parseInt(excludeApplicationId) },
      include: { assets: true, tenants: true }
    });
  }

  // Tentukan apakah permohonan ini bertipe Aviasi (Hanggar/Apron) atau Sewa Ruangan (Office, Gudang, Konter, Lahan, dsb.)
  let isAviation = true;
  if (category) {
    isAviation = ['HANGGAR', 'APRON', 'AVIATION'].includes(category.toUpperCase());
  } else if (applicantApp) {
    const ja = (applicantApp.assets?.jenis_aset || '').toLowerCase();
    const at = (applicantApp.application_type || '').toLowerCase();
    const isHangarOrApron = ja === 'hanggar' || ja === 'apron' || at.includes('hanggar') || at.includes('apron');
    isAviation = isHangarOrApron;
  }

  const applicantSpecForAirport = safeJsonParse(applicantApp?.specific_needs, {});
  const effectiveAirportId = airportId || applicantApp?.assets?.airport_id || applicantSpecForAirport?.airport_id || applicantSpecForAirport?.mini_airport_id || null;

  // 2. Cari semua permohonan aktif yang beririsan dengan rentang tanggal perpanjangan
  const allOverlappingApps = await prisma.rental_applications.findMany({
    where: {
      status: {
        in: [
          'Aktif', 'Active', 'Approved', 'Disetujui', 'Signed',
          'Draft Kontrak', 'Menunggu Validasi Admin'
        ]
      },
      AND: [
        { start_date: { lte: endDate } },
        {
          OR: [
            { end_date: null },
            { end_date: { gte: startDate } }
          ]
        }
      ]
    },
    include: { tenants: true }
  });

  // JALUR A: SEWA RUANGAN & FASILITAS LAIN (Bukan Hanggar / Apron)
  if (!isAviation) {
    let whereAsset = {
      jenis_aset: { notIn: ['Hanggar', 'Apron'] }
    };
    if (effectiveAirportId) {
      whereAsset.airport_id = parseInt(effectiveAirportId);
    }

    const roomAssets = await prisma.assets.findMany({
      where: whereAsset,
      include: { master_tariffs: true, airports: true },
      orderBy: { id: 'asc' }
    });

    // Pastikan aset saat ini ada di dalam daftar meskipun beda airport_id
    if (applicantApp?.assets && !roomAssets.some(a => a.id === applicantApp.assets.id)) {
      roomAssets.unshift(applicantApp.assets);
    }

    const results = [];
    for (const asset of roomAssets) {
      // Periksa apakah ruangan ini dipakai oleh penyewa lain pada periode tersebut
      let isConflicting = false;
      let conflictingTenant = null;
      let conflictingAppNumber = null;

      for (const app of allOverlappingApps) {
        if (excludeApplicationId && app.id === parseInt(excludeApplicationId)) {
          continue;
        }

        const spec = safeJsonParse(app.specific_needs, {});

        let effectiveAssetId = app.asset_id;
        if (Array.isArray(spec.relocations) && spec.relocations.length > 0) {
          for (const rel of spec.relocations) {
            const relFrom = rel.effective_from ? new Date(rel.effective_from) : null;
            const relTo = rel.effective_to ? new Date(rel.effective_to) : null;
            if (relFrom && relTo && startDate <= relTo && endDate >= relFrom) {
              effectiveAssetId = parseInt(rel.new_asset_id);
            }
          }
        }

        if (effectiveAssetId === asset.id) {
          isConflicting = true;
          conflictingTenant = app.tenants?.nama_perusahaan || 'Penyewa Lain';
          conflictingAppNumber = app.application_number;
          break;
        }
      }

      const isCurrent = applicantApp ? applicantApp.asset_id === asset.id : false;

      results.push({
        id: asset.id,
        nama_aset: asset.nama_aset,
        kode_aset: asset.kode_aset,
        jenis_aset: asset.jenis_aset, // e.g. "Ruang Office", "Gudang Warehouse", "Konter Tiket"
        lokasi: asset.lokasi,
        luas: parseFloat(asset.luas || 0),
        total_area: parseFloat(asset.luas || 0),
        is_available: !isConflicting,
        is_current: isCurrent,
        conflicting_tenant: conflictingTenant,
        conflicting_app_number: conflictingAppNumber,
        master_tariffs: asset.master_tariffs,
        airports: asset.airports,
        category: 'RUANGAN'
      });
    }

    // Urutkan agar aset saat ini muncul paling atas
    results.sort((a, b) => (b.is_current ? 1 : 0) - (a.is_current ? 1 : 0));
    return results;
  }

  // JALUR B: SEWA HANGGAR & APRON (Aviasi / Pesawat)
  let whereAsset = {
    jenis_aset: { in: ['Hanggar', 'Apron'] }
  };
  if (effectiveAirportId) {
    whereAsset.airport_id = parseInt(effectiveAirportId);
  }

  const assets = await prisma.assets.findMany({
    where: whereAsset,
    include: { master_tariffs: true, airports: true },
    orderBy: { id: 'asc' }
  });

  // Dapatkan detail pesawat pemohon
  let applicantAircraft = null;
  let applicantArea = 0;
  if (applicantApp) {
    const applicantSpec = safeJsonParse(applicantApp.specific_needs, {});

    if (Array.isArray(applicantSpec.aircraft_details) && applicantSpec.aircraft_details.length > 0) {
      applicantAircraft = applicantSpec.aircraft_details[0];
      applicantArea = applicantSpec.aircraft_details.reduce((sum, d) => sum + getAircraftEffectiveArea(d), 0);
    } else if (Array.isArray(applicantSpec.aircraft_ids) && applicantSpec.aircraft_ids.length > 0) {
      const ac = await prisma.aircrafts.findUnique({
        where: { id: parseInt(applicantSpec.aircraft_ids[0]) },
        include: { aircraft_types: true }
      });
      if (ac) {
        applicantArea = parseFloat(ac.aircraft_types?.luas_efektif_m2 || 250);
        applicantAircraft = {
          id: ac.id,
          registration_number: ac.registration_number,
          tipe_pesawat: ac.aircraft_types?.jenis_pesawat || 'Aircraft',
          luas_efektif_m2: applicantArea
        };
      }
    }
  }

  const results = [];
  for (const asset of assets) {
    const totalArea = parseFloat(asset.luas || 0);
    let usedArea = 0;
    let overlappingCount = 0;

    for (const app of allOverlappingApps) {
      if (excludeApplicationId && app.id === parseInt(excludeApplicationId)) {
        continue;
      }

      const spec = safeJsonParse(app.specific_needs, {});

      const segments = Array.isArray(spec.location_segments) ? spec.location_segments : [];
      let matchesAsset = false;

      if (segments.length > 0) {
        matchesAsset = segments.some((seg) => {
          const segAssetId = Number.parseInt(seg.asset_id, 10);
          if (segAssetId !== asset.id) return false;
          const segStart = seg.start_date ? new Date(seg.start_date) : null;
          const segEnd = seg.end_date ? new Date(seg.end_date) : null;
          if (segStart && segEnd) {
            return startDate <= segEnd && endDate >= segStart;
          }
          return true;
        });
      } else {
        let effectiveAssetId = app.asset_id;
        if (Array.isArray(spec.relocations) && spec.relocations.length > 0) {
          for (const rel of spec.relocations) {
            const relFrom = rel.effective_from ? new Date(rel.effective_from) : null;
            const relTo = rel.effective_to ? new Date(rel.effective_to) : null;
            if (relFrom && relTo && startDate <= relTo && endDate >= relFrom) {
              effectiveAssetId = parseInt(rel.new_asset_id);
            }
          }
        }
        matchesAsset = effectiveAssetId === asset.id;
      }

      if (!matchesAsset) {
        continue;
      }

      overlappingCount++;
      usedArea += await resolveApplicationArea(spec);
    }

    const availableBeforeApplicant = Math.max(0, totalArea - usedArea);
    const remainingAfterAllocation = Math.max(0, totalArea - usedArea - applicantArea);
    const isSufficient = isApronLocation(asset.jenis_aset) ? true : (availableBeforeApplicant >= applicantArea);

    results.push({
      id: asset.id,
      nama_aset: asset.nama_aset,
      kode_aset: asset.kode_aset,
      jenis_aset: asset.jenis_aset,
      lokasi: asset.lokasi,
      has_slot_conflict: overlappingCount > 0,
      total_area: totalArea,
      used_area: usedArea,
      applicant_area: applicantArea,
      applicant_aircraft: applicantAircraft,
      available_before: availableBeforeApplicant,
      remaining_area: remainingAfterAllocation,
      is_available: isSufficient,
      overlapping_count: overlappingCount,
      master_tariffs: asset.master_tariffs,
      airports: asset.airports,
      category: 'HANGGAR'
    });
  }

  return results;
};

const createExtensionSkrdInvoice = async (app, allocatedAsset, originalEndDateStr, newEndDateStr, additionalDays, spec) => {
  if (!allocatedAsset || !originalEndDateStr || !newEndDateStr) return null;

  const extAppWindow = {
    start_date: originalEndDateStr,
    end_date: newEndDateStr,
    specific_needs: spec
  };

  let extensionAmount = 0;
  const appWithRooms = await prisma.rental_applications.findUnique({
    where: { id: app.id },
    include: {
      rental_application_assets: {
        include: { assets: { include: { master_tariffs: true } } }
      }
    }
  });
  const roomAssets = (appWithRooms?.rental_application_assets || []).map(r => r.assets).filter(Boolean);
  const assetKind = (allocatedAsset.jenis_aset || '').toLowerCase();
  const isHanggar = assetKind.includes('hanggar');
  const isApron = assetKind.includes('apron');

  if (!isHanggar && !isApron && roomAssets.length > 1) {
    for (const rAsset of roomAssets) {
      const calc = await calculateContractAmounts(extAppWindow, rAsset);
      extensionAmount += calc.totalAmount;
    }
  } else if (!isHanggar && !isApron && allocatedAsset.master_tariff_id) {
    const masterTariff = await prisma.master_tariffs.findUnique({
      where: { id: Number.parseInt(allocatedAsset.master_tariff_id, 10) }
    });
    if (masterTariff) {
      const satuanLower = (masterTariff.satuan || '').toLowerCase();
      const tarifSatuan = Number(masterTariff.tarif) || 0;
      const isPerM2 = satuanLower.includes('m2') || satuanLower.includes('m²');
      const multiplier = isPerM2 ? (allocatedAsset.luas || 1) : 1;
      if (satuanLower.includes('hari') || satuanLower.includes('malam')) {
        const diffTime = Math.abs(new Date(newEndDateStr).getTime() - new Date(originalEndDateStr).getTime());
        const diffDays = Math.max(1, Math.ceil(diffTime / (1000 * 60 * 60 * 24)));
        extensionAmount = diffDays * tarifSatuan * multiplier;
      } else {
        const calc = await calculateContractAmounts(extAppWindow, allocatedAsset);
        extensionAmount = calc.totalAmount;
      }
    }
  } else {
    const calc = await calculateContractAmounts(extAppWindow, allocatedAsset);
    extensionAmount = calc.totalAmount;
  }

  if (!extensionAmount || extensionAmount <= 0) return null;

  const today = new Date();
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, '0');
  const seqVal = await getNextSequenceValue('invoices');
  const invoiceNumber = `SKRD/${year}/${month}/${padSeq(seqVal)}`;

  const invoiceType = isHanggar
    ? 'Sewa Hanggar'
    : isApron
      ? 'Sewa Apron'
      : 'Sewa Ruangan';

  const dueDate = new Date();
  dueDate.setDate(dueDate.getDate() + (invoiceType === 'Sewa Ruangan' ? 30 : 14));

  return await prisma.invoices.create({
    data: {
      invoice_number: invoiceNumber,
      contract_id: app.contract_id || null,
      tenant_id: app.tenant_id,
      invoice_type: invoiceType,
      amount: extensionAmount,
      due_date: dueDate,
      status: 'Unpaid',
      details: {
        type: 'EXTENSION_SKRD',
        application_id: app.id,
        application_number: app.application_number,
        extension_period_start: originalEndDateStr,
        extension_period_end: newEndDateStr,
        additional_days: additionalDays,
        asset_id: allocatedAsset.id,
        asset_name: allocatedAsset.nama_aset,
        reference_note: `Perpanjangan Sewa (${additionalDays} hari: ${originalEndDateStr} s.d. ${newEndDateStr})`
      }
    }
  });
};

exports.reviewExtension = async (applicationId, reviewerUser, payload) => {
  const { action, target_asset_id, admin_notes } = payload;
  if (!['APPROVE', 'REJECT'].includes(action)) {
    throw new Error("Action harus 'APPROVE' atau 'REJECT'");
  }

  const app = await prisma.rental_applications.findUnique({
    where: { id: parseInt(applicationId) },
    include: { tenants: true, assets: true, contracts: true }
  });

  if (!app) {
    throw new Error('Permohonan sewa tidak ditemukan');
  }

  if (['Selesai', 'Expired', 'Ditolak', 'Rejected', 'Batal', 'Dibatalkan', 'Cancelled'].includes(app.status)) {
    throw new Error(`Permohonan berstatus "${app.status}" tidak dapat diproses perpanjangannya.`);
  }

  if (app.contracts && ['Terminated', 'Dibatalkan', 'Rejected', 'Ditolak', 'Selesai', 'Expired'].includes(app.contracts.status)) {
    throw new Error(`Kontrak terkait berstatus "${app.contracts.status}" sehingga perpanjangan tidak dapat diproses.`);
  }

  const spec = safeJsonParse(app.specific_needs, {});

  if (!spec.extension_request || spec.extension_request.status !== 'Pending') {
    throw new Error('Tidak ada pengajuan perpanjangan berstatus Pending untuk permohonan ini');
  }

  if (!Array.isArray(spec.extension_history)) {
    spec.extension_history = [];
  }

  const nowIso = new Date().toISOString();
  let updatedData = {};

  if (action === 'APPROVE') {
    const newEndDateStr = spec.extension_request.requested_end_date;
    const originalEndDateStr = spec.extension_request.original_end_date;

    let allocatedAsset = app.assets;
    let isRelocated = false;
    if (target_asset_id && parseInt(target_asset_id) !== app.asset_id) {
      const newAsset = await prisma.assets.findUnique({
        where: { id: parseInt(target_asset_id) },
        include: { master_tariffs: true }
      });
      if (newAsset) {
        allocatedAsset = newAsset;
        isRelocated = true;
      }
    }

    const historyEntry = {
      ...spec.extension_request,
      status: 'Approved',
      reviewed_by: reviewerUser.username,
      reviewed_at: nowIso,
      admin_notes: admin_notes || '',
      allocated_asset_id: allocatedAsset?.id || app.asset_id,
      allocated_asset_name: allocatedAsset?.nama_aset || app.assets?.nama_aset,
      allocated_asset_type: allocatedAsset?.jenis_aset || app.assets?.jenis_aset,
      is_relocated: isRelocated
    };
    spec.extension_history.push(historyEntry);

    if (isRelocated && allocatedAsset) {
      if (!Array.isArray(spec.relocations)) {
        spec.relocations = [];
      }
      spec.relocations.push({
        previous_asset_id: app.asset_id,
        previous_asset_name: app.assets?.nama_aset,
        new_asset_id: allocatedAsset.id,
        new_asset_name: allocatedAsset.nama_aset,
        new_asset_type: allocatedAsset.jenis_aset,
        effective_from: originalEndDateStr,
        effective_to: newEndDateStr,
        reason: admin_notes || 'Relokasi penempatan perpanjangan sewa oleh Admin Bandara'
      });
    }

    spec.extension_request = {
      ...spec.extension_request,
      status: 'Approved',
      reviewed_by: reviewerUser.username,
      reviewed_at: nowIso,
      admin_notes: admin_notes || '',
      allocated_asset_id: allocatedAsset?.id || app.asset_id,
      allocated_asset_name: allocatedAsset?.nama_aset || app.assets?.nama_aset,
      allocated_asset_type: allocatedAsset?.jenis_aset || app.assets?.jenis_aset,
      is_relocated: isRelocated
    };

    let newAppType = app.application_type;
    if (allocatedAsset && !(app.application_type || '').toLowerCase().includes('hybrid')) {
      if (isApronLocation(allocatedAsset.jenis_aset)) {
        newAppType = 'Sewa Apron';
      } else if (isHanggarLocation(allocatedAsset.jenis_aset)) {
        newAppType = 'Sewa Hanggar';
      }
    }

    let relocateLogsRegs = null;
    let relocateLocation = null;
    if (isRelocated && allocatedAsset) {
      const regs = await extractAppRegistrations(app, spec);
      if (regs.length > 0) {
        relocateLogsRegs = regs;
        relocateLocation = isApronLocation(allocatedAsset.jenis_aset) ? 'Apron' : 'Hanggar';
      }
    }

    updatedData = {
      end_date: new Date(newEndDateStr),
      asset_id: allocatedAsset ? allocatedAsset.id : app.asset_id,
      application_type: newAppType,
      specific_needs: spec
    };

    // Terbitkan SKRD baru untuk periode perpanjangan
    const createdSkrd = await createExtensionSkrdInvoice(
      app,
      allocatedAsset,
      originalEndDateStr,
      newEndDateStr,
      spec.extension_request.additional_days,
      spec
    );

    if (createdSkrd) {
      historyEntry.skrd_id = createdSkrd.id;
      historyEntry.skrd_number = createdSkrd.invoice_number;
      historyEntry.skrd_amount = Number(createdSkrd.amount);
      spec.extension_request.skrd_id = createdSkrd.id;
      spec.extension_request.skrd_number = createdSkrd.invoice_number;
      spec.extension_request.skrd_amount = Number(createdSkrd.amount);
    }

    let contractUpdateData = null;
    if (app.contract_id && !isPayungContract(app.contracts?.contract_type)) {
      contractUpdateData = { end_date: new Date(newEndDateStr) };
      if (createdSkrd && app.contracts?.total_amount != null) {
        contractUpdateData.total_amount = Number(app.contracts.total_amount) + Number(createdSkrd.amount);
      }
    }

    const aircraftIds = (Array.isArray(spec.aircraft_ids) && spec.aircraft_ids.length > 0)
      ? spec.aircraft_ids
      : (spec.aircraft_details || []).map(d => d.aircraft_id).filter(Boolean);
    const relocateAircraftIds = (Array.isArray(aircraftIds) && aircraftIds.length > 0 && allocatedAsset)
      ? aircraftIds.map(id => parseInt(id, 10)).filter(Number.isInteger)
      : [];

    const updatedApp = await prisma.$transaction(async (tx) => {
      if (relocateLogsRegs && relocateLocation) {
        await tx.operational_logs.updateMany({
          where: {
            exit_time: null,
            registration_number: { in: relocateLogsRegs }
          },
          data: { parking_location: relocateLocation }
        });
      }
      if (contractUpdateData && app.contract_id) {
        await tx.contracts.update({
          where: { id: app.contract_id },
          data: contractUpdateData
        });
      }
      if (relocateAircraftIds.length > 0 && allocatedAsset) {
        await tx.aircrafts.updateMany({
          where: { id: { in: relocateAircraftIds } },
          data: { asset_id: allocatedAsset.id }
        });
      }
      return await tx.rental_applications.update({
        where: { id: parseInt(applicationId, 10) },
        data: updatedData,
        include: { tenants: true, assets: true, contracts: true }
      });
    });

    return updatedApp;
  } else {
    // REJECT
    const historyEntry = {
      ...spec.extension_request,
      status: 'Rejected',
      reviewed_by: reviewerUser.username,
      reviewed_at: nowIso,
      admin_notes: admin_notes || ''
    };
    spec.extension_history.push(historyEntry);

    spec.extension_request = {
      ...spec.extension_request,
      status: 'Rejected',
      reviewed_by: reviewerUser.username,
      reviewed_at: nowIso,
      admin_notes: admin_notes || ''
    };

    updatedData = {
      specific_needs: spec
    };
  }

  const updatedApp = await prisma.rental_applications.update({
    where: { id: parseInt(applicationId, 10) },
    data: updatedData,
    include: { tenants: true, assets: true, contracts: true }
  });

  return updatedApp;
};

/**
 * Cek ketersediaan Stand Apron di Mini Airport pada tanggal tertentu secara real-time
 * Stand dianggap terisi (occupied) jika:
 * 1. Ada pesawat yang sedang terparkir aktif di lapangan (operational_logs)
 * 2. Ada permohonan landing lain yang sudah disetujui/aktif pada tanggal yang sama (rental_applications)
 */
exports.getMiniAirportStandAvailability = async (miniAirportId, dateStr, excludeApplicationId = null) => {
  const airportId = Number.parseInt(miniAirportId, 10);
  const nowWit = getWitDateParts(new Date());
  const targetDateStr = dateStr ? dateStr.substring(0, 10) : nowWit.dateKey;

  const stands = [
    { stand: 'STAND 01', name: 'Apron Utama', is_occupied: false, occupied_by: null, aircraft_type: null, status: 'Tersedia / Kosong', source: null, notes: '' },
    { stand: 'STAND 02', name: 'Apron Cadangan', is_occupied: false, occupied_by: null, aircraft_type: null, status: 'Tersedia / Kosong', source: null, notes: '' }
  ];

  // 1. Cek realisasi operasional log parkir aktif di mini airport
  const logs = await prisma.operational_logs.findMany({
    where: {
      OR: [
        { parking_location: { contains: 'STAND' } },
        { notes: { contains: 'allocated_stand' } }
      ]
    },
    include: {
      rental_applications: true
    }
  });

  for (const log of logs) {
    let parsedNotes = {};
    if (typeof log.notes === 'string') {
      try { parsedNotes = JSON.parse(log.notes); } catch (e) {}
    }

    const logAirportId = Number(parsedNotes.mini_airport_id || parsedNotes.airport_id || log.rental_applications?.specific_needs?.airport_id);
    const isSameAirport = logAirportId === airportId || (log.parking_location && log.parking_location.toLowerCase().includes('ilaga') && airportId === 1);

    if (!isSameAirport) continue;

    // Cek apakah log ini aktif pada targetDate (WIT)
    const entryDateStr = log.entry_time ? getWitDateParts(log.entry_time).dateKey : null;
    const exitDateStr = log.exit_time ? getWitDateParts(log.exit_time).dateKey : null;

    let isOverlapping = false;
    if (!log.exit_time) {
      // Belum checkout: masih parkir aktif di apron
      isOverlapping = true;
    } else {
      // Sudah checkout
      const exitTimeDate = new Date(log.exit_time);
      const now = new Date();
      // Jika pesawat sudah checkout dan lepas landas, stand sudah kosong dan bebas digunakan
      if (exitTimeDate <= now && targetDateStr === nowWit.dateKey) {
        isOverlapping = false;
      } else {
        isOverlapping = Boolean(entryDateStr && exitDateStr && entryDateStr <= targetDateStr && targetDateStr <= exitDateStr);
      }
    }

    if (isOverlapping) {
      let standCode = null;
      if (log.parking_location.toUpperCase().includes('STAND 01') || parsedNotes.allocated_stand === 'STAND 01') {
        standCode = 'STAND 01';
      } else if (log.parking_location.toUpperCase().includes('STAND 02') || parsedNotes.allocated_stand === 'STAND 02') {
        standCode = 'STAND 02';
      }

      if (standCode) {
        const item = stands.find(s => s.stand === standCode);
        if (item) {
          item.is_occupied = true;
          item.occupied_by = log.registration_number;
          item.aircraft_type = parsedNotes.aircraft_type || 'Pesawat';
          item.status = 'Terisi di Lapangan';
          item.source = 'operational_log';
          item.notes = `Sedang terparkir di lapangan (Reg: ${log.registration_number})`;
        }
      }
    }
  }

  // 2. Cek permohonan lain yang sudah disetujui / aktif pada tanggal yang sama
  const approvedApps = await prisma.rental_applications.findMany({
    where: {
      application_type: { in: ['Mini Airport', 'Sewa Mini Airport'] },
      status: { in: ['Aktif', 'Disetujui', 'Approved', 'Signed'] },
      ...(excludeApplicationId ? { id: { not: Number.parseInt(excludeApplicationId, 10) } } : {})
    }
  });

  for (const app of approvedApps) {
    let spec = app.specific_needs;
    if (typeof spec === 'string') {
      try { spec = JSON.parse(spec); } catch (e) { spec = {}; }
    }

    const appAirportId = Number(spec?.airport_id || spec?.mini_airport_id);
    const appLandingDate = spec?.landing_date ? spec.landing_date.substring(0, 10) : null;
    const appStand = spec?.allocated_stand;

    if (appAirportId === airportId && appLandingDate === targetDateStr && appStand) {
      const item = stands.find(s => s.stand === appStand);
      if (item && !item.is_occupied) {
        item.is_occupied = true;
        item.occupied_by = spec.registration_number || 'Pesawat';
        item.aircraft_type = spec.aircraft_type || 'Pesawat Perintis';
        item.status = 'Terjadwal / Izin Terbit';
        item.source = 'rental_application';
        item.notes = `Izin pendaratan terbit untuk ${spec.registration_number || 'armada'}`;
      }
    }
  }

  return stands;
};

