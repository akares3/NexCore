import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { applySchemaAndSeeds, openDatabase } from '@nexcore/database';
import '@nexcore/accounting';
import '@nexcore/inventory';
import '@nexcore/pos';
import {
  ACP_TIMEOUT_PARTIAL_NOTE_AR,
  AcpCliProviderAdapter,
  DEFAULT_ACP_IDLE_TIMEOUT_MS,
  LocalAgentScanner,
  NexPilotChatOrchestrator,
  type AcpSpawnProcess,
} from '@nexcore/nexpilot';
import { seedCairoDemoDatabase } from '../src/demo-seed.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_SHELL_ROOT = path.resolve(__dirname, '..');

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});

async function loadClientModule<T extends object>(relPath: string): Promise<T> {
  const mod: unknown = await import(relPath);
  if (typeof mod === 'object' && mod !== null) {
    return mod as T;
  }
  throw new Error(`Failed to load client module: ${relPath}`);
}

describe('UI & NexPilot Surgical Hotfix — ACP Timeout Preservation, Auto-Lock Double-Lock Guard & PilotPage Chat UX', () => {
  it('[HOTFIX-ACP-TIMEOUT] preserves real output on timeout/post-output linger, resets rolling idle timeout on deltas, defaults to 180_000ms, and still fails silent timeouts', async () => {
    expect(DEFAULT_ACP_IDLE_TIMEOUT_MS).toBe(180_000);

    const fakeBin = process.platform === 'win32' ? 'C:\\fake\\opencode.exe' : '/usr/local/bin/opencode';
    const fakeEnv = { PATH: path.dirname(fakeBin), OPENCODE_API_KEY: 'sk-test-opencode' };
    const scanner = new LocalAgentScanner({
      env: fakeEnv,
      pathExists: (target) => path.resolve(target).toLowerCase() === path.resolve(fakeBin).toLowerCase(),
    });
    const pathExists = (target: string): boolean =>
      path.resolve(target).toLowerCase() === path.resolve(fakeBin).toLowerCase();

    // 1. Timeout AFTER opencode printed real output MUST preserve outputText and persist it in session
    let killCount1 = 0;
    const lingeringAdapter = new AcpCliProviderAdapter({
      agentId: 'opencode',
      scanner,
      env: fakeEnv,
      pathExists,
      defaultTimeoutMs: 150,
      postOutputIdleMs: 120,
      spawnFn: () => {
        const emitter = new EventEmitter();
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        const stdin = new PassThrough();
        const proc: AcpSpawnProcess = {
          stdout,
          stderr,
          stdin,
          killed: false,
          kill: () => {
            killCount1 += 1;
            proc.killed = true;
            setImmediate(() => emitter.emit('close', null, 'SIGTERM'));
            return true;
          },
          on(event, listener) {
            emitter.on(event, listener);
            return proc;
          },
        };
        setTimeout(() => {
          stdout.write(Buffer.from('**ملخص مبيعات المعادي**\nإجمالي اليوم: 12,500 ج.م'));
          // Intentionally leave stdout & process open (simulating lingering Windows child)
        }, 20);
        return proc;
      },
    });

    const tmpDir = createTempDir('nexcore-hotfix-acp-');
    const db = openDatabase({ dbPath: path.join(tmpDir, 'db.sqlite') });
    try {
      applySchemaAndSeeds(db);
      seedCairoDemoDatabase(db);

      const recordedTurns: Array<{ assistantMessage: string; error?: string }> = [];
      const orchestrator = new NexPilotChatOrchestrator({
        adapters: { opencode: lingeringAdapter },
        defaultTimeoutMs: 150,
        recorder: (rec) => {
          recordedTurns.push({ assistantMessage: rec.assistantMessage, error: rec.error });
        },
      });

      const turn = await orchestrator.runChatTurn({
        db,
        branchId: 'branch_br1',
        sessionId: 'sess_preserve_1',
        engineId: 'opencode',
        prompt: 'اعرض ملخص المبيعات',
        actorUserId: 'user_owner_default',
      });

      expect(turn.ok).toBe(true);
      expect(turn.assistant_text).toBe('**ملخص مبيعات المعادي**\nإجمالي اليوم: 12,500 ج.م');
      expect(turn.error).toBeUndefined();
      expect(killCount1).toBeGreaterThanOrEqual(1);
      expect(recordedTurns).toHaveLength(1);
      expect(recordedTurns[0]?.assistantMessage).toBe(
        '**ملخص مبيعات المعادي**\nإجمالي اليوم: 12,500 ج.م',
      );
    } finally {
      db.close();
    }

    // 2. Rolling idle timeout resets with each delta (total elapsed > timeoutMs succeeds cleanly)
    const streamingAdapter = new AcpCliProviderAdapter({
      agentId: 'opencode',
      scanner,
      pathExists,
      defaultTimeoutMs: 180,
      postOutputIdleMs: 180,
      spawnFn: () => {
        const emitter = new EventEmitter();
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        const stdin = new PassThrough();
        const proc: AcpSpawnProcess = {
          stdout,
          stderr,
          stdin,
          killed: false,
          kill: () => {
            proc.killed = true;
            setImmediate(() => emitter.emit('close', null, 'SIGTERM'));
            return true;
          },
          on(event, listener) {
            emitter.on(event, listener);
            return proc;
          },
        };
        setTimeout(() => stdout.write(Buffer.from('الجزء الأول ')), 90);
        setTimeout(() => stdout.write(Buffer.from('الجزء الثاني ')), 180);
        setTimeout(() => {
          stdout.write(Buffer.from('الجزء الثالث'));
          stdout.end();
          stderr.end();
          emitter.emit('close', 0, null);
        }, 270);
        return proc;
      },
    });

    const rollingRes = await streamingAdapter.streamTurn({
      prompt: 'اشرح بالتفصيل',
      model: 'opencode/default',
      timeoutMs: 180,
    });
    expect(rollingRes.ok).toBe(true);
    expect(rollingRes.outputText).toBe('الجزء الأول الجزء الثاني الجزء الثالث');

    // 3. Silent timeout with ZERO output MUST still fail cleanly with TIMEOUT error
    const silentTimeoutAdapter = new AcpCliProviderAdapter({
      agentId: 'opencode',
      scanner,
      pathExists,
      defaultTimeoutMs: 120,
      postOutputIdleMs: 120,
      spawnFn: () => {
        const emitter = new EventEmitter();
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        const stdin = new PassThrough();
        const proc: AcpSpawnProcess = {
          stdout,
          stderr,
          stdin,
          killed: false,
          kill: () => {
            proc.killed = true;
            setImmediate(() => emitter.emit('close', null, 'SIGTERM'));
            return true;
          },
          on(event, listener) {
            emitter.on(event, listener);
            return proc;
          },
        };
        return proc;
      },
    });

    const silentRes = await silentTimeoutAdapter.streamTurn({
      prompt: 'سؤال بدون رد',
      timeoutMs: 120,
    });
    expect(silentRes.ok).toBe(false);
    expect(silentRes.outputText).toBe('');
    expect(silentRes.error).toMatch(/^TIMEOUT:/);

    // 4. Full inactivity timeout AFTER partial output (postOutputIdleMs disabled) preserves text + appends light note
    const fullTimeoutPartialAdapter = new AcpCliProviderAdapter({
      agentId: 'opencode',
      scanner,
      env: fakeEnv,
      pathExists,
      defaultTimeoutMs: 120,
      postOutputIdleMs: 0,
      spawnFn: () => {
        const emitter = new EventEmitter();
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        const stdin = new PassThrough();
        const proc: AcpSpawnProcess = {
          stdout,
          stderr,
          stdin,
          killed: false,
          kill: () => {
            proc.killed = true;
            setImmediate(() => emitter.emit('close', null, 'SIGTERM'));
            return true;
          },
          on(event, listener) {
            emitter.on(event, listener);
            return proc;
          },
        };
        setTimeout(() => {
          stdout.write(Buffer.from('الجزء الأول من التحليل'));
        }, 20);
        return proc;
      },
    });

    const partialTimeoutRes = await fullTimeoutPartialAdapter.streamTurn({
      prompt: 'تحليل طويل',
      timeoutMs: 120,
    });
    expect(partialTimeoutRes.ok).toBe(true);
    expect(partialTimeoutRes.outputText).toContain('الجزء الأول من التحليل');
    expect(partialTimeoutRes.outputText).toContain(ACP_TIMEOUT_PARTIAL_NOTE_AR);
  });

  it('[HOTFIX-AUTOLOCK-NO-DOUBLE] prevents background 401 from kicking locked screen to LoginScreen and always clears screenLocked on logout/login/unauthorized', async () => {
    const uxHelpers = await loadClientModule<{
      reduceAuthLockEvent: (
        state: { authenticated: boolean; screenLocked: boolean },
        event:
          | 'lock_screen'
          | 'unauthorized_401'
          | 'unlock_success'
          | 'logout'
          | 'login_success'
          | 'reset_complete',
      ) => {
        next: { authenticated: boolean; screenLocked: boolean };
        ignoreUnauthorized: boolean;
      };
    }>('../client/src/lib/uxHelpers.ts');

    // 1. User is logged in, Auto-Lock engages
    const locked = uxHelpers.reduceAuthLockEvent(
      { authenticated: true, screenLocked: false },
      'lock_screen',
    );
    expect(locked.next).toEqual({ authenticated: true, screenLocked: true });

    // 2. Background API request returns 401 while Auto-Lock is active -> MUST stay on AutoLockModal (not kick to LoginScreen!)
    const duringLock401 = uxHelpers.reduceAuthLockEvent(locked.next, 'unauthorized_401');
    expect(duringLock401.ignoreUnauthorized).toBe(true);
    expect(duringLock401.next).toEqual({ authenticated: true, screenLocked: true });

    // 3. Unlocking restores active session with screenLocked = false
    const unlocked = uxHelpers.reduceAuthLockEvent(duringLock401.next, 'unlock_success');
    expect(unlocked.next).toEqual({ authenticated: true, screenLocked: false });

    // 4. Logout from locked state clears BOTH authenticated and screenLocked
    const loggedOutFromLocked = uxHelpers.reduceAuthLockEvent(locked.next, 'logout');
    expect(loggedOutFromLocked.next).toEqual({ authenticated: false, screenLocked: false });

    // 5. Fresh sign-in from LoginScreen ALWAYS starts with screenLocked = false (no double-lock)
    const freshLogin = uxHelpers.reduceAuthLockEvent(
      { authenticated: false, screenLocked: true },
      'login_success',
    );
    expect(freshLogin.next).toEqual({ authenticated: true, screenLocked: false });

    // 6. Real 401 when NOT locked clears user AND guarantees screenLocked = false
    const normal401 = uxHelpers.reduceAuthLockEvent(
      { authenticated: true, screenLocked: false },
      'unauthorized_401',
    );
    expect(normal401.ignoreUnauthorized).toBe(false);
    expect(normal401.next).toEqual({ authenticated: false, screenLocked: false });

    // 7. Verify App.tsx wires screenLockedRef + reduceAuthLockEvent + resets on logout & LoginScreen
    const appSource = fs.readFileSync(
      path.join(WEB_SHELL_ROOT, 'client', 'src', 'App.tsx'),
      'utf8',
    );
    expect(appSource).toContain('screenLockedRef');
    expect(appSource).toContain("reduceAuthLockEvent");
    expect(appSource).toContain('if (transition.ignoreUnauthorized)');
    expect(appSource).toContain('updateScreenLocked(false)');
  });

  it('[HOTFIX-PILOT-MARKDOWN-CHAT] renders bold, inline/fenced code, and Markdown tables safely with zero dangerouslySetInnerHTML and fixed chat box height', async () => {
    const { PilotMarkdown } = await loadClientModule<{
      PilotMarkdown: ComponentType<{ content: string }>;
    }>('../client/src/components/PilotMarkdown.tsx');

    const mdSample = [
      '## تقرير المبيعات',
      'إجمالي اليوم **15,200 ج.م** في `branch_br1`.',
      '',
      '| الصنف | الكمية | القيمة |',
      '| --- | --- | --- |',
      '| تيشيرت أسود | 12 | 5,400 ج.م |',
      '| كافيه لاتيه | 25 | 2,375 ج.م |',
      '',
      '```sql',
      'SELECT COUNT(*) FROM orders;',
      '```',
      '',
      '- تحقق من رصيد المخزون',
      '- راجع تقرير الضريبة',
    ].join('\n');

    const html = renderToStaticMarkup(createElement(PilotMarkdown, { content: mdSample }));
    expect(html).toContain('<strong');
    expect(html).toContain('15,200 ج.م');
    expect(html).toContain('<code');
    expect(html).toContain('branch_br1');
    expect(html).toContain('<table');
    expect(html).toContain('<th');
    expect(html).toContain('<td');
    expect(html).toContain('تيشيرت أسود');
    expect(html).toContain('<pre');
    expect(html).toContain('SELECT COUNT(*) FROM orders;');
    expect(html).toContain('<ul');
    expect(html).toContain('<li');

    const pilotSource = fs.readFileSync(
      path.join(WEB_SHELL_ROOT, 'client', 'src', 'pages', 'PilotPage.tsx'),
      'utf8',
    );
    expect(pilotSource).toContain('h-[calc(100vh-220px)]');
    expect(pilotSource).toContain('PilotMarkdown');
    expect(pilotSource).toContain('animate-pulse');
    expect(pilotSource).toContain('streamingElapsedSec');
    expect(pilotSource).toContain('إعادة المحاولة');
    expect(pilotSource).toContain('${streamingElapsedSec} ث');

    const formatMod = await loadClientModule<{
      translateError: (raw: string, lang?: 'ar' | 'en') => string;
    }>('../client/src/lib/format.ts');
    expect(formatMod.translateError('BRANCH_NOT_FOUND: x', 'ar')).toBe('الفرع غير موجود.');
    expect(formatMod.translateError('BRANCH_NOT_FOUND: x', 'en')).toBe('Branch not found');
    expect(formatMod.translateError('DB_RESET_LOCKED: lock', 'en')).toContain('reopened safely');
    expect(formatMod.translateError('DB_RESTORE_LOCKED: lock', 'ar')).toContain('القاعدة السابقة بأمان');
    expect(formatMod.translateError('TIMEOUT: opencode exceeded 180000ms', 'ar')).toContain('انتهت مهلة انتظار');
    expect(formatMod.translateError('TIMEOUT: opencode exceeded 180000ms', 'en')).toContain('timed out');
  });
});
