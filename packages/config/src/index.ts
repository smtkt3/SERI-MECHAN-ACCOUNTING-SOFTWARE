import dotenv from 'dotenv';
import { parseEnv, type AppEnvConfig } from './env.schema';
export { parseSabreConnection, sabreEndpoints, type SabreConnection } from './sabre';
export { parseSabreEnsBinding } from './sabre-ens';

export {
  APP_ENVIRONMENTS,
  LOG_LEVELS,
  parseEnv,
  rawEnvSchema,
  redactConnectionUrl,
  WORKER_MODES,
  type AppEnvConfig,
  type AppEnvironment,
  type LogLevel,
  type TrustProxySetting,
  type WorkerMode,
} from './env.schema';

export function loadEnvConfig(envFilePath?: string): AppEnvConfig {
  if (envFilePath) {
    dotenv.config({ path: envFilePath, quiet: true });
  } else if (process.env.NODE_ENV !== 'test') {
    dotenv.config({ quiet: true });
  }
  return parseEnv(process.env);
}

export { scaleBudget, recommendation as scaleRecommendation } from './scale-budget';
