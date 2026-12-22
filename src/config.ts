import { fileURLToPath } from 'node:url';
import { isAbsolute, join } from 'node:path';
import { PreviewError } from './errors.ts';

export function stateDatabasePath(env: NodeJS.ProcessEnv = process.env): string {
  const directory = env.AGORA_DATA_DIR || fileURLToPath(new URL('../data/', import.meta.url));
  if (!isAbsolute(directory)) throw new PreviewError('PREVIEW_STORAGE_FAILED', 'AGORA_DATA_DIR must be an absolute directory path.');
  return join(directory, 'agora.sqlite');
}

// Containers and CI can supply environment variables without a local .env file.
export function loadLocalEnv(): void {
  try { process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url))); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

// Operational kill switch, not an authorization mechanism. The absent value
// preserves the existing local demo; new pilot configurations explicitly disable it.
export function assertExternalWritesEnabled(env: NodeJS.ProcessEnv): void {
  if (env.AGORA_EXTERNAL_WRITES !== undefined && env.AGORA_EXTERNAL_WRITES !== 'enabled') {
    throw new PreviewError('EXTERNAL_WRITES_DISABLED', 'External writes are disabled. The operator must explicitly configure AGORA_EXTERNAL_WRITES=enabled after reviewing pilot readiness.');
  }
}
