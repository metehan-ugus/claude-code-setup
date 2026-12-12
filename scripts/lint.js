#!/usr/bin/env node
// Lint without dependencies:
// - every .js file must parse (`node --check`)
// - every .json file must parse
// - text files follow .editorconfig: LF line endings, a final newline,
//   no tabs for indentation, no trailing whitespace (Markdown excepted).
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const SKIP_DIRS = new Set(['.git', 'node_modules', 'coverage', 'tmp']);
const TEXT = /\.(js|json|md|yml|yaml)$|^\.(editorconfig|gitignore|gitattributes)$/;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (TEXT.test(entry.name)) out.push(full);
  }
  return out;
}

const problems = [];
for (const file of walk(ROOT)) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  const text = fs.readFileSync(file, 'utf8');
  if (text.includes('\r')) problems.push(`${rel}: CRLF line endings`);
  if (text.length && !text.endsWith('\n')) problems.push(`${rel}: no final newline`);
  text.split('\n').forEach((line, i) => {
    if (/^\t/.test(line)) problems.push(`${rel}:${i + 1}: tab indentation`);
    if (!rel.endsWith('.md') && /[ \t]+$/.test(line)) problems.push(`${rel}:${i + 1}: trailing whitespace`);
  });
  if (rel.endsWith('.json')) {
    try { JSON.parse(text); } catch (e) { problems.push(`${rel}: invalid JSON (${e.message})`); }
  }
  if (rel.endsWith('.js')) {
    const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    if (r.status !== 0) problems.push(`${rel}: syntax error\n${r.stderr}`);
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  console.error(`\n${problems.length} problem(s)`);
  process.exit(1);
}
console.log('lint: ok');
