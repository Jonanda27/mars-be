const prisma = require('../config/db');
const {
  safeJsonParse,
  isApronLocation,
  isPaidStatus,
  isPayungContract,
  getAircraftEffectiveArea,
  getWitDateParts
} = require('../utils/domainHelpers');
const { 
  filterInvoicesByScope, 
  filterContractsByScope, 
  filterAssetsByScope, 
  filterOperationalLogsByScope,
  filterApplicationsByScope,
  getAdminScope 
} = require('../utils/adminScope');

exports.getAdminDashboardStats = async (user = null) => {
  const now = new Date();
  const currentYear = now.getFullYear();

  const today = getWitDateParts(new Date()).startOfDayUtc;

  // 1. FINANSIAL METRICS
  const [
    rawInvoices, 
    allTenants, 
    rawContracts, 
    rawAssets, 
    unbilledLogsCount, 
    pendingSchedulesCount,
    rawActiveOperationalLogs,
    allAircrafts,
    rawOperationalLogs,
    activeRentals
  ] = await Promise.all([
    prisma.invoices.findMany({
      include: {
        tenants: true,
        contracts: {
          include: { assets: true }
        }
      },
      orderBy: { created_at: 'desc' }
    }),
    prisma.tenants.findMany({
      orderBy: { created_at: 'desc' }
    }),
    prisma.contracts.findMany({
      include: {
        tenants: true,
        assets: true
      },
      orderBy: { created_at: 'desc' }
    }),
    prisma.assets.findMany({
      include: {
        master_tariffs: true,
        aircrafts: {
          include: { aircraft_types: true }
        },
        contracts: {
          where: { status: { in: ['Aktif', 'Active'] } },
          include: {
            tenants: true,
            rental_applications: true
          }
        }
      },
      orderBy: { id: 'asc' }
    }),
    prisma.operational_logs.count({
      where: { billing_status: 'Unbilled' }
    }),
    prisma.flight_schedules.count({
      where: { status: { in: ['Pending', 'Menunggu Verifikasi Petugas'] } }
    }),
    prisma.operational_logs.findMany({
      where: { exit_time: null },
      include: { tenants: true }
    }),
    prisma.aircrafts.findMany({
      include: {
        aircraft_types: true,
        tenants: { select: { id: true, nama_perusahaan: true } }
      }
    }),
    prisma.operational_logs.findMany({
      orderBy: { entry_time: 'desc' }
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

  // Terapkan scope filtering berdasarkan peran admin
  const allInvoices = filterInvoicesByScope(rawInvoices, user);
  const allContracts = filterContractsByScope(rawContracts, user);
  const allAssets = filterAssetsByScope(rawAssets, user);
  const activeOperationalLogs = filterOperationalLogsByScope(rawActiveOperationalLogs, user);
  const allOperationalLogs = filterOperationalLogsByScope(rawOperationalLogs, user);

  // Financial calculations
  let realisasiPAD = 0;
  let totalPiutang = 0;
  let paidCount = 0;
  let overdueCount = 0;
  const overdueList = [];

  allInvoices.forEach(inv => {
    const amt = Number(inv.amount || 0);
    const penalty = Number(inv.penalty_amount || 0);
    const paidAmt = Number(inv.paid_amount || 0);
    const totalDue = amt + penalty;
    const s = (inv.status || '').trim().toLowerCase();

    if (isPaidStatus(s)) {
      realisasiPAD += totalDue;
      paidCount++;
    } else if (s === 'partially paid' || (s === 'pending verification' && paidAmt > 0)) {
      realisasiPAD += paidAmt;
      totalPiutang += Math.max(0, totalDue - paidAmt);
    } else if (['unpaid', 'overdue', 'pending verification', 'menunggu verifikasi', 'terbit'].includes(s)) {
      totalPiutang += Math.max(0, totalDue - paidAmt);
      
      const dueDate = inv.due_date ? new Date(inv.due_date) : null;
      if (dueDate && dueDate < now) {
        overdueCount++;
        const diffDays = Math.ceil((now.getTime() - dueDate.getTime()) / (1000 * 60 * 60 * 24));
        overdueList.push({
          id: inv.id,
          invoice_number: inv.invoice_number,
          tenant_name: inv.tenants?.nama_perusahaan || 'N/A',
          amount: totalDue,
          due_date: inv.due_date,
          days_overdue: diffDays,
          status: inv.status
        });
      }
    }
  });

  overdueList.sort((a, b) => b.days_overdue - a.days_overdue);

  const targetPAD = 15000000000; // Rp 15 Milyar (Target APBD Kab. Mimika)
  const achievementPercent = targetPAD > 0 ? (realisasiPAD / targetPAD) * 100 : 0;

  // 2. TENANT & CONTRACT METRICS
  const totalTenants = allTenants.length;
  const pendingTenants = allTenants.filter(t => (t.status_verifikasi || '').toLowerCase() === 'pending').length;
  const activeContracts = allContracts.filter(c => ['aktif', 'active'].includes((c.status || '').toLowerCase()));
  const activeContractsCount = activeContracts.length;

  // Kontrak Segera Berakhir (H-45 atau kurang)
  const expiringContracts = [];
  activeContracts.forEach(c => {
    if (c.end_date) {
      const end = new Date(c.end_date);
      const diffDays = Math.ceil((end.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
      if (diffDays <= 45 && diffDays >= 0) {
        expiringContracts.push({
          id: c.id,
          contract_number: c.contract_number,
          tenant_name: c.tenants?.nama_perusahaan || 'N/A',
          asset_name: c.assets?.nama_aset || c.jenis_pemanfaatan || 'Hanggar / Ruangan',
          end_date: c.end_date,
          days_remaining: diffDays,
          is_payung: isPayungContract(c.contract_type)
        });
      }
    }
  });

  expiringContracts.sort((a, b) => a.days_remaining - b.days_remaining);

  // 3. ACTION HUB (Antrean Tugas Cepat Admin)
  const pendingPaymentReceipts = allInvoices.filter(i => (i.status || '').toLowerCase() === 'pending verification').length;
  const actionQueue = {
    pendingTenants,
    unbilledHanggarLogs: unbilledLogsCount,
    pendingPaymentReceipts,
    pendingFlightSchedules: pendingSchedulesCount
  };

  // 4. ASSET OCCUPANCY & VISUAL MAP
  let totalAreaAll = 0;
  let totalAreaUsed = 0;

  const activeAircraftRegs = new Set(
    (activeOperationalLogs || []).map(l => (l.registration_number || '').toUpperCase().trim()).filter(Boolean)
  );

  const allLogsByReg = {};
  (allOperationalLogs || []).forEach(l => {
    const reg = (l.registration_number || '').toUpperCase().trim();
    if (reg) {
      if (!allLogsByReg[reg]) allLogsByReg[reg] = [];
      allLogsByReg[reg].push(l);
    }
  });

  const visualAssets = allAssets.map(asset => {
    const totalLuas = Number(asset.luas || 0);
    totalAreaAll += totalLuas;

    const isAviationFacility = asset.jenis_aset === 'Hanggar' || 
                               asset.jenis_aset === 'Apron' ||
                               (asset.kategori || '').toLowerCase().includes('hanggar') || 
                               (asset.kategori || '').toLowerCase().includes('apron');
    
    if (isAviationFacility) {
      // Hitung luas terpakai dari armada yang terparkir / terhubung
      let usedArea = 0;
      const parkedAircraftsMap = new Map();

      // 1. Dari active operational_logs (pesawat yang saat ini check-in fisik di lapangan dan belum checkout)
      const matchingActiveLogs = (activeOperationalLogs || []).filter(log => {
        if (log.asset_id) return Number(log.asset_id) === Number(asset.id);
        const parkLoc = (log.parking_location || '').toLowerCase().trim();
        if (!parkLoc) return false;
        const assetName = (asset.nama_aset || '').toLowerCase();
        const assetJenis = (asset.jenis_aset || '').toLowerCase();
        return assetName.includes(parkLoc) || (assetJenis && parkLoc === assetJenis);
      });

      matchingActiveLogs.forEach(log => {
        const reg = (log.registration_number || '').toUpperCase().trim();
        if (!reg) return;

        const matchingAc = (allAircrafts || []).find(a => (a.registration_number || '').toUpperCase() === reg);
        const acType = matchingAc?.aircraft_types?.jenis_pesawat || log.aircraft_type || 'Pesawat Standar';
        const acArea = Number(matchingAc?.aircraft_types?.luas_efektif_m2 || 200);

        parkedAircraftsMap.set(reg, {
          id: `log-${log.id}`,
          registration_number: reg,
          aircraft_type: acType,
          effective_area: acArea,
          operator: log.tenants?.nama_perusahaan || matchingAc?.operator || '-'
        });
      });

      // 2. Dari permohonan sewa aktif (rental_applications) pada aset ini — sinkron dengan GIS (assetService.js)
      (activeRentals || []).forEach(app => {
        if (app.asset_id !== asset.id) return;
        let spec = app.specific_needs || {};
        if (typeof spec === 'string') {
          try { spec = JSON.parse(spec); } catch { spec = {}; }
        }
        const ids = [];
        if (Array.isArray(spec.aircraft_ids)) {
          spec.aircraft_ids.forEach(idVal => ids.push(Number.parseInt(idVal, 10)));
        }
        if (Array.isArray(spec.aircraft_details)) {
          spec.aircraft_details.forEach(d => {
            if (d.aircraft_id || d.id) ids.push(Number.parseInt(d.aircraft_id || d.id, 10));
          });
        }
        ids.forEach(acId => {
          const ac = (allAircrafts || []).find(a => a.id === acId);
          if (!ac) return;
          const reg = (ac.registration_number || '').toUpperCase().trim();
          if (reg && parkedAircraftsMap.has(reg)) return;
          const acArea = Number(ac.aircraft_types?.luas_efektif_m2 || 200);
          parkedAircraftsMap.set(reg || `app-${app.id}-${acId}`, {
            id: `app-${app.id}-${ac.id}`,
            registration_number: reg || ac.registration_number,
            aircraft_type: ac.aircraft_types?.jenis_pesawat || ac.aircraft_types?.tipe_pesawat || 'Standar',
            effective_area: acArea,
            operator: app.tenants?.nama_perusahaan || ac.tenants?.nama_perusahaan || ac.operator || '-'
          });
        });
      });

      // 3. Dari asset.aircrafts (armada yang terdaftar menempati aset, asalkan belum checkout dari log dan tidak aktif di lokasi lain)
      (asset.aircrafts || []).forEach(ac => {
        const reg = (ac.registration_number || '').toUpperCase().trim();
        if (!reg) return;

        // Jika pesawat sedang aktif di log lokasi lain, jangan masukkan ke aset ini
        if (activeAircraftRegs.has(reg) && !matchingActiveLogs.some(l => (l.registration_number || '').toUpperCase() === reg)) {
          return;
        }

        const acLogs = allLogsByReg[reg] || [];
        const latestLog = acLogs[0];
        const isCurrentlyExited = latestLog && latestLog.exit_time !== null && !matchingActiveLogs.some(l => (l.registration_number || '').toUpperCase() === reg);

        if (!isCurrentlyExited && !parkedAircraftsMap.has(reg)) {
          const acArea = Number(ac.aircraft_types?.luas_efektif_m2 || 200);
          parkedAircraftsMap.set(reg, {
            id: `ac-${ac.id}`,
            registration_number: reg,
            aircraft_type: ac.aircraft_types?.jenis_pesawat || ac.aircraft_types?.tipe_pesawat || 'Standar',
            effective_area: acArea,
            operator: ac.operator || '-'
          });
        }
      });

      const parkedAircrafts = Array.from(parkedAircraftsMap.values());
      let parkedArea = 0;
      parkedAircrafts.forEach(p => {
        parkedArea += p.effective_area;
      });

      // Hitung luas teralokasi dari kontrak aktif (sewa area m², daftar pesawat di specific_needs, atau PKS darurat)
      let contractedArea = 0;
      (asset.contracts || []).forEach(c => {
        const fasilitasObj = typeof c.fasilitas === 'string'
          ? (() => { try { return JSON.parse(c.fasilitas); } catch { return {}; } })()
          : (c.fasilitas || {});

        if (fasilitasObj && !Array.isArray(fasilitasObj)) {
          const explicitFasArea = Number(fasilitasObj.requested_area_m2 || fasilitasObj.luas_diminta || fasilitasObj.luas || 0);
          if (explicitFasArea > 0) {
            contractedArea += explicitFasArea;
            return;
          }
          if (fasilitasObj.registration_number) {
            const reg = String(fasilitasObj.registration_number).toUpperCase().trim();
            const matchedAc = (allAircrafts || []).find(a => (a.registration_number || '').toUpperCase() === reg);
            contractedArea += Number(matchedAc?.aircraft_types?.luas_efektif_m2 || 200);
            return;
          }
        }

        const apps = Array.isArray(c.rental_applications) ? c.rental_applications : [];
        apps.forEach(app => {
          const sn = safeJsonParse(app.specific_needs, {});
          const explicitAppArea = Number(sn?.requested_area_m2 || sn?.luas_diminta || 0);
          if (explicitAppArea > 0) {
            contractedArea += explicitAppArea;
          } else if (Array.isArray(sn?.aircraft_details) && sn.aircraft_details.length > 0) {
            sn.aircraft_details.forEach(d => {
              contractedArea += (getAircraftEffectiveArea(d) || 200);
            });
          }
        });
      });

      usedArea = Math.max(parkedArea, contractedArea);

      const remainingArea = Math.max(0, totalLuas - usedArea);
      totalAreaUsed += Math.min(totalLuas, usedArea);
      const occupancyPct = totalLuas > 0 ? Math.min(100, Math.round((usedArea / totalLuas) * 100)) : 0;

      // Active tenant if any linked contract
      const activeContract = asset.contracts?.[0];

      return {
        id: asset.id,
        kode_aset: asset.kode_aset,
        nama_aset: asset.nama_aset,
        jenis_aset: asset.jenis_aset,
        lokasi: asset.lokasi || (asset.jenis_aset === 'Apron' ? 'Airside Bandara Mozes Kilangin' : 'Sisi Utara Runway'),
        luas_total: totalLuas,
        luas_terpakai: usedArea,
        sisa_luas: remainingArea,
        occupancy_percent: occupancyPct,
        status: asset.status || (occupancyPct >= 100 ? 'Full' : occupancyPct > 0 ? 'Partial' : 'Available'),
        parked_aircrafts: parkedAircrafts,
        current_tenant: activeContract ? {
          nama_perusahaan: activeContract.tenants?.nama_perusahaan,
          contract_number: activeContract.contract_number,
          end_date: activeContract.end_date
        } : null
      };
    } else {
      // Ruangan / Gudang
      const activeContract = asset.contracts?.[0];
      const isOccupied = Boolean(activeContract) || asset.status === 'Occupied';
      if (isOccupied) {
        totalAreaUsed += totalLuas;
      }

      return {
        id: asset.id,
        kode_aset: asset.kode_aset,
        nama_aset: asset.nama_aset,
        jenis_aset: asset.jenis_aset,
        lokasi: asset.lokasi || 'Terminal / Gedung Administrasi',
        luas_total: totalLuas,
        luas_terpakai: isOccupied ? totalLuas : 0,
        sisa_luas: isOccupied ? 0 : totalLuas,
        occupancy_percent: isOccupied ? 100 : 0,
        status: isOccupied ? 'Occupied' : (asset.status || 'Available'),
        parked_aircrafts: [],
        current_tenant: activeContract ? {
          nama_perusahaan: activeContract.tenants?.nama_perusahaan,
          contract_number: activeContract.contract_number,
          end_date: activeContract.end_date
        } : null
      };
    }
  });

  const overallOccupancyRate = totalAreaAll > 0 ? ((totalAreaUsed / totalAreaAll) * 100).toFixed(1) : '0.0';

  // 5. MASTER TARIFFS (Tarif Perda) - Scoped by admin division
  const dashScope = getAdminScope(user);
  const rawMasterTariffs = await prisma.master_tariffs.findMany({
    where: { status: 'Active' },
    orderBy: { id: 'asc' }
  });
  const scopedMasterTariffs = rawMasterTariffs.filter((t) => {
    const label = `${t.kode_tarif || ''} ${t.nama_tarif || ''} ${t.kategori || ''} ${t.jenis_layanan || ''}`.toLowerCase();
    if (dashScope === 'RUANGAN') {
      return !label.includes('hanggar') && !label.includes('apron') && !label.includes('helikopter') && !label.includes('pesawat');
    }
    if (dashScope === 'HANGGAR_APRON' || dashScope === 'HANGGAR' || dashScope === 'APRON') {
      return label.includes('hanggar') || label.includes('apron') || label.includes('pesawat') || label.includes('helikopter');
    }
    return true;
  });
  const masterTariffs = (scopedMasterTariffs.length > 0 ? scopedMasterTariffs : rawMasterTariffs).slice(0, 6);

  return {
    kpi: {
      realisasi_pad: realisasiPAD,
      target_pad: targetPAD,
      achievement_percent: Number(achievementPercent.toFixed(1)),
      total_piutang: totalPiutang,
      paid_invoices_count: paidCount,
      overdue_invoices_count: overdueCount,
      total_tenants: totalTenants,
      pending_tenants: pendingTenants,
      active_contracts_count: activeContractsCount,
      occupancy_rate: Number(overallOccupancyRate),
      total_area_m2: totalAreaAll,
      used_area_m2: totalAreaUsed
    },
    action_queue: actionQueue,
    visual_assets: visualAssets,
    expiring_contracts: expiringContracts,
    top_overdue_invoices: overdueList.slice(0, 5),
    master_tariffs: masterTariffs
  };
};

exports.getDinasDashboardStats = async (user = null) => {
  const now = new Date();

  const [
    rawInvoices,
    allTenants,
    rawContracts,
    rawApplications,
    rawWarnings,
    unbilledLogsCount
  ] = await Promise.all([
    prisma.invoices.findMany({
      include: {
        tenants: true,
        contracts: {
          include: { assets: true }
        }
      },
      orderBy: { created_at: 'desc' }
    }),
    prisma.tenants.findMany({
      orderBy: { created_at: 'desc' }
    }),
    prisma.contracts.findMany({
      include: {
        tenants: true,
        assets: true
      },
      orderBy: { created_at: 'desc' }
    }),
    prisma.rental_applications.findMany({
      include: {
        tenants: true,
        assets: true
      },
      orderBy: { created_at: 'desc' }
    }),
    prisma.warnings.findMany({
      include: {
        tenants: true,
        invoices: true
      },
      orderBy: { created_at: 'desc' }
    }),
    prisma.operational_logs.count({
      where: { billing_status: 'Unbilled' }
    })
  ]);

  const allInvoices = user ? filterInvoicesByScope(rawInvoices, user) : rawInvoices;
  const allContracts = user ? filterContractsByScope(rawContracts, user) : rawContracts;
  const allApplications = user ? filterApplicationsByScope(rawApplications, user) : rawApplications;
  const allowedInvIds = new Set(allInvoices.map(i => i.id));
  const allWarnings = user ? rawWarnings.filter(w => !w.invoice_id || allowedInvIds.has(w.invoice_id)) : rawWarnings;

  // Financial calculations
  let realisasiPAD = 0;
  let totalPiutang = 0;
  let paidCount = 0;
  let overdueCount = 0;
  const overdueList = [];

  let realisasiHanggar = 0;
  let realisasiApron = 0;
  let realisasiRuangan = 0;
  let realisasiDenda = 0;

  allInvoices.forEach(inv => {
    const amt = Number(inv.amount || 0);
    const penalty = Number(inv.penalty_amount || 0);
    const s = (inv.status || '').toLowerCase();
    
    const invType = (inv.invoice_type || '').toLowerCase();
    const invNum = (inv.invoice_number || '').toUpperCase();
    const assetJenis = (inv.contracts?.assets?.jenis_aset || '').toLowerCase();
    const assetNama = (inv.contracts?.assets?.nama_aset || '').toLowerCase();
    const isDenda = (inv.service_category || '').toUpperCase() === 'DENDA' || (inv.account_code || '').includes('4.1.4.01.01') || invType.includes('denda') || invNum.includes('DND');
    const isApron = !isDenda && ((inv.service_category || '').toUpperCase() === 'APRON' || 
                    (inv.account_code || '').includes('4.1.2.02.03') ||
                    invType.includes('apron') ||
                    invNum.includes('APRN') ||
                    invNum.includes('APN') ||
                    isApronLocation(assetJenis) ||
                    (assetNama.includes('apron') && !assetNama.includes('hanggar')));

    const isRuang = !isDenda && !isApron && ((inv.service_category || '').toUpperCase() === 'RUANGAN' || (inv.account_code || '').includes('4.1.2.02.01') || invType.includes('ruang'));
    const isHanggar = !isDenda && !isApron && !isRuang && (
      (inv.service_category || '').toUpperCase() === 'HANGGAR' ||
      (inv.account_code || '').includes('4.1.2.02.02') ||
      invType.includes('hanggar') ||
      invType.includes('overstay') ||
      invType.includes('darurat') ||
      invNum.includes('HGR') ||
      invNum.includes('OVS') ||
      invNum.includes('EMG')
    );

    const paidAmt = Number(inv.paid_amount || 0);

    if (isPaidStatus(s)) {
      realisasiPAD += (amt + penalty);
      paidCount++;
      if (isDenda) {
        realisasiDenda += amt;
      } else if (isApron) {
        realisasiApron += amt;
      } else if (isRuang) {
        realisasiRuangan += amt;
      } else if (isHanggar) {
        realisasiHanggar += amt;
      }
      realisasiDenda += penalty;
    } else if (s === 'partially paid' || (s === 'pending verification' && paidAmt > 0)) {
      realisasiPAD += paidAmt;
      if (isDenda) {
        realisasiDenda += paidAmt;
      } else if (isApron) {
        realisasiApron += paidAmt;
      } else if (isRuang) {
        realisasiRuangan += paidAmt;
      } else if (isHanggar) {
        realisasiHanggar += paidAmt;
      }
      totalPiutang += Math.max(0, (amt + penalty) - paidAmt);
    } else if (['unpaid', 'overdue', 'pending verification', 'menunggu verifikasi', 'terbit'].includes(s)) {
      totalPiutang += Math.max(0, (amt + penalty) - paidAmt);
      const dueDate = inv.due_date ? new Date(inv.due_date) : null;
      if (dueDate && dueDate < now) {
        overdueCount++;
        const diffDays = Math.ceil((now.getTime() - dueDate.getTime()) / (1000 * 60 * 60 * 24));
        let recommendedAction = 'Kirim Pengingat';
        if (diffDays >= 21) {
          recommendedAction = 'Terbitkan SP-3';
        } else if (diffDays >= 14) {
          recommendedAction = 'Terbitkan SP-2';
        } else if (diffDays >= 7) {
          recommendedAction = 'Terbitkan SP-1';
        }

        overdueList.push({
          id: inv.id,
          invoice_number: inv.invoice_number,
          tenant_name: inv.tenants?.nama_perusahaan || 'N/A',
          amount: amt + penalty,
          due_date: inv.due_date,
          days_overdue: diffDays,
          recommended_action: recommendedAction,
          status: inv.status
        });
      }
    }
  });

  overdueList.sort((a, b) => b.days_overdue - a.days_overdue);

  const targetPAD = 15000000000; // Rp 15 Milyar Target APBD
  const achievementPercent = targetPAD > 0 ? (realisasiPAD / targetPAD) * 100 : 0;

  // Applications awaiting Kadis/Dinas action (exclude tenant-waiting stages)
  const pendingApplications = allApplications.filter(a => {
    const st = (a.status || '').toLowerCase();
    return [
      'pending',
      'submitted',
      'under review',
      'pengajuan baru',
      'menunggu verifikasi kadis',
      'menunggu persetujuan kadis'
    ].includes(st);
  }).length;

  // Tenants
  const pendingTenants = allTenants.filter(t => (t.status_verifikasi || '').toLowerCase() === 'pending').length;
  const verifiedTenants = allTenants.filter(t => (t.status_verifikasi || '').toLowerCase() === 'verified').length;

  // Contracts
  const activeContracts = allContracts.filter(c => ['aktif', 'active'].includes((c.status || '').toLowerCase())).length;
  const pendingKadisContracts = allContracts.filter(c => (c.status || '').toLowerCase() === 'menunggu pengesahan kadis').length;

  // Payments pending verification
  const pendingPaymentReceipts = allInvoices.filter(i =>
    ['pending verification', 'menunggu verifikasi'].includes((i.status || '').trim().toLowerCase())
  ).length;

  return {
    kpi: {
      realisasi_pad: realisasiPAD,
      target_pad: targetPAD,
      achievement_percent: Number(achievementPercent.toFixed(1)),
      total_piutang: totalPiutang,
      paid_invoices_count: paidCount,
      overdue_invoices_count: overdueCount,
      total_skrd_count: allInvoices.length,
      pending_applications_count: pendingApplications,
      total_applications_count: allApplications.length,
      pending_tenants_count: pendingTenants,
      verified_tenants_count: verifiedTenants,
      active_contracts_count: activeContracts,
      pending_kadis_contracts_count: pendingKadisContracts,
      warning_letters_count: allWarnings.length
    },
    action_queue: {
      pendingApplications,
      pendingTenants,
      unbilledHanggarLogs: unbilledLogsCount,
      pendingPaymentReceipts,
      pendingWarningLetters: overdueList.length,
      pendingKadisContracts
    },
    recent_applications: allApplications.slice(0, 5).map(app => ({
      id: app.id,
      application_number: app.application_number,
      tenant_name: app.tenants?.nama_perusahaan || 'N/A',
      asset_name: app.assets?.nama_aset || app.application_type || 'Hanggar / Ruangan',
      application_type: app.application_type || 'Sewa Hanggar',
      purpose: app.purpose || '-',
      start_date: app.start_date,
      end_date: app.end_date,
      status: app.status,
      created_at: app.created_at
    })),
    top_overdue_invoices: overdueList.slice(0, 5),
    revenue_breakdown: {
      hanggar: realisasiHanggar,
      apron: realisasiApron,
      ruangan: realisasiRuangan,
      denda: realisasiDenda,
      total: realisasiPAD
    }
  };
};

