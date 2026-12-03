const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  console.log('Seeding Assets (1 Hanggar, 1 Apron, dan 16 Unit Ruangan Resmi Kompleks Hanggar)...');

  const timAirport = await prisma.airports.findUnique({ where: { kode_bandara: 'TIM' } });
  if (!timAirport) {
    console.log('Airport TIM not found, please run seed_airports_zones.js first.');
    return;
  }

  const zones = await prisma.zones.findMany({ where: { airport_id: timAirport.id } });
  const getZoneId = (suffix) => zones.find((z) => z.kode_zona === `TIM-${suffix}`)?.id;

  const tariffs = await prisma.master_tariffs.findMany();
  const getTariffId = (kode) => tariffs.find((t) => t.kode_tarif === kode)?.id;

  // Hapus ruangan dummy lama (TIM-RMG-01 s/d TIM-RMG-08) jika tidak terikat kontrak aktif
  const deletedDummy = await prisma.assets.deleteMany({
    where: {
      kode_aset: { startsWith: 'TIM-RMG-' },
      contracts: { none: {} },
      rental_applications: { none: {} }
    }
  });
  if (deletedDummy.count > 0) {
    console.log(`Removed ${deletedDummy.count} legacy dummy room assets (TIM-RMG-*).`);
  }

  const assetsData = [
    // ==========================================
    // 1. HANGGAR (Area Parkir Pesawat Hanggar)
    // ==========================================
    {
      kode_aset: 'TIM-HGR-01',
      jenis_aset: 'Hanggar',
      nama_aset: 'Hanggar Mozes Kilangin',
      airport_id: timAirport.id,
      zone_id: getZoneId('HNGR'),
      lokasi: 'Sisi Timur Apron',
      koordinat_gis: '-4.526337, 136.876091',
      luas: 2700,
      satuan: 'm²',
      kapasitas: '3 Pesawat Narrow Body',
      kondisi: 'Baik',
      status: 'Available',
      master_tariff_id: null,
      spesifikasi_detail: {
        tinggi_bangunan: '20 Meter',
        kapasitas_pesawat: '3 Pesawat Narrow Body (Boeing 737 / Airbus A320)',
        jenis_pesawat: 'Boeing 737, ATR 72, Twin Otter, Caravan, Helicopter',
        fasilitas_listrik: '30.000 VA (3 Phase)',
        fasilitas_air: 'PAM & Sumur Bor',
        pintu_hanggar: 'Motorized Sliding Door (Lebar 45m)',
        apron_connection: 'Akses Langsung ke Taxiway Alpha',
        fire_safety: 'Hydrant, Fire Extinguisher, Smoke Detector',
        fasilitas_lainnya: 'CCTV 24 Jam'
      }
    },

    // ==========================================
    // 2. APRON (Area Parkir Pesawat Apron)
    // ==========================================
    {
      kode_aset: 'TIM-APRN-01',
      jenis_aset: 'Apron',
      nama_aset: 'Apron Mozes Kilangin',
      airport_id: timAirport.id,
      zone_id: getZoneId('APRN'),
      lokasi: 'Airside Mozes Kilangin',
      koordinat_gis: '-4.526385, 136.878047',
      luas: 5000,
      satuan: 'm²',
      kapasitas: '4 Parking Stand Pesawat',
      kondisi: 'Baik',
      status: 'Available',
      master_tariff_id: getTariffId('TRF-APRON-ALL') || null,
      spesifikasi_detail: {
        tipe_perkerasan: 'Rigid Pavement (PCN 70/R/C/W/T)',
        kapasitas_parking_stand: '4 Stand Pesawat',
        penerangan: 'Floodlight Apron LED',
        fasilitas_ground: 'Ground Power Unit (GPU) Area, Pushback Area',
        fire_safety: 'Akses Langsung PKP-PK',
        keamanan: 'Akses Terbatas Airside, CCTV 24 Jam'
      }
    }
  ];

  // ==========================================
  // 3. 16 UNIT RUANGAN RESMI KOMPLEKS HANGGAR (Blok A1-A4 & B1-B4, Lantai 1 & 2)
  // Sesuai Sheet: MASA BERLAKU, MOU, PEMBAYARAN (10 Terpakai, 6 Tersedia)
  // ==========================================
  const officialRooms = [
    // Blok A
    { code: 'A1-L1', name: 'Ruangan Hanggar A1 Lantai 1', blok: 'A1', lantai: 1, ac: true, status: 'Occupied', lat: -4.526310, lng: 136.876010 },
    { code: 'A1-L2', name: 'Ruangan Hanggar A1 Lantai 2', blok: 'A1', lantai: 2, ac: false, status: 'Occupied', lat: -4.526315, lng: 136.876025 },
    { code: 'A2-L1', name: 'Ruangan Hanggar A2 Lantai 1', blok: 'A2', lantai: 1, ac: true, status: 'Occupied', lat: -4.526320, lng: 136.876040 },
    { code: 'A2-L2', name: 'Ruangan Hanggar A2 Lantai 2', blok: 'A2', lantai: 2, ac: true, status: 'Available', lat: -4.526325, lng: 136.876055 },
    { code: 'A3-L1', name: 'Ruangan Hanggar A3 Lantai 1', blok: 'A3', lantai: 1, ac: true, status: 'Occupied', lat: -4.526330, lng: 136.876070 },
    { code: 'A3-L2', name: 'Ruangan Hanggar A3 Lantai 2', blok: 'A3', lantai: 2, ac: true, status: 'Available', lat: -4.526335, lng: 136.876085 },
    { code: 'A4-L1', name: 'Ruangan Hanggar A4 Lantai 1', blok: 'A4', lantai: 1, ac: true, status: 'Occupied', lat: -4.526340, lng: 136.876100 },
    { code: 'A4-L2', name: 'Ruangan Hanggar A4 Lantai 2', blok: 'A4', lantai: 2, ac: true, status: 'Occupied', lat: -4.526345, lng: 136.876115 },
    // Blok B
    { code: 'B1-L1', name: 'Ruangan Hanggar B1 Lantai 1', blok: 'B1', lantai: 1, ac: false, status: 'Occupied', lat: -4.526360, lng: 136.876010 },
    { code: 'B1-L2', name: 'Ruangan Hanggar B1 Lantai 2', blok: 'B1', lantai: 2, ac: true, status: 'Available', lat: -4.526365, lng: 136.876025 },
    { code: 'B2-L1', name: 'Ruangan Hanggar B2 Lantai 1', blok: 'B2', lantai: 1, ac: true, status: 'Occupied', lat: -4.526370, lng: 136.876040 },
    { code: 'B2-L2', name: 'Ruangan Hanggar B2 Lantai 2', blok: 'B2', lantai: 2, ac: true, status: 'Available', lat: -4.526375, lng: 136.876055 },
    { code: 'B3-L1', name: 'Ruangan Hanggar B3 Lantai 1', blok: 'B3', lantai: 1, ac: true, status: 'Occupied', lat: -4.526380, lng: 136.876070 },
    { code: 'B3-L2', name: 'Ruangan Hanggar B3 Lantai 2', blok: 'B3', lantai: 2, ac: true, status: 'Available', lat: -4.526385, lng: 136.876085 },
    { code: 'B4-L1', name: 'Ruangan Hanggar B4 Lantai 1', blok: 'B4', lantai: 1, ac: true, status: 'Occupied', lat: -4.526390, lng: 136.876100 },
    { code: 'B4-L2', name: 'Ruangan Hanggar B4 Lantai 2', blok: 'B4', lantai: 2, ac: true, status: 'Available', lat: -4.526395, lng: 136.876115 }
  ];

  const acTariffId = getTariffId('TRF-RMG-OUT-TTAC') || getTariffId('TRF-RNG-OUT-T-AC') || null;
  const nonAcTariffId = getTariffId('TRF-RMG-OUT-TT') || getTariffId('TRF-RNG-OUT-TA-AC') || null;

  for (const room of officialRooms) {
    assetsData.push({
      kode_aset: `TIM-RNG-${room.code}`,
      jenis_aset: 'Ruangan',
      nama_aset: room.name,
      airport_id: timAirport.id,
      zone_id: getZoneId('HNGR') || getZoneId('TERM'),
      lokasi: `Gedung Hanggar Mozes Kilangin - Blok ${room.blok}, Lantai ${room.lantai}`,
      koordinat_gis: `${room.lat}, ${room.lng}`,
      luas: 40,
      satuan: 'm²',
      kapasitas: room.ac ? 'Kantor Operasional Maskapai (6-8 Orang)' : 'Ruang Teknis / Logistik (Non-AC)',
      kondisi: 'Baik',
      status: room.status,
      master_tariff_id: room.ac ? acTariffId : nonAcTariffId,
      spesifikasi_detail: {
        lokasi_zona: 'Di Luar Terminal',
        blok: room.blok,
        lantai: room.lantai,
        tipe_ruangan: 'Tertutup',
        fasilitas_ac: room.ac,
        tarif_per_m2_bulan: room.ac ? 72000 : 38000,
        fasilitas_listrik: '2.200 VA'
      }
    });
  }

  for (const asset of assetsData) {
    const { spesifikasi_detail, ...coreData } = asset;
    await prisma.assets.upsert({
      where: { kode_aset: asset.kode_aset },
      update: {
        ...coreData,
        spesifikasi_detail: spesifikasi_detail || undefined
      },
      create: {
        ...coreData,
        spesifikasi_detail: spesifikasi_detail || undefined
      }
    });
    console.log(`Asset ensured: ${asset.kode_aset} - ${asset.nama_aset} (${asset.status})`);
  }

  console.log('Seeding Assets finished (16 official rooms + Hanggar + Apron).');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
