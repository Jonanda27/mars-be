/**
 * Centralized Role & Permission Matrix (POIN 3 Excel).
 * Single source of truth for route authorization across mars-be.
 */

const ROLE_GROUPS = Object.freeze({
  // All-access Dishub structural roles
  DISHUB_ALL_ACCESS: [
    'superadmin',
    'kepala dinas',
    'sekretaris',
    'kepala_bidang',
    'kasi_hanggar',
    'dinas',
  ],

  // Approval MOU / PKS / Surat Izin Penggunaan Hanggar
  SURAT_APPROVERS: ['superadmin', 'kepala dinas', 'sekretaris'],

  // Approval Slot Parking Stand Hanggar / Apron
  SLOT_APPROVERS: ['superadmin', 'kepala dinas', 'kepala_bidang', 'dinas', 'admin'],

  // Penerbitan SKRD, SSRD, STRD & Update Realisasi Pembayaran
  BILLING_MANAGERS: ['superadmin', 'kasi_hanggar', 'dinas', 'admin'],

  // Pengawas Lapangan 1-3 (rilis pesawat masuk/keluar & dokumentasi)
  FIELD_CHECKIN_OPS: ['petugas', 'admin', 'superadmin', 'dinas', 'kepala dinas', 'kepala_bidang'],

  // Pengawas Lapangan 1-4 (termasuk Pengawas Lapangan 4 / Rekky untuk rekap bulanan) + Pimpinan Dishub
  FIELD_REKAP_READ: ['petugas', 'pengawas_rekap', 'admin', 'superadmin', 'dinas', 'kepala dinas', 'sekretaris', 'kepala_bidang', 'kasi_hanggar'],

  // Bendahara Penerima
  TREASURY_ROLES: ['bendahara_penerima'],

  // Akses Tamu Read-Only (Preview, Download Laporan, Print/Cetak)
  GUEST_AUDITORS: ['apip', 'bpk'],

  // Gabungan akses baca laporan, realisasi pembayaran, dan invoice
  FINANCIAL_REPORT_READ: [
    'superadmin',
    'kepala dinas',
    'sekretaris',
    'kepala_bidang',
    'kasi_hanggar',
    'dinas',
    'admin',
    'bendahara_penerima',
    'bapenda',
    'apip',
    'bpk',
  ],
});

module.exports = {
  ROLE_GROUPS,
};
