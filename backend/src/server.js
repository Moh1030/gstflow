import { getEnvConfig } from './config/env.js';
import { createLogger } from './middleware/observability.js';
import { createApp } from './app.js';

let env;
try {
  env = getEnvConfig();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

const logger = createLogger({ level: env.logLevel });
const app = createApp({ env, logger });

app.listen(env.port, () => {
  logger.info(
    { port: env.port, nodeEnv: env.nodeEnv, corsOrigin: env.corsOrigin },
    'GSTFlow API listening'
  );
});
