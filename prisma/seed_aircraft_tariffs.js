const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const PERDA_LEGAL_BASIS =
  'Peraturan Daerah Kabupaten Mimika Nomor 4 Tahun 2023 tentang Pajak Daerah dan Retribusi Daerah';

async function main() {
  console.log('Seeding Aircraft Types & Tariffs (POIN 4 Wingspan/MTOW + Perda No. 4/2023)...');
  // ==========================================
  // 4 & 5. SEED AIRCRAFT TYPES + TARIFFS (Linked via FK)
  // Spesifikasi Wingspan & MTOW sesuai POIN 4 Excel; luas_efektif_m2 dihitung dari footprint (Wingspan x Panjang standar).
  // ==========================================
  const hanggarTarifData = [
    // Rotary Wing (Helicopter)
    { kode_tarif: 'TRF-HGR-AS350',   jenis_pesawat: 'AS350 Series',              wingspan_m: 10.70, mtow_kg: 2250,  luas_efektif_m2: 138, tarif: 3500000 },
    { kode_tarif: 'TRF-HGR-BELL206', jenis_pesawat: 'Bell 206 - Bell 407 Series', wingspan_m: 10.16, mtow_kg: 1451,  luas_efektif_m2: 129, tarif: 3500000 },
    { kode_tarif: 'TRF-HGR-BELL412', jenis_pesawat: 'Bell 412 - Bell 212',        wingspan_m: 14.20, mtow_kg: 5397,  luas_efektif_m2: 243, tarif: 4500000 },
    { kode_tarif: 'TRF-HGR-KAMOV',   jenis_pesawat: 'Kamov - MI',                 wingspan_m: 15.80, mtow_kg: 12700, luas_efektif_m2: 400, tarif: 6000000 },
    // Fixed Wing
    { kode_tarif: 'TRF-HGR-C208',    jenis_pesawat: 'Cessna Caravan C208',        wingspan_m: 16.00, mtow_kg: 3629,  luas_efektif_m2: 203, tarif: 3500000 },
    { kode_tarif: 'TRF-HGR-PAC750',  jenis_pesawat: 'PAC 750 XL',                 wingspan_m: 12.80, mtow_kg: 3402,  luas_efektif_m2: 142, tarif: 3500000 },
    { kode_tarif: 'TRF-HGR-DHC6',    jenis_pesawat: 'DHC-6 Series',               wingspan_m: 19.81, mtow_kg: 5670,  luas_efektif_m2: 313, tarif: 4500000 },
    { kode_tarif: 'TRF-HGR-ATR',     jenis_pesawat: 'ATR Series',                 wingspan_m: 27.05, mtow_kg: 23000, luas_efektif_m2: 735, tarif: 6000000 },
  ];

  for (const row of hanggarTarifData) {
    // Step 1: Upsert aircraft_type (Single Source of Truth untuk spesifikasi fisik)
    const aircraftType = await prisma.aircraft_types.upsert({
      where: { jenis_pesawat: row.jenis_pesawat },
      update: {
        luas_efektif_m2: row.luas_efektif_m2
      },
      create: {
        jenis_pesawat: row.jenis_pesawat,
        luas_efektif_m2: row.luas_efektif_m2
      }
    });
    await prisma.$executeRaw`
      UPDATE aircraft_types
      SET wingspan_m = ${row.wingspan_m}, mtow_kg = ${row.mtow_kg}
      WHERE id = ${aircraftType.id}
    `;
    console.log(`Aircraft Type ensured: ${row.jenis_pesawat} (Wingspan: ${row.wingspan_m}m, MTOW: ${row.mtow_kg}kg, Luas: ${row.luas_efektif_m2}m²)`);

    // Step 2: Upsert master_tariff, langsung link ke aircraft_type_id
    await prisma.master_tariffs.upsert({
      where: { kode_tarif: row.kode_tarif },
      update: {
        aircraft_type_id: aircraftType.id,
        tarif: row.tarif,
        dasar_hukum: PERDA_LEGAL_BASIS
      },
      create: {
        kode_tarif:       row.kode_tarif,
        jenis_layanan:    'Sewa Hanggar',
        objek:            row.jenis_pesawat,
        aircraft_type_id: aircraftType.id,
        satuan:           'unit/malam',
        tarif:            row.tarif,
        dasar_hukum:      PERDA_LEGAL_BASIS,
        status:           'Active'
      }
    });
    console.log(`Tariff linked: ${row.kode_tarif} → aircraft_type_id ${aircraftType.id}`);
  }

  // Tarif non-pesawat (Apron & Ruangan) — tidak perlu aircraft_type_id
  const nonAircraftTariffs = [
    { kode_tarif: 'TRF-APRON-ALL',    jenis_layanan: 'Sewa Apron',   objek: 'Penggunaan Apron Area',             satuan: 'unit/malam', tarif: 2000000 },
    // Di Dalam Terminal
    { kode_tarif: 'TRF-RMG-IN-TB',    jenis_layanan: 'Sewa Ruangan', objek: 'Terminal - Terbuka tanpa AC',       satuan: 'm2/bulan',   tarif: 31000 },
    { kode_tarif: 'TRF-RMG-IN-TT',    jenis_layanan: 'Sewa Ruangan', objek: 'Terminal - Tertutup tanpa AC',      satuan: 'm2/bulan',   tarif: 48000 },
    { kode_tarif: 'TRF-RMG-IN-TBAC',  jenis_layanan: 'Sewa Ruangan', objek: 'Terminal - Terbuka dengan AC',     satuan: 'm2/bulan',   tarif: 65000 },
    { kode_tarif: 'TRF-RMG-IN-TTAC',  jenis_layanan: 'Sewa Ruangan', objek: 'Terminal - Tertutup dengan AC',    satuan: 'm2/bulan',   tarif: 72000 },
    // Di Luar Terminal
    { kode_tarif: 'TRF-RMG-OUT-TB',   jenis_layanan: 'Sewa Ruangan', objek: 'Luar Terminal - Terbuka tanpa AC',    satuan: 'm2/bulan',   tarif: 21000 },
    { kode_tarif: 'TRF-RMG-OUT-TT',   jenis_layanan: 'Sewa Ruangan', objek: 'Luar Terminal - Tertutup tanpa AC',   satuan: 'm2/bulan',   tarif: 38000 },
    { kode_tarif: 'TRF-RMG-OUT-TBAC', jenis_layanan: 'Sewa Ruangan', objek: 'Luar Terminal - Terbuka dengan AC',  satuan: 'm2/bulan',   tarif: 55000 },
    { kode_tarif: 'TRF-RMG-OUT-TTAC', jenis_layanan: 'Sewa Ruangan', objek: 'Luar Terminal - Tertutup dengan AC', satuan: 'm2/bulan',   tarif: 72000 },
  ];

  for (const t of nonAircraftTariffs) {
    await prisma.master_tariffs.upsert({
      where: { kode_tarif: t.kode_tarif },
      update: { tarif: t.tarif, objek: t.objek, satuan: t.satuan, dasar_hukum: PERDA_LEGAL_BASIS },
      create: { ...t, dasar_hukum: PERDA_LEGAL_BASIS, status: 'Active' }
    });
  }
  console.log('Non-aircraft tariffs seeded (Apron, Ruangan In & Out).');
  console.log('Seeding Aircraft Types & Tariffs finished.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
