import basicAuth from 'express-basic-auth';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { ConfigurationError } from './configurationError.js';

export function hostingConfig(env = process.env) {
  if (env.RENDER !== 'true') return { hosted: false };
  const publicDemo = env.APP_PUBLIC_DEMO === 'true';
  const username = env.APP_AUTH_USER;
  const password = env.APP_AUTH_PASSWORD;
  if (!publicDemo && (!username || username.includes(':') || !password || password.length < 24)) {
    throw new ConfigurationError('For public access set APP_PUBLIC_DEMO=true exactly. Otherwise Render requires APP_AUTH_USER (without a colon) and APP_AUTH_PASSWORD (at least 24 characters).');
  }
  const origin = env.APP_ORIGIN || env.RENDER_EXTERNAL_URL;
  let url;
  try { url = new URL(origin); } catch { throw new ConfigurationError('Render requires a valid APP_ORIGIN or RENDER_EXTERNAL_URL.'); }
  if (url.protocol !== 'https:' || url.origin !== origin || url.username || url.password) {
    throw new ConfigurationError('APP_ORIGIN or RENDER_EXTERNAL_URL must be an HTTPS origin without a path or trailing slash.');
  }
  return { hosted: true, publicDemo, origin, hostname: url.hostname, username, password };
}

export function protectHostedApp(app, config, health) {
  app.set('trust proxy', 1);
  app.use(helmet());
  app.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  // Render probes must not require credentials or a public Host header.
  app.get('/api/health', health || ((_req, res) => res.json({
    ok: true, database: 'SQLite', mode: 'temporary Render demo', temporary: true, publicDemo: config.publicDemo,
  })));
  app.use((req, res, next) => {
    // Render terminates TLS and supplies X-Forwarded-Proto.
    if (!req.secure) return res.status(403).json({ error: 'HTTPS is required.' });
    if (req.hostname !== config.hostname) return res.status(403).json({ error: 'Host is not allowed.' });
    const origin = req.get('origin');
    if (origin && origin !== config.origin) return res.status(403).json({ error: 'Cross-origin access is not allowed.' });
    next();
  });
  if (config.publicDemo) {
    // Public writes are deliberately shared, but limit per-IP abuse of disk/CPU.
    app.use('/api', rateLimit({
      windowMs: 15 * 60 * 1000, limit: 60,
      skip: (req) => ['GET', 'HEAD', 'OPTIONS'].includes(req.method),
      standardHeaders: 'draft-8', legacyHeaders: false,
    }));
    return;
  }
  app.use(rateLimit({
    windowMs: 15 * 60 * 1000, limit: 30, skipSuccessfulRequests: true,
    standardHeaders: 'draft-8', legacyHeaders: false,
  }));
  app.use(basicAuth({
    users: { [config.username]: config.password }, challenge: true,
    realm: 'Validation Tool Demo', unauthorizedResponse: { error: 'Authentication required.' },
  }));
}