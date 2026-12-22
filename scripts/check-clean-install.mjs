import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = await mkdtemp(join(tmpdir(), 'agora-clean-install-'));
const childEnv = { ...process.env };
for (const key of Object.keys(childEnv)) {
  if (/^(GOOGLE_|SLACK_|AGORA_)/.test(key)) delete childEnv[key];
}
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
function run(args) {
  const result = spawnSync(npm, args, { cwd: directory, env: childEnv, stdio: 'inherit', timeout: 120000 });
  if (result.error || result.status !== 0) throw new Error(`Clean check failed at: npm ${args.join(' ')}`);
}
try {
  // Explicit allowlist: never copy live .env, credentials, runtime data, or node_modules.
  for (const name of ['package.json', 'package-lock.json', 'tsconfig.json', 'src', 'scripts', 'fixtures', 'tests']) {
    await cp(join(root, name), join(directory, name), { recursive: true });
  }
  console.log('Checking a fresh copy without local dependencies or integration credentials.');
  run(['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--fetch-retries=0', '--fetch-timeout=15000',
    ...(process.argv.includes('--offline') ? ['--offline'] : [])]);
  run(['run', 'check']);
  console.log('Clean install, tests, MCP smoke test, and simulated recovery demo passed.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally { await rm(directory, { recursive: true, force: true }); }
