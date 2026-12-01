const prisma = require('../config/db');
const { safeJsonParse, isHanggarLocation, getAircraftEffectiveArea, getWitDateParts } = require('../utils/domainHelpers');

exports.fetchAssets = async (airportId) => {
  let whereClause = {};
  if (airportId) {
    whereClause = { airport_id: parseInt(airportId) };
  }
  const today = getWitDateParts(new Date()).startOfDayUtc;

  const [assets, activeLogs, allAircrafts, activeRentals] = await Promise.all([
    prisma.assets.findMany({
      where: whereClause,
      include: {
        master_tariffs: true,
        airports: true,
        zones: true,
        contracts: {
          where: { status: { in: ['Aktif', 'Active', 'Approved', 'Signed'] } },
          include: { tenants: { select: { id: true, nama_perusahaan: true } } },
          orderBy: { created_at: 'desc' }
        },
        aircrafts: {
          include: {
            aircraft_types: { select: { id: true, jenis_pesawat: true, luas_efektif_m2: true } },
            tenants: { select: { id: true, nama_perusahaan: true } }
          }
        }
      },
      orderBy: { id: 'asc' }
    }),
    prisma.operational_logs.findMany({
      where: { exit_time: null },
      include: { tenants: { select: { id: true, nama_perusahaan: true } } },
      orderBy: { entry_time: 'desc' }
    }),
    prisma.aircrafts.findMany({
      include: {
        aircraft_types: { select: { id: true, jenis_pesawat: true, luas_efektif_m2: true } },
        tenants: { select: { id: true, nama_perusahaan: true } }
      }
    }),
    prisma.rental_applications.findMany({
      where: {
        asset_id: { not: null },
        status: { in: ['Aktif', 'Active', 'Approved', 'Disetujui', 'Signed'] },
        OR: [{ end_date: null }, { end_date: { gte: today } }]
      },
      include: {
        tenants: { select: { id: true, nama_perusahaan: true } }
      }
    })
  ]);

  const aircraftByReg = new Map();
  const aircraftById = new Map();
  for (const ac of allAircrafts) {
    aircraftById.set(ac.id, ac);
    if (ac.registration_number) {
      aircraftByReg.set(ac.registration_number.trim().toUpperCase(), ac);
    }
  }

  return assets.map((asset) => {
    const jenisLower = (asset.jenis_aset || '').toLowerCase();
    const isAviationAsset = jenisLower.includes('hanggar') || jenisLower.includes('apron');
    if (!isAviationAsset) {
      return { ...asset, active_aircrafts: [] };
    }

    const activeAircrafts = [];
    const seenRegs = new Set();

    // 1. Pesawat yang sedang terparkir aktif (Checked-In / belum Check-Out)
    for (const log of activeLogs) {
      const locLower = (log.parking_location || '').toLowerCase();
      const matchesAsset = log.asset_id === asset.id || (!log.asset_id && locLower.includes(jenisLower));
      if (!matchesAsset) continue;

      const regKey = (log.registration_number || '').trim().toUpperCase();
      if (regKey) seenRegs.add(regKey);
      const matchedAc = aircraftByReg.get(regKey);

      activeAircrafts.push({
        registration_number: log.registration_number,
        jenis_pesawat: matchedAc?.aircraft_types?.jenis_pesawat || 'Pesawat',
        luas_efektif_m2: Number(matchedAc?.aircraft_types?.luas_efektif_m2 || 0),
        tenant_name: log.tenants?.nama_perusahaan || matchedAc?.tenants?.nama_perusahaan || '-',
        entry_time: log.entry_time,
        parking_location: log.parking_location,
        status: 'Terparkir (Checked-In)'
      });
    }

    // 2. Pesawat dari permohonan sewa aktif (rental_applications) pada aset ini
    for (const app of activeRentals) {
      if (app.asset_id !== asset.id) continue;
      let spec = app.specific_needs || {};
      if (typeof spec === 'string') {
        try { spec = JSON.parse(spec); } catch (e) { spec = {}; }
      }
      const ids = [];
      if (Array.isArray(spec.aircraft_ids)) {
        spec.aircraft_ids.forEach((idVal) => ids.push(Number.parseInt(idVal, 10)));
      }
      if (Array.isArray(spec.aircraft_details)) {
        spec.aircraft_details.forEach((d) => {
          if (d.aircraft_id || d.id) ids.push(Number.parseInt(d.aircraft_id || d.id, 10));
        });
      }
      for (const acId of ids) {
        const ac = aircraftById.get(acId);
        if (!ac) continue;
        const regKey = (ac.registration_number || '').trim().toUpperCase();
        if (regKey && seenRegs.has(regKey)) continue;
        if (regKey) seenRegs.add(regKey);

        activeAircrafts.push({
          registration_number: ac.registration_number,
          jenis_pesawat: ac.aircraft_types?.jenis_pesawat || 'Pesawat',
          luas_efektif_m2: Number(ac.aircraft_types?.luas_efektif_m2 || 0),
          tenant_name: app.tenants?.nama_perusahaan || ac.tenants?.nama_perusahaan || ac.operator || '-',
          entry_time: app.start_date,
          parking_location: asset.nama_aset,
          status: 'Sewa Aktif (Booking)'
        });
      }
    }

    // 3. Pesawat terdaftar/dialokasikan langsung pada aset ini
    for (const ac of asset.aircrafts || []) {
      const regKey = (ac.registration_number || '').trim().toUpperCase();
      if (regKey && seenRegs.has(regKey)) continue;
      if (regKey) seenRegs.add(regKey);

      activeAircrafts.push({
        registration_number: ac.registration_number,
        jenis_pesawat: ac.aircraft_types?.jenis_pesawat || 'Pesawat',
        luas_efektif_m2: Number(ac.aircraft_types?.luas_efektif_m2 || 0),
        tenant_name: ac.tenants?.nama_perusahaan || ac.operator || '-',
        entry_time: null,
        parking_location: asset.nama_aset,
        status: 'Terdaftar di Aset'
      });
    }

    const totalArea = Number(asset.luas || 0);
    const usedArea = activeAircrafts.reduce((sum, item) => sum + Number(item.luas_efektif_m2 || 0), 0);
    const remainingArea = Math.max(0, totalArea - usedArea);

    return {
      ...asset,
      active_aircrafts: activeAircrafts,
      capacity_summary: {
        totalArea,
        usedArea,
        remainingArea
      }
    };
  });
};

exports.fetchAssetById = async (id) => {
  const asset = await prisma.assets.findUnique({
    where: { id: parseInt(id) },
    include: { master_tariffs: true, airports: true, zones: true }
  });
  if (!asset) throw new Error('Asset not found');
  return asset;
};

exports.addAsset = async (assetData) => {
  return await prisma.assets.create({
    data: assetData
  });
};

exports.updateAsset = async (id, assetData) => {
  return await prisma.assets.update({
    where: { id: parseInt(id) },
    data: assetData
  });
};

exports.deleteAsset = async (id) => {
  return await prisma.assets.delete({
    where: { id: parseInt(id) }
  });
};

exports.getHangarCapacity = async (assetId, excludeApplicationId = null) => {
  const asset = await prisma.assets.findUnique({ where: { id: parseInt(assetId) } });
  if (!asset) throw new Error('Asset not found');

  if (!isHanggarLocation(asset.jenis_aset)) {
    return {
      isHangar: false,
      totalArea: parseFloat(asset.luas || 0),
      usedArea: 0,
      remainingArea: parseFloat(asset.luas || 0)
    };
  }

  const today = getWitDateParts(new Date()).startOfDayUtc;

  const whereClause = {
    asset_id: parseInt(assetId),
    status: {
      in: [
        'Aktif',
        'Active',
        'Approved',
        'Disetujui',
        'Signed',
        'Draft Kontrak',
        'Menunggu Validasi Admin',
        'Menunggu Persetujuan Kadis',
        'Menunggu TTD Kontrak Payung',
        'Menunggu Pengesahan Kadis'
      ]
    },
    OR: [
      { end_date: null },
      { end_date: { gte: today } }
    ]
  };

  if (excludeApplicationId) {
    whereClause.id = { not: parseInt(excludeApplicationId) };
  }

  // Hitung kapasitas yang sudah terpakai dari permohonan sewa (booking) aktif
  const activeApplications = await prisma.rental_applications.findMany({
    where: whereClause
  });

  let usedArea = 0;
  for (const app of activeApplications) {
    const spec = safeJsonParse(app.specific_needs, {});

    if (Array.isArray(spec.aircraft_details) && spec.aircraft_details.length > 0) {
      for (const detail of spec.aircraft_details) {
        const area = getAircraftEffectiveArea(detail);
        if (area > 0) {
          usedArea += area;
        } else if (detail.aircraft_type_id) {
          const aircraftType = await prisma.aircraft_types.findUnique({
            where: { id: parseInt(detail.aircraft_type_id) }
          });
          if (aircraftType && aircraftType.luas_efektif_m2) {
            usedArea += Number.parseFloat(aircraftType.luas_efektif_m2) || 0;
          }
        }
      }
    } else if (Array.isArray(spec.aircraft_ids)) {
      for (const acId of spec.aircraft_ids) {
        const aircraft = await prisma.aircrafts.findUnique({
          where: { id: parseInt(acId) },
          include: { aircraft_types: true }
        });
        if (aircraft && aircraft.aircraft_types && aircraft.aircraft_types.luas_efektif_m2) {
          usedArea += Number.parseFloat(aircraft.aircraft_types.luas_efektif_m2) || 0;
        }
      }
    }
  }

  const totalArea = parseFloat(asset.luas || 0);
  const remainingArea = Math.max(0, totalArea - usedArea);

  return {
    isHangar: true,
    totalArea,
    usedArea,
    remainingArea
  };
};

exports.getAssetCapacity = exports.getHangarCapacity;

