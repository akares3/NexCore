import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';

export interface LiveServerHandle {
  url: string;
  port: number;
  workDir: string;
  dbPath: string;
  backupDir: string;
  mode: 'demo' | 'fresh';
  stop: () => Promise<void>;
}

interface ReadyPayload {
  url: string;
  port: number;
  workDir: string;
  dbPath: string;
  backupDir: string;
  mode: 'demo' | 'fresh';
}

export async function startIsolatedNexCoreServer(
  mode: 'demo' | 'fresh',
  extraEnv?: Record<string, string>,
): Promise<LiveServerHandle> {
  const runnerScript = path.resolve(process.cwd(), 'scripts', 'e2e-server-runner.mjs');
  const child: ChildProcess = spawn(process.execPath, [runnerScript], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      ...extraEnv,
      E2E_SEED_MODE: mode,
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const stderrChunks: string[] = [];
  let stdoutBuffer = '';

  const ready = await new Promise<ReadyPayload>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(
        new Error(
          `Timed out waiting for E2E server (${mode}). Stderr:\n${stderrChunks.join('')}`,
        ),
      );
    }, 30_000);

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk.toString('utf8'));
    });

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuffer += chunk.toString('utf8');
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.startsWith('E2E_SERVER_READY ')) {
          clearTimeout(timer);
          const jsonPart = line.slice('E2E_SERVER_READY '.length);
          const parsed = JSON.parse(jsonPart) as ReadyPayload;
          resolve(parsed);
          return;
        }
      }
    });

    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(
        new Error(
          `E2E server exited prematurely with code ${String(code)}. Stderr:\n${stderrChunks.join('')}`,
        ),
      );
    });
  });

  const stop = async (): Promise<void> => {
    if (!child.killed && child.exitCode === null) {
      await new Promise<void>((resolve) => {
        const forceTimer = setTimeout(() => {
          child.kill('SIGKILL');
          resolve();
        }, 5_000);
        child.once('exit', () => {
          clearTimeout(forceTimer);
          resolve();
        });
        child.kill('SIGTERM');
      });
    }
    try {
      fs.rmSync(ready.workDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup on Windows
    }
  };

  return {
    ...ready,
    stop,
  };
}

export async function loginViaPinPad(page: Page, baseUrl: string, pin = '0000'): Promise<void> {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  const pinInput = page.locator('input[type="password"][inputmode="numeric"]');
  await expect(pinInput).toBeVisible();
  await pinInput.fill(pin);
  const submitBtn = page.locator('button[type="submit"]');
  await submitBtn.click();
  await expect(page.locator('[data-testid="instant-lock-btn"]')).toBeVisible();
}
