const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const env = require('./config/env');
const routes = require('./routes');
const { notFound, errorHandler } = require('./middleware/errorHandler');

const app = express();
app.set('trust proxy', 1); // correct client IPs behind Render/Railway/Nginx

app.use(helmet());
app.use(cors({
  // Mobile apps send no Origin header, so they are allowed; browsers must be in CORS_ORIGINS.
  origin: (origin, cb) => cb(null, !origin || env.corsOrigins.includes(origin)),
  credentials: true,
}));
app.use(compression()); // route lines and stop lists shrink ~8x: faster on weak mobile data
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use(morgan(env.isProd ? 'combined' : 'dev'));
// Rate limits. Many phones share one IP on Indian mobile networks (carrier NAT), so signed-in
// requests are counted per user; anonymous ones per IP.
const jwt = require('jsonwebtoken');
const userKey = (req) => {
  const token = (req.headers.authorization || '').split(' ')[1];
  const sub = token && jwt.decode(token)?.sub;
  return sub ? `u:${sub}` : `ip:${rateLimit.ipKeyGenerator ? rateLimit.ipKeyGenerator(req.ip) : req.ip}`;
};
app.use('/api', rateLimit({ windowMs: 60 * 1000, limit: env.RATE_LIMIT_IP_PER_MIN, standardHeaders: true, legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Please wait a minute and try again.' } } })); // per IP: abuse ceiling
app.use('/api', rateLimit({ windowMs: 60 * 1000, limit: 240, standardHeaders: true, legacyHeaders: false, keyGenerator: userKey,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Please wait a moment.' } } }));

app.get('/', (_req, res) => res.json({ name: 'BusMate API (government buses)', docs: '/api/health' }));
app.use('/api', routes);

app.use(notFound);
app.use(errorHandler);

module.exports = app;
