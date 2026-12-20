import { getEnvConfig } from '../backend/src/config/env.js';
import { createLogger } from '../backend/src/middleware/observability.js';
import { createApp } from '../backend/src/app.js';

let cachedApp = null;

function getVercelApp() {
  if (cachedApp) return cachedApp;
  const env = getEnvConfig();
  const logger = createLogger({ level: env.logLevel });
  cachedApp = createApp({ env, logger });
  return cachedApp;
}

export default function handler(req, res) {
  const app = getVercelApp();
  return app(req, res);
}
