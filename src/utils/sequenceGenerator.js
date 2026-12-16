const defaultPrisma = require('../config/db');

const SEQUENCE_CONFIG = {
  invoices: {
    seqName: 'mars_invoices_doc_seq',
    tableName: 'invoices'
  },
  contracts: {
    seqName: 'mars_contracts_doc_seq',
    tableName: 'contracts'
  },
  rental_applications: {
    seqName: 'mars_rental_applications_doc_seq',
    tableName: 'rental_applications'
  },
  tenants: {
    seqName: 'mars_tenants_doc_seq',
    tableName: 'tenants'
  },
  flight_schedules: {
    seqName: 'mars_flight_schedules_doc_seq',
    tableName: 'flight_schedules'
  }
};

const initPromises = new Map();

const ensureSequenceInitialized = async (db, entityKey) => {
  const cfg = SEQUENCE_CONFIG[entityKey];
  if (!cfg) {
    throw new Error(`Unsupported sequence entity: ${entityKey}`);
  }

  if (!initPromises.has(entityKey)) {
    const promise = (async () => {
      await db.$executeRawUnsafe(`CREATE SEQUENCE IF NOT EXISTS ${cfg.seqName}`);
      await db.$executeRawUnsafe(
        `SELECT setval('${cfg.seqName}', GREATEST(COALESCE((SELECT MAX(id) FROM ${cfg.tableName}), 0), (SELECT last_value FROM ${cfg.seqName})), true)`
      );
    })().catch((err) => {
      initPromises.delete(entityKey);
      throw err;
    });
    initPromises.set(entityKey, promise);
  }

  await initPromises.get(entityKey);
};

/**
 * Mengambil nomor urut atomik berbasis PostgreSQL sequence (anti race-condition & anti-tabrakan pasca hapus data).
 * Jika dijalankan pada mock/stub tanpa $queryRawUnsafe, otomatis fallback ke count() + 1.
 */
const getNextSequenceValue = async (entityKey, txClient = null) => {
  const cfg = SEQUENCE_CONFIG[entityKey];
  if (!cfg) {
    throw new Error(`Unsupported sequence entity: ${entityKey}`);
  }

  const db = txClient || defaultPrisma;

  if (typeof db.$queryRawUnsafe === 'function' && typeof db.$executeRawUnsafe === 'function') {
    await ensureSequenceInitialized(defaultPrisma, entityKey);
    const rows = await db.$queryRawUnsafe(`SELECT nextval('${cfg.seqName}')::bigint AS seq`);
    const rawSeq = Array.isArray(rows) ? rows[0]?.seq : rows?.seq;
    const parsed = Number(rawSeq);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }

  const count = await db[entityKey].count();
  return count + 1;
};

const padSeq = (seq, width = 3) => String(seq).padStart(width, '0');

module.exports = {
  getNextSequenceValue,
  padSeq
};
