import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hashPasscode } from '@/lib/auth';
import { loadEnvFiles, parseEnvContent, validateProductionConfig } from '@/lib/env';

const dirs: string[] = [];
const originalEnv = { ...process.env };

afterEach(() => {
  process.env = { ...originalEnv };
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function validProductionEnv(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    BRAIN_PASSCODE_HASH: hashPasscode('a-long-production-passcode'),
    SESSION_SECRET: 'a-production-session-secret-at-least-32-chars',
  };
}

describe('Core environment loading and production validation', () => {
  it('parses dotenv syntax, loads .env.local over .env, and keeps explicit process env', () => {
    expect(parseEnvContent([
      '# comment',
      'export EB_TEST_QUOTED="line\\nnext"',
      "EB_TEST_SINGLE='value # kept'",
      'EB_TEST_PLAIN=value # trailing',
      'INVALID LINE',
    ].join('\n'))).toEqual({
      EB_TEST_QUOTED: 'line\nnext',
      EB_TEST_SINGLE: 'value # kept',
      EB_TEST_PLAIN: 'value',
    });

    const dir = mkdtempSync(join(tmpdir(), 'external-brain-env-'));
    dirs.push(dir);
    writeFileSync(join(dir, '.env'), 'EB_ENV_TEST_FILE=from-env\nEB_ENV_TEST_OVERRIDE=from-env\n');
    writeFileSync(join(dir, '.env.local'), 'EB_ENV_TEST_FILE=from-local\nEB_ENV_TEST_EXPLICIT=from-local\n');
    delete process.env.EB_ENV_TEST_FILE;
    delete process.env.EB_ENV_TEST_OVERRIDE;
    process.env.EB_ENV_TEST_EXPLICIT = 'from-process';
    loadEnvFiles(dir);
    expect(process.env.EB_ENV_TEST_FILE).toBe('from-local');
    expect(process.env.EB_ENV_TEST_OVERRIDE).toBe('from-env');
    expect(process.env.EB_ENV_TEST_EXPLICIT).toBe('from-process');
  });

  it('fails fast for missing/weak production configuration and accepts strong config', () => {
    expect(() => validateProductionConfig({ NODE_ENV: 'development' })).not.toThrow();
    expect(() => validateProductionConfig(validProductionEnv())).not.toThrow();
    expect(() => validateProductionConfig({ ...validProductionEnv(), BRAIN_PASSCODE_HASH: hashPasscode('external-brain') })).toThrow(/默认开发口令/);
    expect(() => validateProductionConfig({ ...validProductionEnv(), BRAIN_PASSCODE_HASH: 'malformed' })).toThrow(/格式无效/);
    expect(() => validateProductionConfig({ NODE_ENV: 'production', SESSION_SECRET: validProductionEnv().SESSION_SECRET! })).toThrow(/BRAIN_PASSCODE_HASH/);
    expect(() => validateProductionConfig({ ...validProductionEnv(), SESSION_SECRET: 'short' })).toThrow(/至少需要 32/);
    expect(() => validateProductionConfig({ ...validProductionEnv(), MODEL_SETTINGS_SECRET: 'short' })).toThrow(/MODEL_SETTINGS_SECRET/);
    expect(() => validateProductionConfig({
      NODE_ENV: 'production',
      BRAIN_PASSCODE: 'short',
      SESSION_SECRET: validProductionEnv().SESSION_SECRET,
    })).toThrow(/至少需要 12/);
    expect(() => validateProductionConfig({
      NODE_ENV: 'production',
      BRAIN_PASSCODE: 'external-brain',
      SESSION_SECRET: validProductionEnv().SESSION_SECRET,
    })).toThrow(/默认开发口令/);
  });
});
