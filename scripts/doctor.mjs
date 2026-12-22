import { loadLocalEnv } from '../dist/config.js';
import { diagnose } from '../dist/doctor.js';
try {
  loadLocalEnv();
  const report = await diagnose();
  console.log(JSON.stringify(report, null, 2));
  if (!report.configuration_ok) process.exitCode = 1;
} catch {
  console.error('DIAGNOSTICS_FAILED: Unable to load local configuration. No provider calls were made.');
  process.exitCode = 1;
}
