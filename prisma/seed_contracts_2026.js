const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

/**
 * Seeds official 2026 room rental contracts, MOU numbers, and PAD realizations
 * matching Excel Sheet: "MASA BERLAKU, MOU, PEMBAYARAN".
 * Total 2026 room revenue: Rp 244.368.000 (including Rp 528.000 1% late penalty on Asian One Air).
 */
async function main() {
  console.log('=== Seeding Kontrak MOU & Realisasi Sewa Ruangan 2026 ===');

  const tenants = await prisma.tenants.findMany();
  const assets = await prisma.assets.findMany();
  const findTenant = (code) => tenants.find((t) => t.tenant_id_str === code);
  const findAsset = (code) => assets.find((a) => a.kode_aset === code);

  const records = [
    {
      tenantCode: 'TENANT-AOA-01',
      contractNumber: 'NOMOR: 1.4/260/2026 DAN NOMOR: 7/MOU-UEAZ/AOA-TIM/IV/2026',
      roomCodes: ['TIM-RNG-A1-L1', 'TIM-RNG-A1-L2'],
      startDate: '2026-03-02',
      endDate: '2027-03-02',
      status: 'Aktif',
      totalAmount: 52800000,
      invoiceNumber: 'SKRD-2026-RNG-001',
      invoiceDate: '2026-06-12',
      penaltyAmount: 528000,
      paidAmount: 53328000,
      paidDate: '2026-08-06',
      invoiceStatus: 'Paid'
    },
    {
      tenantCode: 'TENANT-APP-01',
      contractNumber: 'MOU-2026-APP-A2L1',
      roomCodes: ['TIM-RNG-A2-L1'],
      startDate: '2026-04-01',
      endDate: '2027-04-01',
      status: 'Aktif',
      totalAmount: 34560000,
      invoiceNumber: 'SKRD-2026-RNG-002',
      invoiceDate: '2026-06-13',
      penaltyAmount: 0,
      paidAmount: 34560000,
      paidDate: '2026-06-15',
      invoiceStatus: 'Paid'
    },
    {
      tenantCode: 'TENANT-TAS-01',
      contractNumber: 'NOMOR : 000.1.4/500/2026 DAN NOMOR: 004/SM/TAS-TIM/II/2026',
      roomCodes: ['TIM-RNG-A3-L1'],
      startDate: '2026-05-01',
      endDate: '2027-05-01',
      status: 'Aktif',
      totalAmount: 34560000,
      invoiceNumber: 'SKRD-2026-RNG-003',
      invoiceDate: '2026-07-23',
      penaltyAmount: 0,
      paidAmount: 34560000,
      paidDate: '2026-07-27',
      invoiceStatus: 'Paid'
    },
    {
      tenantCode: 'TENANT-NGA-01',
      contractNumber: 'NOMOR : 000.1.4/355/2026  DAN NOMOR : 044/NGA/TEK/IV/2026',
      roomCodes: ['TIM-RNG-B2-L1'],
      startDate: '2026-04-01',
      endDate: '2027-04-01',
      status: 'Aktif',
      totalAmount: 34560000,
      invoiceNumber: 'SKRD-2026-RNG-004',
      invoiceDate: '2026-06-25',
      penaltyAmount: 0,
      paidAmount: 34560000,
      paidDate: '2026-06-26',
      invoiceStatus: 'Paid'
    },
    {
      tenantCode: 'TENANT-NGA-01',
      contractNumber: 'NOMOR : 000.1.4/354/2026 DAN NOMOR 0348/NGA/OPS.TIM/IV/2026',
      roomCodes: ['TIM-RNG-B1-L1'],
      startDate: '2026-05-05',
      endDate: '2027-05-05',
      status: 'Aktif',
      totalAmount: 18240000,
      invoiceNumber: 'SKRD-2026-RNG-005',
      invoiceDate: '2026-06-25',
      penaltyAmount: 0,
      paidAmount: 18240000,
      paidDate: '2026-06-26',
      invoiceStatus: 'Paid'
    },
    {
      tenantCode: 'TENANT-ATP-01',
      contractNumber: 'NOMOR : 000.1.4/502/2026 DAN NOMOR: 005/ATP/PKS/VI/2026',
      roomCodes: ['TIM-RNG-B3-L1'],
      startDate: '2026-06-02',
      endDate: '2027-06-02',
      status: 'Aktif',
      totalAmount: 34560000,
      invoiceNumber: 'SKRD-2026-RNG-006',
      invoiceDate: '2026-07-23',
      penaltyAmount: 0,
      paidAmount: 34560000,
      paidDate: '2026-08-07',
      invoiceStatus: 'Paid'
    },
    {
      tenantCode: 'TENANT-SAM-01',
      contractNumber: 'NOMOR : 000.1.4/353/2025 DAN NOMOR: 002/SAM-DPKM/LEGAL/IV/2026',
      roomCodes: ['TIM-RNG-B4-L1'],
      startDate: '2026-01-31',
      endDate: '2027-02-01',
      status: 'Aktif',
      totalAmount: 34560000,
      invoiceNumber: 'SKRD-2026-RNG-007',
      invoiceDate: '2026-06-25',
      penaltyAmount: 0,
      paidAmount: 34560000,
      paidDate: '2026-07-03',
      invoiceStatus: 'Paid'
    },
    {
      tenantCode: 'TENANT-IKR-01',
      contractNumber: 'MOU-2026-IKAIROS-A4',
      roomCodes: ['TIM-RNG-A4-L1', 'TIM-RNG-A4-L2'],
      startDate: '2026-04-01',
      endDate: '2027-04-01',
      status: 'Aktif',
      totalAmount: 69120000,
      invoiceNumber: null
    }
  ];

  for (const rec of records) {
    const tenant = findTenant(rec.tenantCode);
    const rooms = rec.roomCodes.map(findAsset).filter(Boolean);
    if (!tenant || rooms.length === 0) {
      console.warn(`Skipping ${rec.contractNumber}: missing tenant or rooms.`);
      continue;
    }

    const totalLuas = rooms.reduce((acc, r) => acc + Number(r.luas || 0), 0);
    const contract = await prisma.contracts.upsert({
      where: { contract_number: rec.contractNumber },
      update: {
        tenant_id: tenant.id,
        asset_id: rooms[0].id,
        status: rec.status,
        start_date: new Date(rec.startDate),
        end_date: new Date(rec.endDate),
        luas: totalLuas,
        periode_pembayaran: 'Tahunan',
        total_amount: rec.totalAmount
      },
      create: {
        contract_number: rec.contractNumber,
        contract_type: 'Sewa Baru',
        tenant_id: tenant.id,
        asset_id: rooms[0].id,
        status: rec.status,
        start_date: new Date(rec.startDate),
        end_date: new Date(rec.endDate),
        jenis_pemanfaatan: `Sewa Ruangan (${rooms.map((r) => r.nama_aset).join(', ')})`,
        luas: totalLuas,
        tarif_satuan: 72000,
        periode_pembayaran: 'Tahunan',
        total_amount: rec.totalAmount
      }
    });

    for (const room of rooms) {
      const tarif = room.spesifikasi_detail?.tarif_per_m2_bulan || 72000;
      const subtotal = Number(room.luas || 40) * tarif * 12;
      await prisma.contract_assets.upsert({
        where: { contract_id_asset_id: { contract_id: contract.id, asset_id: room.id } },
        update: { luas: room.luas, tarif_satuan: tarif, subtotal },
        create: { contract_id: contract.id, asset_id: room.id, luas: room.luas, tarif_satuan: tarif, subtotal }
      });
    }

    if (rec.invoiceNumber) {
      await prisma.invoices.upsert({
        where: { invoice_number: rec.invoiceNumber },
        update: {
          contract_id: contract.id,
          tenant_id: tenant.id,
          amount: rec.totalAmount,
          penalty_amount: rec.penaltyAmount,
          paid_amount: rec.paidAmount,
          status: rec.invoiceStatus,
          payment_date: new Date(rec.paidDate),
          created_at: new Date(rec.invoiceDate)
        },
        create: {
          invoice_number: rec.invoiceNumber,
          contract_id: contract.id,
          tenant_id: tenant.id,
          invoice_type: 'Sewa Ruangan',
          amount: rec.totalAmount,
          penalty_amount: rec.penaltyAmount,
          paid_amount: rec.paidAmount,
          status: rec.invoiceStatus,
          due_date: new Date(rec.invoiceDate),
          payment_date: new Date(rec.paidDate),
          created_at: new Date(rec.invoiceDate)
        }
      });
    }
    console.log(`✓ Seeded 2026 contract: ${rec.contractNumber} (${rooms.length} ruangan)`);
  }

  console.log('=== Seeding Kontrak & Realisasi 2026 Selesai ===');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
