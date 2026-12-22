import { hostname, platform } from 'node:os';
import { readlinkSync } from 'node:fs';
import { PreviewError } from './preview.ts';

export function executionScope(): string {
  let namespace = 'host';
  if (platform() === 'linux') {
    try { namespace = readlinkSync('/proc/self/ns/pid'); }
    catch { throw new PreviewError('EXECUTION_SCOPE_UNAVAILABLE', 'Unable to identify the process namespace. Writes are blocked until the runtime environment can be identified.'); }
  }
  return `${hostname()}:${platform()}:${namespace}`;
}
