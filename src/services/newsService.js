const prisma = require('../config/db');

const normalizeNewsRow = (row) => ({
  id: Number(row.id),
  title: row.title,
  category: row.category,
  published_date: row.published_date,
  summary: row.summary,
  content: row.content,
  image_url: row.image_url || '/images/news/news-1.jpg',
  read_time: row.read_time || '3 min read',
  author: row.author || 'Tim Humas Dishub Mimika',
  is_published: Boolean(row.is_published),
  created_at: row.created_at,
  updated_at: row.updated_at,
});

exports.getPublishedNews = async () => {
  const rows = await prisma.$queryRaw`
    SELECT id, title, category, published_date, summary, content, image_url, read_time, author, is_published, created_at, updated_at
    FROM news
    WHERE is_published = true
    ORDER BY id DESC
  `;
  return rows.map(normalizeNewsRow);
};

exports.getAllNews = async () => {
  const rows = await prisma.$queryRaw`
    SELECT id, title, category, published_date, summary, content, image_url, read_time, author, is_published, created_at, updated_at
    FROM news
    ORDER BY id DESC
  `;
  return rows.map(normalizeNewsRow);
};

exports.getNewsById = async (id) => {
  const numericId = Number.parseInt(id, 10);
  const rows = await prisma.$queryRaw`
    SELECT id, title, category, published_date, summary, content, image_url, read_time, author, is_published, created_at, updated_at
    FROM news
    WHERE id = ${numericId}
    LIMIT 1
  `;
  if (!rows || rows.length === 0) {
    const err = new Error('Berita tidak ditemukan');
    err.statusCode = 404;
    throw err;
  }
  return normalizeNewsRow(rows[0]);
};

exports.createNews = async (payload) => {
  const title = (payload.title || '').trim();
  const category = (payload.category || '').trim();
  const publishedDate = (payload.published_date || '').trim();
  const summary = (payload.summary || '').trim();
  const content = (payload.content || '').trim();

  if (!title || !category || !publishedDate || !summary || !content) {
    const err = new Error('Judul, kategori, tanggal terbit, ringkasan, dan isi berita wajib diisi.');
    err.statusCode = 400;
    throw err;
  }

  const imageUrl = (payload.image_url || '/images/news/news-1.jpg').trim();
  const readTime = (payload.read_time || '3 min read').trim();
  const author = (payload.author || 'Tim Humas Dishub Mimika').trim();
  const isPublished = payload.is_published === undefined ? true : Boolean(payload.is_published === true || payload.is_published === 'true');

  const inserted = await prisma.$queryRaw`
    INSERT INTO news (title, category, published_date, summary, content, image_url, read_time, author, is_published)
    VALUES (${title}, ${category}, ${publishedDate}, ${summary}, ${content}, ${imageUrl}, ${readTime}, ${author}, ${isPublished})
    RETURNING id, title, category, published_date, summary, content, image_url, read_time, author, is_published, created_at, updated_at
  `;
  return normalizeNewsRow(inserted[0]);
};

exports.updateNews = async (id, payload) => {
  const existing = await exports.getNewsById(id);
  const numericId = existing.id;

  const title = payload.title !== undefined ? String(payload.title).trim() : existing.title;
  const category = payload.category !== undefined ? String(payload.category).trim() : existing.category;
  const publishedDate = payload.published_date !== undefined ? String(payload.published_date).trim() : existing.published_date;
  const summary = payload.summary !== undefined ? String(payload.summary).trim() : existing.summary;
  const content = payload.content !== undefined ? String(payload.content).trim() : existing.content;
  const imageUrl = payload.image_url !== undefined ? String(payload.image_url).trim() : existing.image_url;
  const readTime = payload.read_time !== undefined ? String(payload.read_time).trim() : existing.read_time;
  const author = payload.author !== undefined ? String(payload.author).trim() : existing.author;
  const isPublished = payload.is_published !== undefined
    ? Boolean(payload.is_published === true || payload.is_published === 'true')
    : existing.is_published;

  if (!title || !category || !publishedDate || !summary || !content) {
    const err = new Error('Judul, kategori, tanggal terbit, ringkasan, dan isi berita wajib diisi.');
    err.statusCode = 400;
    throw err;
  }

  const updated = await prisma.$queryRaw`
    UPDATE news
    SET title = ${title},
        category = ${category},
        published_date = ${publishedDate},
        summary = ${summary},
        content = ${content},
        image_url = ${imageUrl},
        read_time = ${readTime},
        author = ${author},
        is_published = ${isPublished},
        updated_at = NOW()
    WHERE id = ${numericId}
    RETURNING id, title, category, published_date, summary, content, image_url, read_time, author, is_published, created_at, updated_at
  `;
  return normalizeNewsRow(updated[0]);
};

exports.deleteNews = async (id) => {
  const existing = await exports.getNewsById(id);
  await prisma.$executeRaw`DELETE FROM news WHERE id = ${existing.id}`;
  return { deletedId: existing.id };
};
