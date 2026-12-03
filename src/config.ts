export interface Config {
  host: string;
  port: number;
  databasePath: string;
  logLevel: string;
  apiKey: string;
  neighborToken: string;
  selfBaseUrl?: string;
  pipelineUrl: string;
  pipelineTimeoutMs: number;
  pipelineDelayMs: number;
  analyticsUrl: string;
  analyticsTimeoutMs: number;
  analyticsDelayMs: number;
  reviewAgentMode: 'auto' | 'manual';
  reviewAgentDelayMs: number;
  reviewAgentPollMs: number;
  reviewAgentMaxRetries: number;
  previewHeartbeatMs: number;
}

function env(name: string, fallback = ''): string {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

function intEnv(name: string, fallback: number, min = 0): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < min) {
    throw new Error(`La variable ${name} debe ser un entero >= ${min} (recibido: ${raw})`);
  }
  return value;
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const port = overrides.port ?? intEnv('PORT', 3000, 1);
  const base = `http://127.0.0.1:${port}`;
  const config: Config = {
    host: overrides.host ?? env('HOST', '127.0.0.1'),
    port,
    databasePath: overrides.databasePath ?? env('DATABASE_PATH', './data/cms.db'),
    logLevel: overrides.logLevel ?? env('LOG_LEVEL', 'info'),
    apiKey: overrides.apiKey ?? env('CMS_API_KEY'),
    neighborToken: overrides.neighborToken ?? env('NEIGHBOR_TOKEN', 'dev-neighbor-token'),
    selfBaseUrl: overrides.selfBaseUrl ?? (env('SELF_BASE_URL') || undefined),
    pipelineUrl: overrides.pipelineUrl ?? env('PIPELINE_URL', `${base}/_neighbors/pipeline`),
    pipelineTimeoutMs: overrides.pipelineTimeoutMs ?? intEnv('PIPELINE_TIMEOUT_MS', 10_000, 1),
    pipelineDelayMs: overrides.pipelineDelayMs ?? intEnv('PIPELINE_DELAY_MS', 0, 0),
    analyticsUrl: overrides.analyticsUrl ?? env('ANALYTICS_URL', `${base}/_neighbors/analytics`),
    analyticsTimeoutMs: overrides.analyticsTimeoutMs ?? intEnv('ANALYTICS_TIMEOUT_MS', 15_000, 1),
    analyticsDelayMs: overrides.analyticsDelayMs ?? intEnv('ANALYTICS_DELAY_MS', 0, 0),
    reviewAgentMode:
      overrides.reviewAgentMode ??
      (env('REVIEW_AGENT_MODE', 'auto') === 'manual' ? 'manual' : 'auto'),
    reviewAgentDelayMs: overrides.reviewAgentDelayMs ?? intEnv('REVIEW_AGENT_DELAY_MS', 800, 0),
    reviewAgentPollMs: overrides.reviewAgentPollMs ?? intEnv('REVIEW_AGENT_POLL_MS', 500, 50),
    reviewAgentMaxRetries: overrides.reviewAgentMaxRetries ?? intEnv('REVIEW_AGENT_MAX_RETRIES', 3, 1),
    previewHeartbeatMs: overrides.previewHeartbeatMs ?? intEnv('PREVIEW_HEARTBEAT_MS', 30_000, 100),
  };
  return config;
}
