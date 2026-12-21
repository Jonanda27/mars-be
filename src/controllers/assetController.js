const assetService = require('../services/assetService');
const { filterAssetsByScope, getAdminScope, classifyAsset, ADMIN_SCOPES } = require('../utils/adminScope');
const { normalizeRole } = require('../middlewares/authMiddleware');

const ALLOWED_ASSET_FIELDS = [
  'airport_id',
  'zone_id',
  'kode_aset',
  'jenis_aset',
  'nama_aset',
  'lokasi',
  'zona',
  'koordinat_gis',
  'luas',
  'satuan',
  'kapasitas',
  'kondisi',
  'status',
  'master_tariff_id',
  'foto',
  'dokumen_kepemilikan',
  'spesifikasi_detail'
];

const pickAllowedAssetFields = (body = {}) => {
  const payload = {};
  for (const key of ALLOWED_ASSET_FIELDS) {
    if (body[key] !== undefined) {
      payload[key] = body[key];
    }
  }
  return payload;
};

const isAssetAllowedForScope = (assetObj, scope) => {
  if (scope === ADMIN_SCOPES.HANGGAR_APRON) {
    const cls = classifyAsset(assetObj);
    return cls === 'HANGGAR' || cls === 'APRON';
  }
  if (scope === ADMIN_SCOPES.RUANGAN) {
    return classifyAsset(assetObj) === 'RUANGAN';
  }
  if (scope === ADMIN_SCOPES.MINI) {
    return Boolean(assetObj?.airport_id && Number(assetObj.airport_id) !== 1);
  }
  return true;
};

exports.getAssets = async (req, res, next) => {
  try {
    let airportId = null;
    const role = normalizeRole(req.user?.role);
    if (['admin', 'admin_hanggar_apron', 'admin_ruangan'].includes(role)) {
      airportId = req.user.airport_id || 1;
    }
    const assets = await assetService.fetchAssets(airportId);
    const scopedAssets = filterAssetsByScope(assets, req.user);
    res.status(200).json({ success: true, data: scopedAssets });
  } catch (error) {
    next(error);
  }
};

exports.getAsset = async (req, res, next) => {
  try {
    const asset = await assetService.fetchAssetById(req.params.id);
    res.status(200).json({ success: true, data: asset });
  } catch (error) {
    error.statusCode = 404;
    next(error);
  }
};

exports.createAsset = async (req, res, next) => {
  try {
    const { kode_aset, nama_aset, jenis_aset, luas } = req.body || {};
    if (!String(kode_aset || '').trim() || !String(nama_aset || '').trim() || !String(jenis_aset || '').trim()) {
      return res.status(400).json({
        success: false,
        message: 'Kode aset, nama aset, dan jenis aset wajib diisi.'
      });
    }
    if (luas !== undefined && luas !== null && (!Number.isFinite(Number(luas)) || Number(luas) <= 0)) {
      return res.status(400).json({
        success: false,
        message: 'Luas aset harus berupa angka lebih dari 0.'
      });
    }
    const scope = getAdminScope(req.user);
    const assetPayload = pickAllowedAssetFields(req.body);
    if (scope === ADMIN_SCOPES.MINI && !assetPayload.airport_id && req.user?.airport_id) {
      assetPayload.airport_id = Number(req.user.airport_id);
    }
    if (!isAssetAllowedForScope(assetPayload, scope)) {
      return res.status(403).json({
        success: false,
        message: `Anda hanya memiliki hak akses untuk menambah aset kategori ${scope}.`
      });
    }
    const newAsset = await assetService.addAsset(assetPayload);
    res.status(201).json({ success: true, message: 'Asset created', data: newAsset });
  } catch (error) {
    next(error);
  }
};

exports.updateAsset = async (req, res, next) => {
  try {
    const existing = await assetService.fetchAssetById(req.params.id);
    if (filterAssetsByScope([existing], req.user).length === 0) {
      return res.status(403).json({
        success: false,
        message: 'Anda tidak memiliki hak akses untuk mengubah aset di luar kategori Anda.'
      });
    }
    const scope = getAdminScope(req.user);
    const assetPayload = pickAllowedAssetFields(req.body);
    const mergedForScopeCheck = { ...existing, ...assetPayload };
    if (!isAssetAllowedForScope(mergedForScopeCheck, scope)) {
      return res.status(403).json({
        success: false,
        message: `Anda tidak dapat mengubah kategori/bandara aset ke luar scope ${scope}.`
      });
    }
    const updatedAsset = await assetService.updateAsset(req.params.id, assetPayload);
    res.status(200).json({ success: true, message: 'Asset updated', data: updatedAsset });
  } catch (error) {
    next(error);
  }
};

exports.deleteAsset = async (req, res, next) => {
  try {
    const existing = await assetService.fetchAssetById(req.params.id);
    if (filterAssetsByScope([existing], req.user).length === 0) {
      return res.status(403).json({
        success: false,
        message: 'Anda tidak memiliki hak akses untuk menghapus aset di luar kategori Anda.'
      });
    }
    await assetService.deleteAsset(req.params.id);
    res.status(200).json({ success: true, message: 'Asset deleted' });
  } catch (error) {
    next(error);
  }
};

exports.getAssetCapacity = async (req, res, next) => {
  try {
    const { exclude_application_id } = req.query;
    const capacity = await assetService.getHangarCapacity(req.params.id, exclude_application_id);
    res.status(200).json({ success: true, data: capacity });
  } catch (error) {
    next(error);
  }
};
