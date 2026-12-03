const newsService = require('../services/newsService');

exports.getPublishedNews = async (req, res, next) => {
  try {
    const data = await newsService.getPublishedNews();
    res.status(200).json({ status: 'success', data });
  } catch (error) {
    next(error);
  }
};

exports.getAllNews = async (req, res, next) => {
  try {
    const data = await newsService.getAllNews();
    res.status(200).json({ status: 'success', data });
  } catch (error) {
    next(error);
  }
};

exports.createNews = async (req, res, next) => {
  try {
    const payload = { ...req.body };
    if (req.file?.path) {
      payload.image_url = req.file.path;
    }
    const data = await newsService.createNews(payload);
    res.status(201).json({
      status: 'success',
      message: 'Berita berhasil diterbitkan',
      data,
    });
  } catch (error) {
    next(error);
  }
};

exports.updateNews = async (req, res, next) => {
  try {
    const payload = { ...req.body };
    if (req.file?.path) {
      payload.image_url = req.file.path;
    }
    const data = await newsService.updateNews(req.params.id, payload);
    res.status(200).json({
      status: 'success',
      message: 'Berita berhasil diperbarui',
      data,
    });
  } catch (error) {
    next(error);
  }
};

exports.deleteNews = async (req, res, next) => {
  try {
    const result = await newsService.deleteNews(req.params.id);
    res.status(200).json({
      status: 'success',
      message: 'Berita berhasil dihapus',
      data: result,
    });
  } catch (error) {
    next(error);
  }
};
