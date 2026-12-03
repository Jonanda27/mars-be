const express = require('express');
const router = express.Router();
const newsController = require('../controllers/newsController');
const { authMiddleware, authorizeRoles } = require('../middlewares/authMiddleware');
const { ROLE_GROUPS } = require('../utils/roleMatrix');
const upload = require('../middlewares/upload');

// Public endpoint for Landing Page
router.get('/', newsController.getPublishedNews);

// Admin & Dishub CRUD endpoints
const NEWS_MANAGERS = ['admin', 'admin_mini_airport', ...ROLE_GROUPS.DISHUB_ALL_ACCESS];
router.get('/admin', authMiddleware, authorizeRoles(...NEWS_MANAGERS), newsController.getAllNews);
router.post('/', authMiddleware, authorizeRoles(...NEWS_MANAGERS), upload.single('news_image'), newsController.createNews);
router.put('/:id', authMiddleware, authorizeRoles(...NEWS_MANAGERS), upload.single('news_image'), newsController.updateNews);
router.delete('/:id', authMiddleware, authorizeRoles(...NEWS_MANAGERS), newsController.deleteNews);

module.exports = router;
