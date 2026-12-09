import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  clearBlockResumeState,
  formatOsc7577Clear,
  formatOsc7577Report,
  loadBlockResumeState,
  markParentPanelClosed,
  pruneOldResumeStates,
  removeRexResumeConfig,
  REX_RESUME_BEGIN_MARKER,
  REX_RESUME_END_MARKER,
  RexResumeReporter,
  saveBlockResumeState,
  setupRexResumeConfig,
} from '../src/rex-resume.js';

const mainBlock = 'block:00000000-0000-0000-0000-000000000011';
const panelBlock = 'block:00000000-0000-0000-0000-000000000022';

test('OSC 7577 formatting matches official specification test vectors', () => {
  const token = 'dummy-token-replace-me';
  const nvimReport = formatOsc7577Report({
    token,
    pid: 74877,
    timeSec: 1795543200,
    argv: ['nvim', '-S', '/home/user/.local/state/nvim/sessions/8f2c1d.vim'],
  });
  assert.equal(
    nvimReport,
    '\x1b]7577;pid=74877:time=1795543200:argv=bnZpbQ==,LVM=,L2hvbWUvdXNlci8ubG9jYWwvc3RhdGUvbnZpbS9zZXNzaW9ucy84ZjJjMWQudmlt:mac=9dbb99bfb856749a87563839d7ce9062818d78cf25909db93f309e0cd3b1909b\x1b\\',
  );

  const lazygitReport = formatOsc7577Report({
    token,
    pid: 74877,
    timeSec: 1795543200,
    argv: ['lazygit'],
    cwd: '/home/user/src/project',
  });
  assert.equal(
    lazygitReport,
    '\x1b]7577;pid=74877:time=1795543200:argv=bGF6eWdpdA==:cwd=L2hvbWUvdXNlci9zcmMvcHJvamVjdA==:mac=35cb909805c380336efd3689a125acc774a9dec8422a1d21492ebec06ca758e1\x1b\\',
  );

  const clearReport = formatOsc7577Clear({
    token,
    pid: 74877,
    timeSec: 1795543200,
  });
  assert.equal(
    clearReport,
    '\x1b]7577;pid=74877:time=1795543200:clear=1:mac=c30603369f98fef581a4098be889175b0c74f0641e49f8b25f4326cb38f97c93\x1b\\',
  );
});

test('OSC 7577 rejects relative programs, relative cwd, control characters, and oversized payloads', () => {
  const token = 'dummy-token-replace-me';
  assert.equal(formatOsc7577Report({token, pid: 100, timeSec: 1795543200, argv: ['./dot']}), null);
  assert.equal(formatOsc7577Report({token, pid: 100, timeSec: 1795543200, argv: ['-bad']}), null);
  assert.equal(formatOsc7577Report({token, pid: 100, timeSec: 1795543200, argv: ['openai-dot'], cwd: 'relative/dir'}), null);
  assert.equal(formatOsc7577Report({token, pid: 100, timeSec: 1795543200, argv: ['openai-dot', 'bad\narg']}), null);
  assert.equal(formatOsc7577Report({token, pid: 100, timeSec: 1795543200, argv: ['openai-dot', 'x'.repeat(2000)]}), null);
});

test('RexResumeReporter captures and deletes OSC7577_TOKEN from env and emits only on TTY', () => {
  const env: NodeJS.ProcessEnv = {OSC7577_TOKEN: 'dummy-token-replace-me', KEEP: '1'};
  const writes: string[] = [];
  const reporter = new RexResumeReporter({
    env,
    tty: true,
    pid: 74877,
    now: () => 1795543200_000,
    write: value => writes.push(value),
  });
  assert.equal('OSC7577_TOKEN' in env, false);
  assert.equal(env.KEEP, '1');
  assert.equal(reporter.enabled, true);
  assert.equal(reporter.report(['openai-dot'], '/tmp/work'), true);
  assert.equal(reporter.clear(), true);
  assert.equal(writes.length, 2);
  assert.ok(writes[0]!.startsWith('\x1b]7577;pid=74877:time=1795543200:argv='));
  assert.ok(!writes[0]!.includes('dummy-token-replace-me'));
  assert.ok(writes[1]!.includes(':clear=1:mac='));

  const pipeWrites: string[] = [];
  const pipeReporter = new RexResumeReporter({
    env: {OSC7577_TOKEN: 'dummy-token-replace-me'},
    tty: false,
    write: value => pipeWrites.push(value),
  });
  assert.equal(pipeReporter.enabled, false);
  assert.equal(pipeReporter.report(['openai-dot']), false);
  assert.equal(pipeWrites.length, 0);
});

test('block resume state persists main/panel pairing, handles panel close, and prunes stale files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dot-rex-resume-test-'));
  try {
    saveBlockResumeState(
      {
        kind: 'main',
        blockId: mainBlock,
        panelOpen: true,
        panelBlockId: panelBlock,
        threadId: 'thr_123',
        isMainThread: false,
        updatedAt: 1000,
      },
      dir,
    );
    saveBlockResumeState(
      {
        kind: 'panel',
        blockId: panelBlock,
        parentBlockId: mainBlock,
        tab: 'routines',
        updatedAt: 1000,
      },
      dir,
    );

    const loadedMain = loadBlockResumeState(mainBlock, dir);
    assert.equal(loadedMain?.kind, 'main');
    assert.equal(loadedMain?.panelOpen, true);
    assert.equal(loadedMain?.panelBlockId, panelBlock);
    assert.equal(loadedMain?.threadId, 'thr_123');

    const loadedPanel = loadBlockResumeState(panelBlock, dir);
    assert.equal(loadedPanel?.kind, 'panel');
    assert.equal(loadedPanel?.tab, 'routines');

    // User closes panel explicitly: parent state marks panel closed.
    markParentPanelClosed(mainBlock, panelBlock, dir);
    const updatedMain = loadBlockResumeState(mainBlock, dir);
    assert.equal(updatedMain?.kind, 'main');
    assert.equal(updatedMain?.panelOpen, false);
    assert.equal(updatedMain?.panelBlockId, undefined);
    assert.equal(updatedMain?.threadId, 'thr_123');

    // Reject invalid block IDs (no traversal).
    assert.equal(loadBlockResumeState('../escape', dir), undefined);

    // Prune stale files older than maxAge.
    const panelFile = join(dir, `${panelBlock.replace(':', '_')}.json`);
    const oldDate = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    utimesSync(panelFile, oldDate, oldDate);
    pruneOldResumeStates(dir);
    assert.equal(loadBlockResumeState(panelBlock, dir), undefined);
    assert.ok(loadBlockResumeState(mainBlock, dir));

    clearBlockResumeState(mainBlock, dir);
    assert.equal(loadBlockResumeState(mainBlock, dir), undefined);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('setupRexResumeConfig installs, updates idempotently, preserves custom rules, and rolls back on failure', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dot-rex-setup-test-'));
  try {
    const configPath = join(dir, 'rex', 'init.lua');

    // Skips when ifRexOnly is set and neither rex nor config dir exists.
    const skipped = setupRexResumeConfig({
      ifRexOnly: true,
      env: {},
      configPath,
      hasRexBinary: false,
    });
    assert.equal(skipped.status, 'skipped');

    // Installs into new init.lua, checks and reloads Rex.
    const rexCalls: string[][] = [];
    const installed = setupRexResumeConfig({
      ifRexOnly: true,
      env: {},
      configPath,
      hasRexBinary: true,
      runRex: args => { rexCalls.push(args); },
    });
    assert.equal(installed.status, 'installed');
    assert.equal(installed.reloaded, true);
    assert.deepEqual(rexCalls, [['config', 'check'], ['config', 'reload']]);
    const content1 = readFileSync(configPath, 'utf8');
    assert.ok(content1.includes(REX_RESUME_BEGIN_MARKER));
    assert.ok(content1.includes('resume.trust.openai_dot'));

    // Re-running is idempotent (unchanged).
    const unchanged = setupRexResumeConfig({
      env: {},
      configPath,
      hasRexBinary: true,
      runRex: () => {},
    });
    assert.equal(unchanged.status, 'unchanged');

    // Updates an outdated managed block in place without duplicating it.
    writeFileSync(
      configPath,
      `-- top\n${REX_RESUME_BEGIN_MARKER}\nrex.set("resume.trust.openai_dot", { command = { "old" } })\n${REX_RESUME_END_MARKER}\n-- bottom\n`,
      'utf8',
    );
    const updated = setupRexResumeConfig({
      env: {},
      configPath,
      hasRexBinary: true,
      runRex: () => {},
    });
    assert.equal(updated.status, 'updated');
    const content2 = readFileSync(configPath, 'utf8');
    assert.ok(content2.startsWith('-- top\n'));
    assert.ok(content2.endsWith('-- bottom\n'));
    assert.equal(content2.split(REX_RESUME_BEGIN_MARKER).length - 1, 1);

    // Rolls back init.lua if rex config check fails.
    const beforeRollback = '-- user config\n';
    writeFileSync(configPath, beforeRollback, 'utf8');
    assert.throws(
      () =>
        setupRexResumeConfig({
          env: {},
          configPath,
          hasRexBinary: true,
          runRex: args => {
            if (args[1] === 'check') throw Error('invalid lua');
          },
        }),
      /rolled back/,
    );
    assert.equal(readFileSync(configPath, 'utf8'), beforeRollback);

    // Preserves an unmanaged manual rule without overwriting.
    const manual = 'rex.set("resume.trust.openai_dot", { command = { "openai-dot" } })\n';
    writeFileSync(configPath, manual, 'utf8');
    const existing = setupRexResumeConfig({
      env: {},
      configPath,
      hasRexBinary: true,
      runRex: () => {},
    });
    assert.equal(existing.status, 'existing');
    assert.equal(readFileSync(configPath, 'utf8'), manual);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('removeRexResumeConfig removes only managed block, keeps surrounding config, and rolls back on failure', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dot-rex-remove-test-'));
  try {
    const configPath = join(dir, 'rex', 'init.lua');

    // Absent file returns not_found.
    assert.equal(removeRexResumeConfig({env: {}, configPath, hasRexBinary: false}).status, 'not_found');

    // Install into existing user config, then remove cleanly.
    setupRexResumeConfig({env: {}, configPath, hasRexBinary: false});
    const withSurrounding = `-- top\n\n${readFileSync(configPath, 'utf8')}\n-- bottom\n`;
    writeFileSync(configPath, withSurrounding, 'utf8');

    const rexCalls: string[][] = [];
    const removed = removeRexResumeConfig({
      env: {},
      configPath,
      hasRexBinary: true,
      runRex: args => { rexCalls.push(args); },
    });
    assert.equal(removed.status, 'removed');
    assert.equal(removed.reloaded, true);
    assert.deepEqual(rexCalls, [['config', 'check'], ['config', 'reload']]);
    assert.equal(readFileSync(configPath, 'utf8'), '-- top\n\n-- bottom\n');

    // Second removal is a no-op.
    assert.equal(removeRexResumeConfig({env: {}, configPath, hasRexBinary: false}).status, 'not_found');

    // Rolls back if rex config check fails.
    setupRexResumeConfig({env: {}, configPath, hasRexBinary: false});
    const beforeFail = readFileSync(configPath, 'utf8');
    assert.throws(
      () =>
        removeRexResumeConfig({
          env: {},
          configPath,
          hasRexBinary: true,
          runRex: args => {
            if (args[1] === 'check') throw Error('broken');
          },
        }),
      /rolled back/,
    );
    assert.equal(readFileSync(configPath, 'utf8'), beforeFail);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
