import { readFileSync } from 'node:fs';
import { join } from 'node:path';

function readVersion(): string {
  const candidates: string[] = [];
  try {
    candidates.push(join(__dirname, '..', '..', 'package.json'));
  } catch {
    // Vitest's ESM module runner may not expose __dirname.
  }
  candidates.push(join(process.cwd(), 'packages', 'core', 'package.json'), join(process.cwd(), 'package.json'));
  for (const file of candidates) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as { name?: string; version?: string };
      if (parsed.name === '@external-brain/core' && parsed.version) return parsed.version;
    } catch {
      // try next candidate
    }
  }
  return '0.0.0';
}

/** Derived from packages/core/package.json; never hand-copied in source. */
export const APP_VERSION = readVersion();
