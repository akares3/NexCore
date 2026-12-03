import crypto from 'node:crypto';
import os from 'node:os';

function resolveUsernameSafe(): string {
  try {
    return os.userInfo().username || 'unknown';
  } catch {
    return process.env['USERNAME'] || process.env['USER'] || 'unknown';
  }
}

function collectStableMacAddresses(): string[] {
  try {
    const interfaces = os.networkInterfaces();
    const macs = new Set<string>();
    for (const entries of Object.values(interfaces)) {
      if (!entries) continue;
      for (const entry of entries) {
        const mac = entry.mac?.trim().toLowerCase();
        if (!entry.internal && mac && mac !== '00:00:00:00:00:00') {
          macs.add(mac);
        }
      }
    }
    return Array.from(macs).sort();
  } catch {
    return [];
  }
}

/**
 * Computes a deterministic offline hardware fingerprint (`NC-XXXX-XXXX-XXXX-XXXX`)
 * via SHA-256 of host identity attributes (or an explicit seed / `NEXCORE_MACHINE_ID_SEED`).
 */
export function computeMachineId(overrideSeed?: string): string {
  const explicitSeed =
    typeof overrideSeed === 'string' && overrideSeed.trim().length > 0
      ? overrideSeed.trim()
      : process.env['NEXCORE_MACHINE_ID_SEED']?.trim();

  const rawIdentity = explicitSeed
    ? `seed:${explicitSeed}`
    : [
        os.hostname(),
        os.platform(),
        os.arch(),
        String(os.totalmem()),
        os.cpus()[0]?.model ?? 'cpu',
        resolveUsernameSafe(),
        ...collectStableMacAddresses(),
      ].join('|');

  const digest = crypto.createHash('sha256').update(rawIdentity, 'utf8').digest('hex').toUpperCase();
  const block = digest.slice(0, 16);
  return `NC-${block.slice(0, 4)}-${block.slice(4, 8)}-${block.slice(8, 12)}-${block.slice(12, 16)}`;
}
