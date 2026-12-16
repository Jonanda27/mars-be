const prisma = require('../config/db');

/**
 * Logika Perhitungan Retribusi Pesawat (Hanggar & Apron)
 * Berdasarkan aturan Perda Pemkab Mimika (per unit per malam)
 */
exports.calculateParkingFee = async (parking_location, is_overnight, aircraft_type_id, total_nights = 1) => {
  // Setiap pesawat yang sudah check-in & check-out dihitung minimal 1 malam
  const effectiveNights = Math.max(1, Number(total_nights) || 1);
  if (!is_overnight && effectiveNights < 1) {
    return 0;
  }

  // Hitung berdasarkan Lokasi & Tipe Pesawat dari master_tariffs
  // Kita cari tarif aktif dari master_tariffs
  const isApronLocation = (parking_location || '').toLowerCase().includes('apron');
  let jenis_layanan = isApronLocation ? 'Sewa Apron' : 'Sewa Hanggar';

  const tariff = await prisma.master_tariffs.findFirst({
    where: {
      jenis_layanan: {
        contains: isApronLocation ? 'Apron' : 'Hanggar',
        mode: 'insensitive'
      },
      aircraft_type_id: aircraft_type_id,
      status: 'Active'
    },
    orderBy: { created_at: 'desc' }
  });

  if (!tariff) {
    // Fallback jika tidak ditemukan tarif spesifik
    console.warn(`Tarif tidak ditemukan untuk ${jenis_layanan} dan aircraft_type_id ${aircraft_type_id}`);
    
    // Coba cari tarif umum (contoh: tanpa aircraft_type_id)
    const generalTariff = await prisma.master_tariffs.findFirst({
      where: {
        jenis_layanan: {
          contains: isApronLocation ? 'Apron' : 'Hanggar',
          mode: 'insensitive'
        },
        status: 'Active'
      },
      orderBy: { created_at: 'desc' }
    });
    
    if (generalTariff) {
       return Number(generalTariff.tarif) * effectiveNights;
    }
    
    return 0; 
  }

  return Number(tariff.tarif) * effectiveNights;
};
