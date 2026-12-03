const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');
const prisma = new PrismaClient();

async function main() {
  console.log('=== Seeding Pengguna & Profil Penyewa Resmi (Clean, Tanpa Duplikat) ===');

  const defaultPassword = 'password123';
  const salt = await bcrypt.genSalt(10);
  const password_hash = await bcrypt.hash(defaultPassword, salt);

  const timAirport = await prisma.airports.findUnique({ where: { kode_bandara: 'TIM' } });
  const ilagaAirport = await prisma.mini_airports.findUnique({ where: { kode_bandara: 'ILA' } });
  const enarotaliAirport = await prisma.mini_airports.findUnique({ where: { kode_bandara: 'EWI' } });
  const bilogaiAirport = await prisma.mini_airports.findUnique({ where: { kode_bandara: 'UGU' } });

  // 1 akun kanonik per role / unit kerja (tanpa duplikat)
  const usersData = [
    // 1. Super Admin
    {
      username: 'superadmin',
      role: 'superadmin',
      airport_id: null,
      mini_airport_id: null,
      nama_lengkap: 'Super Administrator MARS',
      jabatan: 'Super Admin Sistem'
    },

    // 2. Admin Mozes Kilangin (Umum & Sub-Divisi)
    {
      username: 'admin',
      role: 'admin',
      airport_id: timAirport?.id || null,
      mini_airport_id: null,
      nama_lengkap: 'Admin UPBU Mozes Kilangin',
      jabatan: 'Administrator Operasional Bandara'
    },
    {
      username: 'adminhanggar',
      role: 'admin_hanggar',
      airport_id: timAirport?.id || null,
      mini_airport_id: null,
      nama_lengkap: 'Admin Hanggar Mozes Kilangin',
      jabatan: 'Admin Sewa Hanggar'
    },
    {
      username: 'adminapron',
      role: 'admin_apron',
      airport_id: timAirport?.id || null,
      mini_airport_id: null,
      nama_lengkap: 'Admin Apron Mozes Kilangin',
      jabatan: 'Admin Sewa Apron'
    },
    {
      username: 'adminruangan',
      role: 'admin_ruangan',
      airport_id: timAirport?.id || null,
      mini_airport_id: null,
      nama_lengkap: 'Admin Ruangan Mozes Kilangin',
      jabatan: 'Admin Sewa Ruangan'
    },

    // 3. Admin Mini Airport (Ilaga, Enarotali, Bilogai)
    {
      username: 'admin_ilaga',
      role: 'admin_mini_airport',
      airport_id: null,
      mini_airport_id: ilagaAirport?.id || null,
      nama_lengkap: 'Admin Mini Airport Ilaga',
      jabatan: 'Admin Bandara Perintis Ilaga'
    },
    {
      username: 'admin_enarotali',
      role: 'admin_mini_airport',
      airport_id: null,
      mini_airport_id: enarotaliAirport?.id || null,
      nama_lengkap: 'Admin Mini Airport Enarotali',
      jabatan: 'Admin Bandara Perintis Enarotali'
    },
    {
      username: 'admin_bilogai',
      role: 'admin_mini_airport',
      airport_id: null,
      mini_airport_id: bilogaiAirport?.id || null,
      nama_lengkap: 'Admin Mini Airport Bilogai',
      jabatan: 'Admin Bandara Perintis Bilogai'
    },

    // 4. Pengawas Lapangan Mozes Kilangin (1-3 Operasional & 4 Rekap Bulanan)
    {
      username: 'petugas',
      role: 'petugas',
      airport_id: timAirport?.id || null,
      mini_airport_id: null,
      nama_lengkap: 'Pengawas Lapangan (Cyrilus / Boby / Ladjuma)',
      jabatan: 'Pengawas Lapangan Hanggar & Apron'
    },
    {
      username: 'pengawas_rekap',
      role: 'pengawas_rekap',
      airport_id: timAirport?.id || null,
      mini_airport_id: null,
      nama_lengkap: 'Rekky (Pengawas Lapangan 4)',
      jabatan: 'Pengawas Lapangan 4 / Rekap Realisasi Bulanan'
    },

    // 5. Petugas Lapangan Mini Airport (Ilaga, Enarotali, Bilogai)
    {
      username: 'petugas_ilaga',
      role: 'petugas_mini_airport',
      airport_id: null,
      mini_airport_id: ilagaAirport?.id || null,
      nama_lengkap: 'Petugas Lapangan Ilaga',
      jabatan: 'Petugas Bandara Perintis Ilaga'
    },
    {
      username: 'petugas_enarotali',
      role: 'petugas_mini_airport',
      airport_id: null,
      mini_airport_id: enarotaliAirport?.id || null,
      nama_lengkap: 'Petugas Lapangan Enarotali',
      jabatan: 'Petugas Bandara Perintis Enarotali'
    },
    {
      username: 'petugas_bilogai',
      role: 'petugas_mini_airport',
      airport_id: null,
      mini_airport_id: bilogaiAirport?.id || null,
      nama_lengkap: 'Petugas Lapangan Bilogai',
      jabatan: 'Petugas Bandara Perintis Bilogai'
    },

    // 6. Struktural Dinas Perhubungan Kab. Mimika (POIN 3 & POIN 6)
    {
      username: 'dinas',
      role: 'dinas',
      airport_id: null,
      mini_airport_id: null,
      nama_lengkap: 'Dinas Perhubungan Kab. Mimika',
      jabatan: 'Regulator Dinas Perhubungan'
    },
    {
      username: 'kepala_dinas',
      role: 'kepala dinas',
      airport_id: null,
      mini_airport_id: null,
      nama_lengkap: 'ALFASIAH, S.STP.,M.Si.',
      jabatan: 'Kepala Dinas Perhubungan Kabupaten Mimika',
      pangkat: 'Pembina Tk.I (IV/b)',
      nip: '19770818 199511 2 001'
    },
    {
      username: 'sekretaris',
      role: 'sekretaris',
      airport_id: null,
      mini_airport_id: null,
      nama_lengkap: 'DJOKO IRAWAN, E.E., M.M',
      jabatan: 'Sekretaris Dinas Perhubungan Kabupaten Mimika',
      pangkat: 'Pembina Tk. I (III/d)',
      nip: '19780720 200212 1 001'
    },
    {
      username: 'kabid',
      role: 'kepala_bidang',
      airport_id: null,
      mini_airport_id: null,
      nama_lengkap: 'Y. JEFRI PAWARA, S.T., M.Si',
      jabatan: 'Kepala Bidang Dinas Perhubungan Kabupaten Mimika',
      pangkat: 'Pembina (IV/a)',
      nip: '19771006 200904 1 003'
    },
    {
      username: 'kasi_hanggar',
      role: 'kasi_hanggar',
      airport_id: null,
      mini_airport_id: null,
      nama_lengkap: 'YASRIANI, S.E',
      jabatan: 'Kepala Seksi / PIC Hanggar',
      pangkat: 'Penata Tk. I (III/d)',
      nip: '19761231 200605 2 001'
    },

    // 7. Bendahara Penerima, Pembantu Bendahara & BAPENDA
    {
      username: 'bendahara',
      role: 'bendahara_penerima',
      airport_id: null,
      mini_airport_id: null,
      nama_lengkap: 'Bendahara Penerima Dishub',
      jabatan: 'Bendahara Penerima'
    },
    {
      username: 'pembantu_bendahara',
      role: 'pembantu_bendahara',
      airport_id: null,
      mini_airport_id: null,
      nama_lengkap: 'Pembantu Bendahara Penerima',
      jabatan: 'Pembantu Bendahara Penerima'
    },
    {
      username: 'bapenda',
      role: 'bapenda',
      airport_id: null,
      mini_airport_id: null,
      nama_lengkap: 'BAPENDA Kab. Mimika',
      jabatan: 'Badan Pendapatan Daerah'
    },

    // 8. Akses Tamu Read-Only (Auditor, BPK, Inspektorat)
    {
      username: 'auditor',
      role: 'auditor',
      airport_id: null,
      mini_airport_id: null,
      nama_lengkap: 'Auditor Internal',
      jabatan: 'Auditor (Akses Tamu Read-Only)'
    },
    {
      username: 'bpk',
      role: 'bpk',
      airport_id: null,
      mini_airport_id: null,
      nama_lengkap: 'Tim Pemeriksa BPK',
      jabatan: 'BPK RI (Akses Tamu Read-Only)'
    },
    {
      username: 'inspektorat',
      role: 'inspektorat',
      airport_id: null,
      mini_airport_id: null,
      nama_lengkap: 'Inspektorat Daerah',
      jabatan: 'Inspektorat (Akses Tamu Read-Only)'
    }
  ];

  for (const u of usersData) {
    await prisma.users.upsert({
      where: { username: u.username },
      update: {
        role: u.role,
        airport_id: u.airport_id,
        mini_airport_id: u.mini_airport_id,
        password_hash,
        nama_lengkap: u.nama_lengkap || null,
        jabatan: u.jabatan || null,
        pangkat: u.pangkat || null,
        nip: u.nip || null
      },
      create: {
        username: u.username,
        password_hash,
        role: u.role,
        airport_id: u.airport_id,
        mini_airport_id: u.mini_airport_id,
        nama_lengkap: u.nama_lengkap || null,
        jabatan: u.jabatan || null,
        pangkat: u.pangkat || null,
        nip: u.nip || null
      }
    });
    console.log(`✓ User seeded: ${u.username} (role: '${u.role}')`);
  }

  // Referensi Tipe Pesawat
  const c208Type = await prisma.aircraft_types.findUnique({ where: { jenis_pesawat: 'Cessna Caravan C208' } });
  const dhc6Type = await prisma.aircraft_types.findUnique({ where: { jenis_pesawat: 'DHC-6 Series' } });
  const as350Type = await prisma.aircraft_types.findUnique({ where: { jenis_pesawat: 'AS350 Series' } });

  // 8 Wajib Retribusi / Tenant Resmi (POIN NO 2 Excel)
  const officialTenantsData = [
    {
      username: 'asian_one_air',
      code: 'TENANT-AOA-01',
      name: 'PT. ASIAN ONE AIR',
      npwp: '0013 4391 0400 7000',
      nib: '8120003843219',
      alamat: 'Rukan Central 88, Blok C, Jl. Trembesi No. 188, Pademangan Timur, Jakarta Utara 14410',
      pic: 'Silvi Herawaty (WA Staf: Emy 085230306148)',
      telp: '08111887418',
      email: 'ga@asianoneair.com',
      fleet: [
        { reg: 'PK-LTF', typeId: c208Type?.id || null, mtow: 3629, cap: 12 },
        { reg: 'PK-LTG', typeId: c208Type?.id || null, mtow: 3629, cap: 12 },
        { reg: 'PK-LTY', typeId: as350Type?.id || null, mtow: 2250, cap: 5 }
      ]
    },
    {
      username: 'aviasi_puncak_papua',
      code: 'TENANT-APP-01',
      name: 'PT. AVIASI PUNCAK PAPUA (APP)',
      npwp: '-',
      nib: '-',
      alamat: 'Bandar Udara Mozes Kilangin, Timika, Papua Tengah',
      pic: 'PIC PT. APP',
      telp: '-',
      email: 'ops@aviasipuncakpapua.co.id',
      fleet: [{ reg: 'PK-PPW', typeId: c208Type?.id || null, mtow: 3629, cap: 12 }]
    },
    {
      username: 'trigana_air',
      code: 'TENANT-TAS-01',
      name: 'PT. TRIGANA AIR SERVICES',
      npwp: '-',
      nib: '-',
      alamat: 'Jl. Baru, Bandar Udara Mozes Kilangin, Timika',
      pic: 'SIGIT (WA: 081317914084)',
      telp: '081248883987',
      email: 'flops.trigana@gmail.com',
      fleet: []
    },
    {
      username: 'nasional_global_aviation',
      code: 'TENANT-NGA-01',
      name: 'PT. NASIONAL GLOBAL AVIATION',
      npwp: '-',
      nib: '-',
      alamat: 'Tomang Tol Raya Jln. Kedoya Agave Block 2 No. 20 Kebun Jeruk, Jakarta Barat 11520',
      pic: 'YASRI (WA: 0811494807)',
      telp: '08215501075',
      email: 'head.office@ngavia.com',
      fleet: [
        { reg: 'PK-NGT', typeId: c208Type?.id || null, mtow: 3629, cap: 12 },
        { reg: 'PK-NGW', typeId: c208Type?.id || null, mtow: 3629, cap: 12 }
      ]
    },
    {
      username: 'alda_trans_papua',
      code: 'TENANT-ATP-01',
      name: 'PT. ALDA TRANS PAPUA',
      npwp: '-',
      nib: '-',
      alamat: 'Jl. Telkom No.01 Sentani, Jayapura 99352',
      pic: 'IWAN (WA: 081248787415)',
      telp: '0967592651',
      email: 'ops.control@aldaair.com',
      fleet: [{ reg: 'PK-DLT', typeId: c208Type?.id || null, mtow: 3629, cap: 12 }]
    },
    {
      username: 'semua_aviasi_mandiri',
      code: 'TENANT-SAM-01',
      name: 'PT. SEMUA AVIASI MANDIRI',
      npwp: '-',
      nib: '-',
      alamat: 'Jl. Landmark Pluit Lantai 1/E18 RT 08 RW 10, Jakarta 14450',
      pic: 'NAJIB (WA: 082197950865)',
      telp: '021 6632 662',
      email: 'admin@yasa-sam.net',
      fleet: [{ reg: 'PK-SMS', typeId: dhc6Type?.id || null, mtow: 5670, cap: 19 }]
    },
    {
      username: 'ikairos_air',
      code: 'TENANT-IKR-01',
      name: 'PT. IKAIROS AIR SERVICES',
      npwp: '-',
      nib: '-',
      alamat: 'Bandar Udara Mozes Kilangin, Timika, Papua Tengah',
      pic: 'PIC PT. Ikairos',
      telp: '-',
      email: 'ops@ikairosair.co.id',
      fleet: []
    },
    {
      username: 'abadi_mega_angkutan',
      code: 'TENANT-AMA-01',
      name: 'PT. ABADI MEGA ANGKUTAN NUSANTARA',
      npwp: '42.353.547.5-011.000',
      nib: '1231000522755',
      alamat: 'Revenue Tower (Regus) Lantai 19, SCBD Lot 13 District 8, Jl. Jend. Sudirman No. 52-53, Jakarta Selatan 12190',
      pic: 'Fauzan (WA: 085216027437)',
      telp: '02129888396',
      email: 'amanoss2021@gmail.com',
      fleet: [{ reg: 'PK-WNU', typeId: null, mtow: 7257, cap: 2 }]
    }
  ];

  for (const ot of officialTenantsData) {
    const u = await prisma.users.upsert({
      where: { username: ot.username },
      update: {
        role: 'tenant',
        password_hash,
        nama_lengkap: ot.name,
        jabatan: 'Operator / Maskapai Pengguna Hanggar'
      },
      create: {
        username: ot.username,
        role: 'tenant',
        password_hash,
        nama_lengkap: ot.name,
        jabatan: 'Operator / Maskapai Pengguna Hanggar'
      }
    });
    const tenantRec = await prisma.tenants.upsert({
      where: { tenant_id_str: ot.code },
      update: {
        user_id: u.id,
        nama_perusahaan: ot.name,
        npwp: ot.npwp,
        nib: ot.nib,
        alamat: ot.alamat,
        pic: ot.pic,
        nomor_telepon: ot.telp,
        email: ot.email,
        status_verifikasi: 'Verified'
      },
      create: {
        user_id: u.id,
        tenant_id_str: ot.code,
        nama_perusahaan: ot.name,
        jenis_tenant: 'Maskapai',
        npwp: ot.npwp,
        nib: ot.nib,
        alamat: ot.alamat,
        pic: ot.pic,
        nomor_telepon: ot.telp,
        email: ot.email,
        status_verifikasi: 'Verified',
        status_pembayaran: 'Current'
      }
    });
    for (const f of ot.fleet) {
      await prisma.aircrafts.upsert({
        where: { registration_number: f.reg },
        update: {
          operator: ot.name,
          aircraft_owner: ot.name,
          tenant_id: tenantRec.id,
          aircraft_type_id: f.typeId,
          mtow: f.mtow,
          capacity: f.cap,
          status: 'Active'
        },
        create: {
          registration_number: f.reg,
          operator: ot.name,
          aircraft_owner: ot.name,
          tenant_id: tenantRec.id,
          aircraft_type_id: f.typeId,
          mtow: f.mtow,
          capacity: f.cap,
          status: 'Active'
        }
      });
    }
    console.log(`✓ Official Tenant ready: ${ot.name} (${ot.fleet.length} armada)`);
  }

  console.log('=== Seeding Users & Tenants Selesai (Bersih Tanpa Duplikat) ===\n');
}

main()
  .catch((e) => {
    console.error('Error saat seeding users & tenants:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
