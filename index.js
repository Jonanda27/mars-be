const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
require('dotenv').config();

const app = express();
const port = process.env.PORT || 3001;

// Import routes & middlewares
const routes = require('./src/routes');
const cronRoutes = require('./src/routes/cronRoutes');
const errorHandler = require('./src/middlewares/errorHandler');
const { initCronJobs: initContractMonitor } = require('./src/workers/contractMonitor');
const { initCronJobs: initBillingCron } = require('./src/workers/billingCron');
const { initPenaltyCron } = require('./src/workers/penaltyCron');

// Initialize cron jobs
initContractMonitor();
initBillingCron();
initPenaltyCron();

const path = require('path');

const compression = require('compression');

const allowedOrigins = new Set(
  [
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    process.env.FRONTEND_URL,
    ...(process.env.CORS_ORIGINS ? process.env.CORS_ORIGINS.split(',') : [])
  ]
    .map((o) => (o || '').trim().replace(/\/$/, ''))
    .filter(Boolean)
);

// Middlewares
app.disable('x-powered-by');
app.use(compression());
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store');
  }
  next();
});
app.use(
  cors({
    origin(origin, callback) {
      // Izinkan mobile/native client tanpa Origin header atau origin yang ada di allowlist
      if (!origin || allowedOrigins.has(origin.replace(/\/$/, ''))) {
        return callback(null, true);
      }
      const err = new Error('Origin tidak diizinkan oleh kebijakan CORS');
      err.statusCode = 403;
      return callback(err);
    },
    credentials: true
  })
);
app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ limit: '20mb', extended: true }));
app.use(morgan('dev')); // Logging middleware

// Static file serving for uploads
app.use('/uploads', express.static(path.join(__dirname, 'public/uploads')));
app.use('/public', express.static(path.join(__dirname, 'public')));

// Use routes
app.use('/api', routes);
app.use('/api/cron', cronRoutes);

app.get('/', (req, res) => {
  res.json({ message: 'Welcome to MARS Backend API' });
});

// Handle 404
app.use((req, res, next) => {
  const error = new Error('Endpoint Not Found');
  error.statusCode = 404;
  next(error);
});

// Global Error Handler (must be the last middleware)
app.use(errorHandler);

app.listen(port, () => {
  console.log(`Backend server is running on port ${port}`);
});

