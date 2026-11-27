const prisma = require('../config/db');

const getAllTariffs = async () => {
  return await prisma.master_tariffs.findMany({
    orderBy: { id: 'asc' }
  });
};

const getTariffById = async (id) => {
  const tariff = await prisma.master_tariffs.findUnique({
    where: { id: Number.parseInt(id, 10) }
  });
  if (!tariff) throw new Error('Tariff not found');
  return tariff;
};

const createTariff = async (data) => {
  const { kode_tarif, jenis_layanan, objek, satuan, tarif, dasar_hukum, valid_from, valid_to, status } = data;
  
  const parsedTarif = Number.parseFloat(tarif);
  if (!Number.isFinite(parsedTarif) || parsedTarif <= 0) {
    const err = new Error('Nilai tarif harus berupa angka positif lebih dari 0');
    err.statusCode = 400;
    throw err;
  }

  const existing = await prisma.master_tariffs.findUnique({
    where: { kode_tarif }
  });

  if (existing) {
    throw new Error('Kode Tarif already exists');
  }

  return await prisma.master_tariffs.create({
    data: {
      kode_tarif,
      jenis_layanan,
      objek,
      satuan,
      tarif: parsedTarif,
      dasar_hukum,
      valid_from: valid_from ? new Date(valid_from) : null,
      valid_to: valid_to ? new Date(valid_to) : null,
      status: status || 'Active'
    }
  });
};

const updateTariff = async (id, data) => {
  const { kode_tarif, jenis_layanan, objek, satuan, tarif, dasar_hukum, valid_from, valid_to, status } = data;

  let parsedTarif = undefined;
  if (tarif !== undefined && tarif !== null && tarif !== '') {
    parsedTarif = Number.parseFloat(tarif);
    if (!Number.isFinite(parsedTarif) || parsedTarif <= 0) {
      const err = new Error('Nilai tarif harus berupa angka positif lebih dari 0');
      err.statusCode = 400;
      throw err;
    }
  }

  return await prisma.master_tariffs.update({
    where: { id: Number.parseInt(id, 10) },
    data: {
      kode_tarif,
      jenis_layanan,
      objek,
      satuan,
      tarif: parsedTarif,
      dasar_hukum,
      valid_from: valid_from ? new Date(valid_from) : null,
      valid_to: valid_to ? new Date(valid_to) : null,
      status,
      updated_at: new Date()
    }
  });
};

const deleteTariff = async (id) => {
  return await prisma.master_tariffs.delete({
    where: { id: Number.parseInt(id, 10) }
  });
};

module.exports = {
  getAllTariffs,
  getTariffById,
  createTariff,
  updateTariff,
  deleteTariff
};
