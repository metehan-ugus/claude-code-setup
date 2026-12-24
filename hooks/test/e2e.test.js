'use strict';
// End-to-end: run the hook script the way Claude Code does (JSON on stdin),
// against real local git repos and a stand-in `gh` that reports visibility.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');

const HOOK = path.join(__dirname, '..', 'github-guard.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));
const bin = path.join(tmp, 'bin');
fs.mkdirSync(bin);

// Stand-in gh: `gh repo view <slug> --json visibility`
const fakeGh = path.join(bin, 'gh');
fs.writeFileSync(fakeGh, `#!/usr/bin/env node
const slug = process.argv[4] || '';
const map = { 'you/pub': 'PUBLIC', 'you/priv': 'PRIVATE' };
if (process.argv[2] === 'repo' && process.argv[3] === 'view' && map[slug]) {
  process.stdout.write(JSON.stringify({ visibility: map[slug] }));
} else { process.exit(1); }
`);
fs.chmodSync(fakeGh, 0o755);

function makeRepo(name, url) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir);
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', url]);
  return dir;
}
const pub = makeRepo('pub', 'git@github.com:you/pub.git');
const priv = makeRepo('priv', 'https://github.com/you/priv.git');
const gitlab = makeRepo('gitlab', 'git@gitlab.com:someone/thing.git');
const ghost = makeRepo('ghost', 'https://github.com/guard-test-no-such-owner-7f3a/none.git');

function runHook(payload) {
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH },
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
}

// The stand-in gh is a script without an extension, which Windows cannot run by name,
// so the two tests that depend on its answers only run on macOS and Linux.
const FAKE_GH = process.platform === 'win32' ? 'the stand-in gh script cannot run by name on Windows' : false;

test('e2e: push to a public repo asks, with a reason that names the repo', { skip: FAKE_GH }, () => {
  const out = runHook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push origin main' }, cwd: pub });
  assert.equal(out.hookEventName, 'PreToolUse');
  assert.equal(out.permissionDecision, 'ask');
  assert.match(out.permissionDecisionReason, /you\/pub/);
});

test('e2e: push to a private repo prints nothing', { skip: FAKE_GH }, () => {
  const out = runHook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push' }, cwd: priv });
  assert.equal(out, null);
});

test('e2e: push to a non-GitHub remote prints nothing', () => {
  const out = runHook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push' }, cwd: gitlab });
  assert.equal(out, null);
});

test('e2e: push to a GitHub repo whose visibility cannot be checked asks', () => {
  const out = runHook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push origin main' }, cwd: ghost });
  assert.equal(out.permissionDecision, 'ask');
  assert.match(out.permissionDecisionReason, /could not be verified/);
});

test('e2e: making a repo public is denied', () => {
  const out = runHook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'gh repo edit --visibility public' }, cwd: priv });
  assert.equal(out.permissionDecision, 'deny');
});

test('e2e: broken input on a git command fails closed', () => {
  const r = spawnSync(process.execPath, [HOOK], { input: '{not json git push', encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'ask');
});

test('e2e: broken input on an unrelated call stays quiet', () => {
  const r = spawnSync(process.execPath, [HOOK], { input: '{not json', encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});

// Unattended mode: a copy of the hook with an unattended.json next to it.
function runUnattended(settings, input) {
  const dir = fs.mkdtempSync(path.join(tmp, 'hooks-'));
  const hook = path.join(dir, 'github-guard.js');
  fs.copyFileSync(HOOK, hook);
  if (settings !== undefined) fs.writeFileSync(path.join(dir, 'unattended.json'), settings);
  const r = spawnSync(process.execPath, [hook], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
}
const inHours = (h) => JSON.stringify({ until: new Date(Date.now() + h * 3600e3).toISOString() });
const asks = { tool_name: 'Bash', tool_input: { command: 'git push origin main' }, cwd: ghost };

test('unattended: a question becomes a denial that says to skip the step', () => {
  const out = runUnattended(inHours(1), asks);
  assert.equal(out.permissionDecision, 'deny');
  assert.match(out.permissionDecisionReason, /git push/);
  assert.match(out.permissionDecisionReason, /skip this step/i);
  assert.doesNotMatch(out.permissionDecisionReason, /do you approve/i);
});

test('unattended: once the time has passed, the guard asks again', () => {
  assert.equal(runUnattended(inHours(-1), asks).permissionDecision, 'ask');
});

test('unattended: without a readable time the guard asks as usual', () => {
  for (const settings of [undefined, '', '{not json', '{}', 'null', '{"until":"tomorrow"}', '{"until":99999999999999}']) {
    assert.equal(runUnattended(settings, asks).permissionDecision, 'ask', String(settings));
  }
});

test('unattended: a file saved with a byte order mark is read', () => {
  assert.equal(runUnattended('\uFEFF' + inHours(1), asks).permissionDecision, 'deny');
});

// What `>` writes in Windows PowerShell 5.1.
test('unattended: a UTF-16 file is read', () => {
  assert.equal(runUnattended(Buffer.from('\uFEFF' + inHours(1), 'utf16le'), asks).permissionDecision, 'deny');
  assert.equal(runUnattended(Buffer.from('\uFEFF' + inHours(-1), 'utf16le'), asks).permissionDecision, 'ask');
});

test('unattended: input the guard cannot read is denied too', () => {
  assert.equal(runUnattended(inHours(1), '{not json git push').permissionDecision, 'deny');
});

test('unattended: other answers do not change', () => {
  const call = (command, cwd) => ({ tool_name: 'Bash', tool_input: { command }, cwd });
  assert.equal(runUnattended(inHours(1), call('git status', ghost)), null);
  assert.equal(runUnattended(inHours(1), call('git push', gitlab)), null);
  const makePublic = call('gh repo edit --visibility public', priv);
  assert.deepEqual(runUnattended(inHours(1), makePublic), runUnattended(undefined, makePublic));
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
