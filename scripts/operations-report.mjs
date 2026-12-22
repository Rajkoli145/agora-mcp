import { loadLocalEnv } from '../dist/config.js';
import { operationsReport } from '../dist/operations-report.js';
import { PreviewError } from '../dist/errors.js';
try {
  loadLocalEnv();
  const report = operationsReport();
  console.log(JSON.stringify(report, null, 2));
  // Exit 2 means operator attention, distinct from unreadable/invalid state (1).
  if (report.attention_required) process.exitCode = 2;
} catch (error) {
  console.error(error instanceof PreviewError ? `${error.code}: ${error.message}` : 'OPERATIONS_REPORT_UNAVAILABLE: Unable to read local configuration.');
  process.exitCode = 1;
}
