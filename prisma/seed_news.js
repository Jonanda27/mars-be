const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const INITIAL_NEWS = [
  {
    id: 1,
    category: 'Transformasi Digital',
    published_date: '30 September 2026',
    title: 'Implementasi Penuh e-SKRD & Setoran Bank Papua Tingkatkan Akuntabilitas PAD Mimika',
    summary: 'Sistem penerbitan SKRD elektronik terintegrasi Bank Papua beroperasi penuh memangkas waktu verifikasi pembayaran mitra penerbangan.',
    content: 'Dinas Perhubungan Kabupaten Mimika resmi mengimplementasikan integrasi menyeluruh layanan digital MARS (Mimika Airport Revenue System) di UPBU Mozes Kilangin. Seluruh Wajib Retribusi kini dapat menerbitkan invoice elektronik dan melakukan penyetoran nontunai ke Rekening Penampungan Retribusi DISHUB Bank Papua (1040201222333) serta verifikasi e-SSRD.',
    image_url: '/images/news/news-1.jpg',
    read_time: '3 min read',
    author: 'Tim Humas Dishub Mimika',
    is_published: true
  },
  {
    id: 2,
    category: 'Prestasi & Layanan',
    published_date: '19 September 2026',
    title: 'Standar Pelayanan Prima UPBU Mozes Kilangin Raih Apresiasi Ditjen Hubud RI',
    summary: 'Peningkatan fasilitas customer service, ketepatan data apron, dan kenyamanan terminal keberangkatan mendapatkan pengakuan nasional.',
    content: 'Kementerian Perhubungan Republik Indonesia melalui Ditjen Perhubungan Udara memberikan apresiasi atas peningkatan mutu layanan di Bandara Mozes Kilangin Timika. Fasilitas customer care dan integrasi data penerbangan digital dinilai berhasil meningkatkan kepuasan penumpang serta mitra maskapai.',
    image_url: '/images/news/news-2.jpg',
    read_time: '4 min read',
    author: 'Bagian Operasi Pelayanan',
    is_published: true
  },
  {
    id: 3,
    category: 'Penerbangan Pedalaman',
    published_date: '08 September 2026',
    title: 'Pemberitahuan Cuaca & Keselamatan Operasi Penerbangan Rute Pegunungan Papua Tengah',
    summary: 'Protokol kesiapsiagaan operasional armada perintis menghadapi pola angin muson dan visibilitas di 14 pos lapangan terbang.',
    content: 'Badan Meteorologi dan Otoritas Bandara menerbitkan panduan keselamatan penerbangan untuk operator armada perintis dan charter. Koordinasi pengawasan lapangan diintensifkan pada pos perintis ketinggian guna menjaga keselamatan armada, penumpang, dan kargo logistik.',
    image_url: '/images/news/news-3.jpg',
    read_time: '2 min read',
    author: 'Otoritas Keselamatan Bandara',
    is_published: true
  },
  {
    id: 4,
    category: 'Infrastruktur & MRO',
    published_date: '28 Agustus 2026',
    title: 'Optimalisasi Hanggar Perawatan & Penataan Slot Parkir Armada Maskapai Charter',
    summary: 'Penataan jadwal perawatan berkala armada pesawat berbobot MTOW tinggi dengan sistem booking slot terintegrasi MARS.',
    content: 'Untuk mendukung mobilitas armada perintis dan charter tambang, fasilitas hanggar dan area apron Bandara Mozes Kilangin kini menggunakan sistem monitoring kapasitas real-time. Hal ini mencegah bentrok jadwal perawatan dan memastikan transparansi penghitungan retribusi parkir.',
    image_url: '/images/news/news-4.jpg',
    read_time: '5 min read',
    author: 'Divisi Fasilitas & Apron',
    is_published: true
  },
  {
    id: 5,
    category: 'Tenant & Komersial',
    published_date: '18 Agustus 2026',
    title: 'Pembukaan Kawasan Kuliner & Gerai UMKM Baru di Terminal Keberangkatan Mozes Kilangin',
    summary: 'Dukungan penuh terhadap pelaku usaha lokal Mimika dengan sistem sewa ruang komersial yang transparan dan akuntabel.',
    content: 'Terminal keberangkatan Bandara Mozes Kilangin kini semakin hidup dengan hadirnya area lounge dan kafe modern bernuansa lokal. Seluruh gerai komersial telah terdata secara digital dalam sistem MARS untuk mempermudah perhitungan sewa ruang dan retribusi daerah secara berkala.',
    image_url: '/images/news/news-5.jpg',
    read_time: '3 min read',
    author: 'Unit Pengelolaan Tenant',
    is_published: true
  },
  {
    id: 6,
    category: 'Regulasi & Sinergi',
    published_date: '05 Agustus 2026',
    title: 'Rakor Terpadu Dishub Mimika & Pimpinan Maskapai Bahas Kepatuhan Retribusi Daerah',
    summary: 'Penyamaan persepsi implementasi Perda tarif jasa kebandarudaraan dan kemudahan pelunasan nontunai 24 jam.',
    content: 'Dinas Perhubungan Kabupaten Mimika menggelar forum koordinasi bersama seluruh pimpinan maskapai niaga dan perintis yang beroperasi di Timika. Forum ini memperkuat sinergi antara pemerintah daerah dan mitra penerbangan guna meningkatkan efisiensi dan transparansi pelayanan publik.',
    image_url: '/images/news/news-6.jpg',
    read_time: '4 min read',
    author: 'Sekretariat Dishub Mimika',
    is_published: true
  }
];

async function main() {
  console.log('=== Seeding Berita & Informasi Resmi MARS ===');
  for (const item of INITIAL_NEWS) {
    await prisma.$executeRaw`
      INSERT INTO news (id, title, category, published_date, summary, content, image_url, read_time, author, is_published)
      VALUES (${item.id}, ${item.title}, ${item.category}, ${item.published_date}, ${item.summary}, ${item.content}, ${item.image_url}, ${item.read_time}, ${item.author}, ${item.is_published})
      ON CONFLICT (id) DO UPDATE SET
        title = EXCLUDED.title,
        category = EXCLUDED.category,
        published_date = EXCLUDED.published_date,
        summary = EXCLUDED.summary,
        content = EXCLUDED.content,
        image_url = EXCLUDED.image_url,
        read_time = EXCLUDED.read_time,
        author = EXCLUDED.author,
        is_published = EXCLUDED.is_published,
        updated_at = NOW()
    `;
    console.log(`✓ News seeded: #${item.id} - ${item.title}`);
  }
  await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('news', 'id'), COALESCE((SELECT MAX(id) FROM news), 1), true);`);
  console.log('=== Seeding Berita Selesai ===');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
