#!/usr/bin/env node
// GitHub guard: a Claude Code PreToolUse hook.
// - Making a repo public (or creating a public one) is denied: only the repository owner does that.
// - Anything else that changes public GitHub content (push to a public repo, PR, issue,
//   comment, release, gist, fork, delete, API writes) asks for confirmation, in every
//   permission mode including bypassPermissions.
// - Private work (private repos, reads) passes through untouched.
// - While nobody is there to answer (unattended.json, see whenUnattended), a question becomes
//   a denial.
// No dependencies. Works on Windows, macOS and Linux with Node 18+.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'pwsh', 'powershell', 'cmd']);
const WRAPPERS = new Set(['sudo', 'env', 'command', 'exec', 'time', 'nohup', 'nice', 'timeout', 'xargs', 'stdbuf', 'setsid', 'flock']);
const CD = new Set(['cd', 'pushd', 'set-location', 'sl', 'chdir', 'push-location']);
const POPD = new Set(['popd', 'pop-location']);
const HTTP = new Set(['curl', 'wget', 'http', 'https', 'invoke-webrequest', 'invoke-restmethod', 'iwr', 'irm']);

const DENY_PUBLIC =
  'GitHub guard: only the repository owner makes a repo public or creates a public repo. ' +
  'Do not run this command and do not try another way; tell the user what needs to be done.';

// ---------- shell parsing ----------

// `<<WORD`, `<<-WORD`, `<<'WORD'`, `<<"WORD"`, `<<\WORD` (not the here-string `<<<`).
const HEREDOC = /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|(\\?)([^\s;&|<>()'"]+))/;

// Read the bodies of the pending heredocs, which start at `pos` (just after a newline).
// Returns the position after the last terminator line.
function readHeredocBodies(cmd, pos, pending) {
  for (const doc of pending) {
    const lines = [];
    while (pos < cmd.length) {
      let end = cmd.indexOf('\n', pos);
      if (end === -1) end = cmd.length;
      const raw = cmd.slice(pos, end).replace(/\r$/, '');
      const line = doc.strip ? raw.replace(/^\t+/, '') : raw;
      pos = end + 1;
      if (line === doc.delim) break;
      lines.push(line);
    }
    doc.body = lines.join('\n');
  }
  return pos;
}

// `"$(cat <<'EOF' … EOF)"`, the form Claude Code uses for commit messages and PR bodies,
// is a string and nothing else: `cat` only copies the body. Replace it with that string in
// single quotes, so the body is read as an argument. Only this exact shape counts: the first
// line equal to the delimiter ends the body, and the `)"` must follow it directly. A body
// that the shell expands (unquoted delimiter) stays as it is when it contains a substitution.
// Returns the string and the index of its last character, or null.
const CAT_STRING = /"\$\([ \t]*cat[ \t]+<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|(\\?)([\w.-]+))[ \t]*\r?\n/y;
function catString(cmd, i) {
  CAT_STRING.lastIndex = i;
  const m = CAT_STRING.exec(cmd);
  if (!m) return null;
  const doc = { delim: m[2] ?? m[3] ?? m[5], strip: m[1] === '-', body: '' };
  const quoted = m[5] === undefined || m[4] === '\\';
  const end = readHeredocBodies(cmd, i + m[0].length, [doc]);
  const close = /^[ \t\r\n]*\)"/.exec(cmd.slice(end));
  if (!close || (!quoted && substitutions(doc.body).length)) return null;
  return { text: `'${doc.body.replace(/'/g, "'\\''")}'`, end: end + close[0].length - 1 };
}

// Whether a string that follows this text is an argument git or gh only stores or sends (a
// commit message, a PR body) or the value of a variable, which is analysed where it is used.
// Given to another program (`python -c`, `ssh host`) it is code.
const GIT_MESSAGE = new Set(['commit', 'tag', 'merge', 'notes', 'stash']);
function takesMessage(text) {
  if (/^\s*(?:(?:export|local|readonly)\s+)?[A-Za-z_]\w*=$/.test(text)) return true;
  const words = stripPrefixes(tokenize(text.replace(/^[^()'"]*\)\s*/, ''), false));
  const head = baseName(words[0] || '');
  if (head === 'gh') return words[1] !== 'alias';
  return head === 'git' && words.some((w) => GIT_MESSAGE.has(w));
}

// Where a part of the command that starts at i ends, if a # in it cannot open a comment: a
// double-quoted string with everything nested in it, `${…}`, and a Bash `[[ … ]]` test.
// Returns i when none starts there, and the end of the command when the parse is unsure.
function nestedEnd(cmd, i, ps) {
  if (cmd[i] === '"') {
    try {
      return scanDouble(cmd, i, ps).end;
    } catch (e) {
      if (!(e instanceof Unsure)) throw e;
      return cmd.length;
    }
  }
  return expansionEnd(cmd, i, ps);
}

// The same for `${…}` and `[[ … ]]` only.
function expansionEnd(cmd, i, ps) {
  if (cmd[i] === '$' && cmd[i + 1] === '{') {
    let depth = 0;
    for (let j = i + 1; j < cmd.length && cmd[j] !== '\n'; j++) {
      if (cmd[j] === '{') depth++;
      else if (cmd[j] === '}' && --depth === 0) return j;
    }
  }
  if (!ps && /^\[\[\s/.test(cmd.slice(i, i + 3)) && (i === 0 || /[\s;&|(]/.test(cmd[i - 1]))) {
    return Math.max(i, cmd.indexOf(']]', i));
  }
  return i;
}

// Split a command line into simple commands on unquoted ; & | and newlines, without comments.
// Keeps redirections such as 2>&1 and &> intact. Each segment records the separator
// that ended it and, in shell mode, the heredocs it opened, with their bodies removed
// from the command text.
function parseSegments(cmd, heredocs = true) {
  const segs = [];
  let cur = '';
  let quote = null;
  let docs = [];
  let pending = [];
  let escaped = -1; // index of the last escaped character
  let joined = -1; // index of the last newline that a line continuation removed
  let nested = -1; // where the outermost string, ${…} or [[ … ]] ends
  let closing = -1; // the same, for a string: its closing quote
  // Bash escapes with a backslash; PowerShell with a backtick, and `C:\dir\"` ends a string.
  const esc = heredocs ? '\\' : '`';
  const end = (sep) => { segs.push({ text: cur.trim(), sep, heredocs: docs }); cur = ''; docs = []; };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    // The string really ends here, whatever the quotes nested in it looked like.
    if (i === closing) { quote = null; cur += c; continue; }
    // `OUT="$(git commit -m "$(cat <<'EOF' … EOF)" && git push)"`: leave the message out.
    if (heredocs && i < closing && c === '"') {
      const message = catString(cmd, i);
      if (message && message.end < closing && takesMessage(cur.split(/\$\(|[`;&|\n]/).at(-1))) {
        cur += "''";
        i = message.end;
        continue;
      }
    }
    if (quote) {
      cur += c;
      if (quote === 'ansi') {
        // Bash $'...': a backslash escapes, so \' does not end it.
        if (c === '\\' && i + 1 < cmd.length) cur += cmd[++i];
        else if (c === "'") quote = null;
        continue;
      }
      if (c === quote) quote = null;
      else if (heredocs && quote === '"' && /^\\\r?\n/.test(cmd.slice(i, i + 3))) {
        cur = cur.slice(0, -1);
        i = cmd.indexOf('\n', i);
      } else if (c === esc && quote === '"' && i + 1 < cmd.length) cur += cmd[++i];
      continue;
    }
    if (heredocs && c === "'" && startsAnsiC(cmd, i)) { quote = 'ansi'; cur += c; continue; }
    if (!heredocs) {
      const end = psHereStringEnd(cmd, i);
      if (end !== -1) { cur += cmd.slice(i, end); i = end - 1; continue; }
    }
    if (i > nested) {
      const message = heredocs && c === '"' && catString(cmd, i);
      if (message && takesMessage(cur)) { cur += message.text; i = message.end; continue; }
      const end = nestedEnd(cmd, i, !heredocs);
      if (end > i) nested = end;
      if (end > i && c === '"') closing = end;
    }
    if (c === "'" || c === '"') { quote = c; cur += c; continue; }
    // A line continuation: Bash joins the two lines, PowerShell leaves a space between them.
    if (c === esc && /^\r?\n/.test(cmd.slice(i + 1, i + 3))) {
      if (!heredocs) cur += ' ';
      i = joined = cmd.indexOf('\n', i);
      continue;
    }
    if (c === esc && i + 1 < cmd.length) { cur += c + cmd[++i]; escaped = i; continue; }
    // A # that starts a word opens a comment, up to the end of the line; quotes in it are text.
    if (c === '#' && i > nested && !(joined === i - 1 && /\S$/.test(cur)) && (i === 0 || ((heredocs ? /[\s;&|()]/ : /[\s;&|(){}]/).test(cmd[i - 1]) && escaped !== i - 1))) {
      while (i + 1 < cmd.length && cmd[i + 1] !== '\n') i++;
      continue;
    }
    if (!heredocs && c === '<' && cmd[i + 1] === '#') {
      const close = cmd.indexOf('#>', i + 2);
      i = close === -1 ? cmd.length : close + 1;
      cur += ' ';
      continue;
    }
    if (heredocs && c === '<' && cmd[i + 1] === '<' && cmd[i + 2] !== '<' && cmd[i - 1] !== '<') {
      const m = HEREDOC.exec(cmd.slice(i));
      if (m) {
        const quoted = m[2] !== undefined || m[3] !== undefined || m[4] === '\\';
        const doc = { delim: m[2] ?? m[3] ?? m[5], quoted, strip: m[1] === '-', body: '' };
        docs.push(doc);
        pending.push(doc);
        cur += ' ';
        i += m[0].length - 1;
        continue;
      }
    }
    if (c === '\n' && pending.length) {
      i = readHeredocBodies(cmd, i + 1, pending) - 1;
      pending = [];
      end('\n');
      continue;
    }
    if (c === '&' && (cmd[i - 1] === '>' || cmd[i - 1] === '<' || cmd[i + 1] === '>')) { cur += c; continue; }
    if (c === '|') { end(cmd[i + 1] === '|' || cmd[i - 1] === '|' ? '||' : '|'); continue; }
    if (heredocs && c === ';' && (cmd[i + 1] === ';' || cmd[i + 1] === '&')) {
      while (cmd[i + 1] === ';' || cmd[i + 1] === '&') i++; // ;; ;& ;;& end a case branch
      end(';;');
      continue;
    }
    if (c === '&' && cmd[i + 1] === '&') { i++; end('&&'); continue; }
    if (c === ';' || c === '\n' || c === '&') { end(c); continue; }
    cur += c;
  }
  end('');
  const kept = [];
  for (const seg of segs) {
    if (seg.text) kept.push(seg);
    // `;;` on a line of its own ends the branch of the command before it.
    if (seg.sep === ';;' && kept.length) kept[kept.length - 1].endsBranch = true;
  }
  return kept;
}

// Drop `case WORD in` and the pattern of each branch (`a|b)`), which are not commands, from
// the segments, so a branch starts with its command and the ) of a pattern closes no subshell.
// A word that runs something (`case "$(git push)" in`) is kept as an argument of `:`. Each
// segment lists in `marks` where a case, a branch or an esac was.
const CASE_HEAD = /^((?:(?:then|do|else|elif|if|while|until|!|\{)\s+|(?:[\w]+=)?\$?\(\s*)*)case\s+((?:\$\([^()]*\)|\$(?!\()|[^\s'"\\$]|\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*")+)\s+in(?=\s|$)/;
const CASE_PATTERN = /^\s*\(?(?:[^()'"\\]|\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*")*\)/;
function dropCasePatterns(segs) {
  const out = [];
  let depth = 0;
  let pattern = false; // the next word is a pattern
  segs.forEach((seg, k) => {
    seg.marks = [];
    if (depth && k && segs[k - 1].endsBranch) pattern = true;
    let lead = '';
    let rest = seg.text;
    for (let changed = true; changed;) {
      changed = false;
      const head = CASE_HEAD.exec(rest);
      if (head) {
        depth++;
        seg.marks.push('case');
        if (/\$\(|`/.test(head[2])) out.push({ text: `: ${head[2]}`, sep: ';', heredocs: [], marks: [] });
        lead += head[1];
        rest = rest.slice(head[0].length);
        pattern = changed = true;
      }
      if (/^\s*esac\b/.test(rest)) { depth = Math.max(0, depth - 1); pattern = false; seg.marks.push('esac'); break; }
      const m = pattern && CASE_PATTERN.exec(rest);
      if (m) {
        rest = rest.slice(m[0].length).trimStart();
        seg.marks.push('branch');
        pattern = false;
        changed = true;
      }
    }
    seg.text = (lead + rest).trim();
    if (pattern && seg.sep === '|') seg.sep = ';'; // `a|b)` is no pipe
    out.push(seg);
  });
  return out;
}

function splitSegments(cmd) {
  return parseSegments(cmd).map((s) => s.text);
}

// A PowerShell here-string starts with @' or @" at the end of a line and ends with '@ or "@
// at the start of a line; quotes inside it are text. Returns the index after it, or -1.
function psHereStringEnd(s, i) {
  if (s[i] !== '@' || (s[i + 1] !== "'" && s[i + 1] !== '"')) return -1;
  if (!/^[ \t]*\r?\n/.test(s.slice(i + 2))) return -1;
  const close = new RegExp(`\\n${s[i + 1]}@`).exec(s.slice(i + 2));
  return close ? i + 2 + close.index + close[0].length : s.length;
}

// Thrown when the executable-text parse meets input it does not model (an unterminated
// quote or substitution). The caller then scans the whole command, as before.
class Unsure extends Error {}

// Whether the ' at s[i] opens Bash ANSI-C quoting: it follows a $ that is neither
// escaped by a backslash nor the second half of $$ (the shell's PID).
function startsAnsiC(s, i) {
  let run = 0;
  while (s[i - 1 - run] === '$') run++;
  let slashes = 0;
  while (s[i - 1 - run - slashes] === '\\') slashes++;
  if (slashes % 2) run--;
  return run % 2 === 1;
}

function skipSingle(s, i) {
  const e = s.indexOf("'", i + 1);
  if (e === -1) throw new Unsure();
  return e;
}

// Bash ANSI-C quoting $'...': a backslash escapes, so \' does not end it.
function skipAnsiC(s, i) {
  for (let j = i + 2; j < s.length; j++) {
    if (s[j] === '\\') { j++; continue; }
    if (s[j] === "'") return j;
  }
  throw new Unsure();
}

function closingBacktick(s, i) {
  for (let j = i + 1; j < s.length; j++) {
    if (s[j] === '\\') { j++; continue; }
    if (s[j] === '`') return j;
  }
  throw new Unsure();
}

// The index of the " that closes the string opened at s[i], and whether the string
// contains a substitution that runs.
function scanDouble(s, i, ps) {
  const esc = ps ? '`' : '\\';
  let sub = false;
  for (let j = i + 1; j < s.length; j++) {
    const c = s[j];
    if (c === esc) { j++; continue; }
    if (c === '"') return { end: j, sub };
    if (c === '$' && s[j + 1] === '(') { j = closingParen(s, j, ps); sub = true; continue; }
    if (!ps && c === '`') { j = closingBacktick(s, j); sub = true; }
  }
  throw new Unsure();
}

// Index of the ) that closes the ( at s[i + 1] ($(, <( or >( at s[i]), skipping quoted text.
function closingParen(s, i, ps) {
  const esc = ps ? '`' : '\\';
  let depth = 0;
  let pending = [];
  const cases = []; // the depth at which each open `case` stands
  for (let j = i + 1; j < s.length; j++) {
    const c = s[j];
    if (c === esc) { j++; continue; }
    if (ps && psHereStringEnd(s, j) !== -1) { j = psHereStringEnd(s, j) - 1; continue; }
    if (!ps && c === '<' && s[j + 1] === '<' && s[j + 2] !== '<' && s[j - 1] !== '<') {
      const m = HEREDOC.exec(s.slice(j, j + 200));
      if (m) {
        pending.push({ delim: m[2] ?? m[3] ?? m[5], strip: m[1] === '-' });
        j += m[0].length - 1;
        continue;
      }
    }
    if (c === '\n' && pending.length) { j = readHeredocBodies(s, j + 1, pending) - 1; pending = []; continue; }
    const skip = expansionEnd(s, j, ps);
    if (skip > j) { j = skip; continue; }
    if (c === '#' && (ps ? /[\s;&|(){}]/ : /[\s;&|(]/).test(s[j - 1])) {
      while (j + 1 < s.length && s[j + 1] !== '\n') j++;
      continue;
    }
    // The ) after a pattern of a `case` closes nothing.
    if (!ps && /[\s;&|(]/.test(s[j - 1]) && /^(case\s[^\n]*?\sin|esac)(?![\w-])/.test(s.slice(j, j + 200))) {
      if (c === 'c') cases.push(depth);
      else cases.pop();
      j += 3;
      continue;
    }
    if (!ps && c === "'" && startsAnsiC(s, j)) { j = skipAnsiC(s, j - 1); continue; }
    if (c === "'") { j = skipSingle(s, j); continue; }
    if (c === '"') { j = scanDouble(s, j, ps).end; continue; }
    if (!ps && c === '`') { j = closingBacktick(s, j); continue; }
    if (c === '(') depth++;
    else if (c === ')' && depth !== cases.at(-1) && --depth === 0) return j;
  }
  throw new Unsure();
}

// What the shell itself will run in one simple command, with quoted text that is only data
// left out. Bash: single quotes and $'...' are literal; inside double quotes $(...) and `...`
// still run; a backslash escapes; <(...) and >(...) run. PowerShell: single quotes and
// @'...'@ are literal; inside double quotes and @"..."@ $(...) runs; the backtick is the
// escape character, not a substitution. A double-quoted string that contains a substitution
// is kept whole, so text after a ) the parse misreads is still scanned.
// Returns the text to scan and whether it contains a substitution; when the parse is unsure,
// the whole command.
function executableText(source, ps) {
  const seg = ps ? source.replace(/`\r?\n/g, ' ') : source; // line continuations in a string
  try {
    return parseExecutable(seg, ps);
  } catch (e) {
    if (e instanceof Unsure) return { text: seg, subst: true };
    throw e;
  }
}

function parseExecutable(seg, ps) {
  const esc = ps ? '`' : '\\';
  let text = '';
  let subst = false;
  let inner = ''; // only what the substitutions run
  const take = (code) => { subst = true; text += `\n${code}\n`; inner += `${code}\n`; };
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i];
    if (c === esc) { i++; text += ' '; continue; }
    if (ps) {
      const end = psHereStringEnd(seg, i);
      if (end !== -1) {
        if (seg.slice(end - 2, end) !== seg[i + 1] + '@') throw new Unsure();
        const body = seg.slice(i + 2, end - 2);
        if (seg[i + 1] === '"' && body.includes('$(')) take(body);
        text += ' ';
        i = end - 1;
        continue;
      }
    }
    if (!ps && c === "'" && startsAnsiC(seg, i)) { i = skipAnsiC(seg, i - 1); text += ' '; continue; }
    if (c === "'") { i = skipSingle(seg, i); text += ' '; continue; }
    if (c === '"') {
      const d = scanDouble(seg, i, ps);
      if (d.sub) take(seg.slice(i + 1, d.end));
      text += ' ';
      i = d.end;
      continue;
    }
    if (seg[i + 1] === '(' && (c === '$' || (!ps && (c === '<' || c === '>')))) {
      const e = closingParen(seg, i, ps);
      take(seg.slice(i + 2, e));
      i = e;
      continue;
    }
    if (!ps && c === '`') {
      const e = closingBacktick(seg, i);
      take(seg.slice(i + 1, e));
      i = e;
      continue;
    }
    text += c;
  }
  return { text, subst, inner };
}

// The text of each $(...) and `...` in a string: what an unquoted heredoc would run.
function substitutions(text) {
  const out = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') { i++; continue; }
    if (text[i] === '$' && text[i + 1] === '(') {
      let depth = 0;
      let j = i + 1;
      for (; j < text.length; j++) {
        if (text[j] === '(') depth++;
        else if (text[j] === ')' && --depth === 0) break;
      }
      out.push(text.slice(i + 2, j));
      i = j;
    } else if (text[i] === '`') {
      const j = text.indexOf('`', i + 1);
      out.push(text.slice(i + 1, j === -1 ? text.length : j));
      if (j === -1) break;
      i = j;
    }
  }
  return out;
}

// Split one simple command into words, removing quotes.
// In PowerShell mode a backslash is a normal character (Windows paths).
// `git push …`, also with options before the subcommand.
function isPush(words) {
  if (baseName(words[0]) !== 'git') return false;
  let i = 1;
  while (i < words.length && words[i].startsWith('-')) i += /^(-[Cc]|--git-dir|--work-tree|--namespace)$/.test(words[i]) ? 2 : 1;
  return words[i] === 'push';
}

// The index of the last character of the substitution that starts at i, or i when none does
// or it does not end in this text.
function substitutionEnd(seg, i, ps) {
  const paren = seg[i] === '$' && seg[i + 1] === '(';
  if (!paren && (ps || seg[i] !== '`')) return i;
  try {
    return paren ? closingParen(seg, i, ps) : closingBacktick(seg, i);
  } catch (e) {
    if (!(e instanceof Unsure)) throw e;
    return i;
  }
}

function tokenize(seg, ps) {
  const words = [];
  let cur = '';
  let has = false;
  let quote = null;
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i];
    if (quote === 'ansi') {
      if (c === '\\' && i + 1 < seg.length) { cur += seg[++i]; continue; }
      if (c === "'") { quote = null; continue; }
      cur += c;
      continue;
    }
    if (!ps && c === "'" && startsAnsiC(seg, i)) { cur = cur.slice(0, -1); quote = 'ansi'; has = true; continue; }
    if (quote) {
      if (c === quote) { quote = null; continue; }
      if (!ps && c === '\\' && quote === '"' && i + 1 < seg.length && '"\\$`'.includes(seg[i + 1])) { cur += seg[++i]; continue; }
      cur += c;
      continue;
    }
    if (ps) {
      const end = psHereStringEnd(seg, i);
      if (end !== -1) { cur += seg.slice(i + 2, end - 2).replace(/^[ \t]*\r?\n|\r?\n$/g, ''); has = true; i = end - 1; continue; }
    }
    if (c === "'" || c === '"') { quote = c; has = true; continue; }
    if (!ps && c === '\\' && i + 1 < seg.length) { cur += seg[++i]; has = true; continue; }
    // An unquoted $( … ) belongs to its word, with the spaces in it.
    const end = substitutionEnd(seg, i, ps);
    if (end > i) { cur += seg.slice(i, end + 1); has = true; i = end; continue; }
    // `push>log` is the word `push` and a redirection; so is `push&>log`.
    if (/\s/.test(c) || ((/[<>]/.test(c) || (c === '&' && seg[i + 1] === '>')) && !/^[\d<>&*]*$/.test(cur))) {
      if (has || cur) words.push(cur);
      cur = /\s/.test(c) ? '' : c;
      has = false;
      continue;
    }
    cur += c;
  }
  if (has || cur) words.push(cur);
  const kept = dropRedirections(words);
  while (kept.length > 1 && /^[)}]+$/.test(kept[kept.length - 1])) kept.pop(); // `( (git push) )`
  return kept
    .map((w, i, all) => (i === 0 ? w.replace(/^[({]+/, '') : i === all.length - 1 ? w.replace(/[)}]+$/, '') : w))
    .filter((w) => w !== '');
}

// Remove redirections: `2>&1`, `>out.log`, and a bare `>` / `2>` / `<` / `&>` with its target.
function dropRedirections(words) {
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (/^(\d*(>>?|<)|&>>?)$/.test(w)) { i++; continue; }
    if (/^(\d*(>>?|<)|&>>?)./.test(w)) continue;
    out.push(w);
  }
  return out;
}

// Shell words after which a command starts: `if git push; then git push; fi`.
const KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'do', 'while', 'until', '!', '{', '(']);

// Options of a wrapper that take the next word as their value, so that word is not the
// command. `positional` is how many words the wrapper itself takes before the command
// (the duration of `timeout`, the lock file of `flock`).
const WRAPPER_ARGS = {
  sudo: { values: ['-u', '-g', '-p', '-C', '-D', '-U', '-r', '-t', '--user', '--group', '--prompt', '--chdir'] },
  env: { values: ['-u', '-C', '--unset', '--chdir'] },
  nice: { values: ['-n', '--adjustment'] },
  timeout: { values: ['-s', '-k', '--signal', '--kill-after'], positional: 1 },
  stdbuf: { values: ['-i', '-o', '-e', '--input', '--output', '--error'] },
  flock: { values: ['-w', '-E', '--wait', '--timeout', '--conflict-exit-code'], positional: 1 },
  xargs: {
    values: ['-a', '-d', '-E', '-I', '-L', '-n', '-P', '-s', '--arg-file', '--delimiter', '--eof',
      '--replace', '--max-lines', '--max-args', '--max-procs', '--max-chars', '--process-slot-var'],
  },
};

// Options of a wrapper that set the directory the command runs in.
const WRAPPER_CHDIR = { env: ['-C', '--chdir'], sudo: ['-D', '--chdir'] };

// Environment variables that choose the repository git and gh work on.
const REPO_ENV = /^(GIT_DIR|GH_REPO)=([\s\S]*)$/;

// The words of the command itself, without shell keywords, assignments and wrappers. `info`
// collects what those change for the command: its directory and its environment.
function stripPrefixes(words, info = { chdir: [], env: {} }) {
  const assign = (w) => { const m = REPO_ENV.exec(w); if (m) info.env[m[1]] = m[2]; };
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) { assign(w); i++; continue; }
    if (KEYWORDS.has(w)) { i++; continue; }
    // `then (git push)`, `{ (git push); }`
    if (/^\(+[^()]/.test(w)) { words = words.slice(); words[i] = w.replace(/^\(+/, ''); continue; }
    // A function definition: its body runs when the function is called.
    if (w === 'function') { i += 2; continue; }
    if (/^[A-Za-z_][\w.:-]*$/.test(w) && /^\(\)\{?$/.test(words[i + 1] || '')) { i += 2; continue; }
    if (/^[A-Za-z_][\w.:-]*\(\)\{?$/.test(w)) { i++; continue; }
    const name = baseName(w);
    if (WRAPPERS.has(name)) {
      const spec = WRAPPER_ARGS[name] || { values: [] };
      i++;
      while (i < words.length && (words[i].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]))) {
        // `env -S 'git push'` splits its value into the command and its arguments.
        if (name === 'env' && (words[i] === '-S' || words[i] === '--split-string')) {
          return stripPrefixes([...String(words[i + 1] || '').split(/\s+/).filter(Boolean), ...words.slice(i + 2)], info);
        }
        assign(words[i]);
        const chdir = WRAPPER_CHDIR[name] && flagValue([words[i], words[i + 1]].slice(0, spec.values.includes(words[i]) ? 2 : 1), WRAPPER_CHDIR[name]);
        if (chdir) info.chdir.push(chdir);
        i += spec.values.includes(words[i]) ? 2 : 1;
      }
      i += spec.positional || 0;
      // `flock FILE -c 'git push'` gives the command to a shell.
      if (name === 'flock' && /^(-c|--command)$/.test(words[i] || '')) return ['sh', '-c', ...words.slice(i + 1)];
      continue;
    }
    break;
  }
  return words.slice(i);
}

// PowerShell runs a command in more places than the start of a statement: after an
// assignment (`$r = git push`, `[string]$r += …`), inside ( … ), $( … ), @( … ) and
// script blocks { … }, and after the call operators & and . (dot-source).
function psCommandWords(words) {
  let w = words;
  for (let guard = 0; guard < 8 && w.length; guard++) {
    const first = w[0];
    if (/^(\[[^\]]*\])*\$[\w:{}?.]+$/.test(first) && /^[-+*/%?]?=$/.test(w[1] || '')) { w = w.slice(2); continue; }
    const glued = /^(\[[^\]]*\])*\$[\w:{}?.]+?[-+*/%?]?=(.+)$/.exec(first);
    if (glued) { w = [glued[2], ...w.slice(1)]; continue; }
    if (first === '&' || first === '.') { w = w.slice(1); continue; }
    const open = /^[$@]?[({]+/.exec(first);
    if (open) {
      w = [first.slice(open[0].length), ...w.slice(1)].filter((x) => x !== '');
      // The group ends at the first ) or }: what follows (`.Length`) is not an argument.
      const j = w.findIndex((x) => /[)}]/.test(x));
      if (j !== -1) w = [...w.slice(0, j), w[j].replace(/[)}].*$/, '')].filter((x) => x !== '');
      continue;
    }
    break;
  }
  // `(git push).Length`: the tokenizer already dropped the leading (, so the group ends at
  // the first word with more ) or } than it opens.
  const unbalanced = (x) => (x.match(/[)}]/g) || []).length > (x.match(/[({]/g) || []).length;
  const j = w.findIndex(unbalanced);
  if (j !== -1) w = [...w.slice(0, j), w[j].replace(/[)}].*$/, '')].filter((x) => x !== '');
  return w;
}

// PowerShell runs commands inside any { … } block and ( … ) group, wherever it stands: `if`,
// `try`, `foreach`, `ForEach-Object`, `-ScriptBlock`, `[void](…)`, an argument. Put each
// bracket outside strings on its own line, so every command in it starts a segment.
// `${name}` is a variable, not a block. Returns null when there is nothing to open.
function openPsGroups(cmd) {
  let out = '';
  let opened = false;
  let i = 0;
  let start = 0; // where the current command begins in `out`
  try {
    for (; i < cmd.length; i++) {
      const c = cmd[i];
      let end = i;
      // `git -C $(…) push`: the brackets are an argument. They run first, so they go on a
      // line before the command, and a mark stays in their place.
      const paren = c === '$' && cmd[i + 1] === '(' ? i + 1 : c === '(' && /\s/.test(cmd[i - 1]) ? i : -1;
      if (paren !== -1 && /(?:^|[\s\\/&])(?:git|gh)(?:\.exe)?\s/i.test(out.slice(start))) {
        end = closingParen(cmd, paren - 1, true);
        const inner = cmd.slice(paren + 1, end);
        out = `${out.slice(0, start)}${openPsGroups(inner) ?? inner}\n${out.slice(start)}$(0)`;
        start = out.lastIndexOf('\n') + 1;
        opened = true;
        i = end;
        continue;
      }
      if (c === '`') end = i + 1;
      else if (psHereStringEnd(cmd, i) !== -1) end = psHereStringEnd(cmd, i) - 1;
      else if (c === "'") end = skipSingle(cmd, i);
      else if (c === '"') end = scanDouble(cmd, i, true).end;
      else if (c === '$' && cmd[i + 1] === '{') end = Math.max(i, cmd.indexOf('}', i));
      else if (c === '<' && cmd[i + 1] === '#') end = cmd.includes('#>', i) ? cmd.indexOf('#>', i) + 1 : cmd.length;
      else if (c === '#' && (i === 0 || /[\s;&|(){}]/.test(cmd[i - 1]))) end = cmd.includes('\n', i) ? cmd.indexOf('\n', i) - 1 : cmd.length;
      if (end === i && /[(){}]/.test(c)) { out += '\n'; start = out.length; opened = true; continue; }
      out += cmd.slice(i, end + 1);
      if (end === i && /[\n;|&]/.test(c)) start = out.length;
      i = end;
    }
  } catch (e) {
    if (!(e instanceof Unsure)) throw e;
    out += cmd.slice(i); // the ordinary reading already scans what it cannot parse
  }
  return opened ? out : null;
}

// The arguments of a PowerShell cmdlet: `-Name value`, `-Name:value` and abbreviated names,
// for the parameters in `names` (lower case); other -Words are switches. Array items written
// `'a', 'b'` stay one value. Returns the named values and the positional ones.
function psArgs(words, names) {
  const named = {};
  const positional = [];
  let i = 1;
  const value = () => {
    let v = words[i++] ?? '';
    while (i < words.length && (v.endsWith(',') || words[i].startsWith(','))) v += words[i++];
    return v;
  };
  while (i < words.length) {
    const p = /^-([A-Za-z]+)(?::([\s\S]*))?$/.exec(words[i]);
    if (!p) { positional.push(value()); continue; }
    i++;
    const given = p[1].toLowerCase();
    const name = names.includes(given) ? given : names.find((n) => n.startsWith(given));
    if (name) named[name] = p[2] ? p[2] : value();
  }
  return { named, positional };
}

// ---------- variables ----------

// A word that is one variable and nothing else: `$NAME` or `${NAME}`.
const VAR_WORD = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})$/;

// PowerShell names ignore case; the $ keeps them apart from Bash names in one map.
function varKey(name, ps) {
  return ps ? '$' + name.toLowerCase() : name;
}

// A value the guard cannot see, such as the output of $(…). `source` is the text it comes from.
class Hidden {
  constructor(source) { this.source = source; }
}

// Limits that keep a command with many values from taking longer than the hook may run: a hook
// that times out does not stop the command.
const MAX_VALUES = 32; // for one variable
const MAX_VALUE_LENGTH = 10000;
const MAX_TEXTS = 64; // readings of one segment
const MAX_STEPS = 10000; // segments and readings in the whole command
const MAX_LOOKUP_MS = 15000; // after this, git and gh are not called any more: the target is unknown
const MAX_MS = 20000; // for everything; the example settings give the hook 30 seconds

// Count one step. A command that takes too many fails the guard, which then asks (see main).
function step(ctx) {
  if (++ctx.steps.count > MAX_STEPS || ctx.elapsed() > MAX_MS) throw new Error('the command is too complex to follow');
}

// A variable keeps every value the command gives it, because the guard does not follow
// branches. Past the limit it also counts as hidden, and that value could be anything.
function setVar(vars, key, value) {
  const values = vars.get(key) || [];
  if (values.length > MAX_VALUES) return;
  let v = value;
  if (values.length === MAX_VALUES || String(v).length > MAX_VALUE_LENGTH) v = new Hidden('git or anything else');
  if (!(v instanceof Hidden) && values.some((old) => !(old instanceof Hidden) && String(old) === String(v))) return;
  values.push(v);
  vars.set(key, values);
}

function valuesOf(vars, name) {
  return [...(vars.get(varKey(name, false)) || []), ...(vars.get(varKey(name, true)) || [])];
}

function isUnknownVar(vars, word) {
  const m = VAR_WORD.exec(word || '');
  if (!m) return false;
  const values = valuesOf(vars, m[1] || m[2]);
  return !values.length || values.some((v) => v instanceof Hidden);
}

// Whether a word starts with a variable the guard cannot see: `$API/repos/…`.
function startsHidden(vars, word) {
  const m = /^\$\{?([A-Za-z_]\w*)/.exec(word);
  return Boolean(m) && isUnknownVar(vars, `$${m[1]}`);
}

// Whether the program held in an unknown variable may be git, by its name or by the text its
// value comes from: `$GIT push` and `G=$(command -v git)` do, `$DOCKER push` does not.
function mayBeGit(vars, word) {
  const m = VAR_WORD.exec(word);
  const sources = valuesOf(vars, m[1] || m[2]).filter((v) => v instanceof Hidden).map((v) => v.source);
  return /^g$|git/i.test(m[1] || m[2]) || sources.some((s) => /git/i.test(s));
}

// Replace the variables in a segment with `lookup(name)` (undefined leaves one as it is), the
// way the shell would: nothing inside single quotes; an unquoted Bash value splits into words;
// a PowerShell value stays one argument, an array one argument per item. Inserted text is
// escaped, so it is data and never opens a quote or a substitution.
function substituteVars(seg, ps, lookup) {
  const bare = (v) => (ps
    ? [].concat(v).map((x) => `'${x.replace(/'/g, "''")}'`).join(' ')
    : v.replace(/\s+/g, ' ').replace(/[^\w ./:=@%+,-]/g, '\\$&'));
  const inDouble = (v) => (ps
    ? [].concat(v).join(' ').replace(/["`]/g, '').replace(/\$/g, '`$')
    : v.replace(/["\\$`]/g, '\\$&'));
  let out = '';
  let double = false;
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i];
    const here = ps && !double ? psHereStringEnd(seg, i) : -1;
    if (here !== -1) {
      const text = seg.slice(i, here);
      out += seg[i + 1] === "'" ? text : text.replace(/\$(?:(\w+)|\{(\w+)\})/g, (all, a, b) => {
        const v = lookup(a || b);
        return v === undefined ? all : inDouble(v);
      });
      i = here - 1;
      continue;
    }
    if (c === (ps ? '`' : '\\')) { out += seg.slice(i, i + 2); i++; continue; }
    if (c === '"') { double = !double; out += c; continue; }
    if (c === "'" && !double) {
      const e = !ps && startsAnsiC(seg, i) ? skipAnsiC(seg, i - 1) : skipSingle(seg, i);
      out += seg.slice(i, e + 1);
      i = e;
      continue;
    }
    // PowerShell splatting: `git @args`.
    const m = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/.exec(seg.slice(i))
      || (ps && !double && /\s/.test(seg[i - 1] || '') && /^@([A-Za-z_]\w*)/.exec(seg.slice(i)));
    const v = m ? lookup(m[1] || m[2]) : undefined;
    if (v === undefined) { out += c; continue; }
    out += double ? inDouble(v) : bare(v);
    i += m[0].length - 1;
  }
  return out;
}

// The names of the variables a segment uses.
function varNames(seg, ps) {
  const names = new Set();
  try {
    substituteVars(seg, ps, (name) => { names.add(name); return undefined; });
  } catch (e) {
    if (!(e instanceof Unsure)) throw e;
  }
  return [...names];
}

// The other readings of a segment: with its known variables filled in, and with the default
// of each `${name:-default}`.
function expandVars(seg, ps, ctx) {
  const texts = new Set(fillVars(seg, ps, ctx));
  if (!ps) for (const text of [seg, ...texts]) texts.add(text.replace(/\$\{\w+:?[-=]([^{}$`'"]*)\}/g, '$1'));
  texts.delete(seg);
  return [...texts];
}

// The segment with its variables filled in, once for every combination of the values they may
// have. Past MAX_TEXTS combinations each value is still used once. Empty when it uses no
// variable whose value is known.
function fillVars(seg, ps, ctx) {
  if (!ctx.vars.size || !/[$@]/.test(seg)) return [];
  let picks = [new Map()];
  for (const name of varNames(seg, ps)) {
    const values = (ctx.vars.get(varKey(name, ps)) || []).filter((v) => !(v instanceof Hidden));
    if (!values.length) continue;
    const pick = (p, v) => new Map(p).set(name, v);
    picks = picks.length * values.length <= MAX_TEXTS
      ? picks.flatMap((p) => values.map((v) => pick(p, v)))
      : Array.from({ length: Math.max(picks.length, values.length) }, (_, n) => pick(picks[n % picks.length], values[n % values.length]));
  }
  const texts = new Set();
  if (!picks[0].size) return [];
  try {
    for (const p of picks) {
      step(ctx);
      const text = substituteVars(seg, ps, (name) => p.get(name));
      if (text !== seg) texts.add(text);
    }
  } catch (e) {
    if (!(e instanceof Unsure)) throw e;
  }
  return [...texts];
}

// Note the variables a Bash segment sets: `A=x`, `export A=x`, `for A in x y`. In
// `A=x command` the variable belongs to that command only.
function recordBashVars(seg, texts, vars) {
  for (const text of [seg, ...texts]) {
    let words = tokenize(text, false);
    while (words.length && KEYWORDS.has(words[0])) words = words.slice(1);
    if (words[0] === 'for' && words[2] === 'in') {
      for (const item of words.slice(3)) setVar(vars, words[1], item);
      continue;
    }
    if (/^(export|local|declare|typeset|readonly)$/.test(words[0] || '')) words = words.slice(1).filter((w) => !/^[-+]/.test(w));
    const set = words.map((w) => /^([A-Za-z_]\w*)(\+?)=([\s\S]*)$/.exec(w));
    if (!set.length || !set[0]) continue;
    const hidden = executableText(text, false).subst;
    if (hidden) { setVar(vars, set[0][1], new Hidden(text)); continue; }
    if (!set.every(Boolean)) continue;
    for (const [, name, plus, value] of set) {
      const before = plus ? (vars.get(name) || []).filter((v) => typeof v === 'string') : [];
      for (const b of before.length ? before : ['']) setVar(vars, name, b + value);
    }
  }
}

// Note the variable a PowerShell segment sets. Only string literals and arrays of them have a
// known value; a variable inside a string stays in it as written. `opened` is the reading with the groups opened, where the right-hand side may
// have lost its brackets, so only a literal counts there.
function recordPsVars(seg, ctx, opened) {
  const { vars } = ctx;
  const m = /^(?:\[[^\]]*\]\s*)*\$(?:(?:script|global|local|private):)?(\w+)\s*(\+?)=\s*([\s\S]+)$/i.exec(seg);
  if (!m) return;
  const key = varKey(m[1], true);
  for (const right of [m[3], ...expandVars(m[3], true, ctx)]) {
    const inner = /^@?\(([\s\S]*)\)$/.exec(right);
    const text = (inner ? inner[1] : right).trim();
    const items = [];
    const rest = text.replace(/\s*(@'[ \t]*\r?\n[\s\S]*?\n'@|@"[ \t]*\r?\n[\s\S]*?\n"@|'(?:[^']|'')*'|"(?:`[\s\S]|[^"`])*")\s*(,|$)/g, (all, item) => { items.push(item); return ''; });
    const literal = items.length && !rest && !items.some((x) => /^@?"/.test(x) && /(^|[^`])\$\(/.test(x));
    if (!literal) { if (!opened) setVar(vars, key, new Hidden(right)); continue; }
    const values = items.map((x) => tokenize(`x ${x}`, true)[1] || '');
    const value = values.length === 1 ? values[0] : values;
    const before = m[2] ? (vars.get(key) || []).filter((v) => typeof v === 'string') : [];
    if (before.length && typeof value === 'string') for (const b of before) setVar(vars, key, b + value);
    else setVar(vars, key, value);
  }
}

function baseName(w) {
  return path.basename(String(w).replace(/\\/g, '/')).toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');
}

function resolveDir(cwd, p, home) {
  if (!p || p === '~') return home || cwd;
  let q = p;
  if (q.startsWith('~/') || q.startsWith('~\\')) q = path.join(home || '', q.slice(2));
  if (process.platform === 'win32' && /^\/[a-zA-Z](\/|$)/.test(q)) q = q[1] + ':\\' + q.slice(3); // Git Bash /d/x
  return path.resolve(cwd, q);
}

// ---------- git / GitHub lookups ----------

function makeCtx(deps) {
  const cache = new Map();
  const now = deps.now || Date.now;
  const start = now();
  const elapsed = () => now() - start;
  const run = (cmd, args) => (elapsed() > MAX_LOOKUP_MS ? null : deps.run(cmd, args));
  const ctx = {
    home: deps.home,
    // Files this command writes before it may run them: resolved path -> { text, known }.
    written: new Map(),
    // Variables this command sets: name -> every value it may have.
    vars: new Map(),
    // GIT_DIR and GH_REPO given to one command (`GIT_DIR=x git push`): the value is certain.
    env: {},
    // The values this command exports for them: [name, value]. Whether one still holds at a
    // later command is not certain, so it is checked next to the repository found without it.
    exported: [],
    steps: { count: 0 },
    elapsed,
    // The whole command, for the values that are read out of context.
    command: '',
    git(dir, args) {
      const r = run('git', ['-C', dir, ...args]);
      return r && r.code === 0 ? String(r.stdout).trim() : null;
    },
    visibility(slug) {
      const key = slug.toLowerCase();
      if (cache.has(key)) return cache.get(key);
      let v = null;
      const r = run('gh', ['repo', 'view', slug, '--json', 'visibility']);
      if (r && r.code === 0) {
        try { v = String(JSON.parse(r.stdout).visibility || '').toUpperCase() || null; } catch { v = null; }
      }
      cache.set(key, v);
      return v;
    },
  };
  return ctx;
}

function githubSlug(url) {
  const m = /github\.com(?::\d+(?=\/))?[:/]+([^/\s:]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(String(url || '').trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

function looksLikeUrl(s) {
  return /^(https?|ssh|git|file):\/\//i.test(s) || /^[^/\s]+@[^:\s]+:/.test(s);
}

function looksLikePath(s) {
  return /^(\.{1,2}[\\/]|[\\/]|[a-zA-Z]:[\\/])/.test(s);
}

// Where git looks for the repository: GIT_DIR (or --git-dir) wins over the directory.
function repoDir(ctx, dir, gitDir = ctx.env.GIT_DIR) {
  if (!gitDir) return dir;
  const at = resolveDir(dir, gitDir, ctx.home);
  return path.basename(at) === '.git' ? path.dirname(at) : at;
}

function remoteUrl(ctx, dir, name) {
  return ctx.git(dir, ['remote', 'get-url', '--push', name]);
}

function defaultPushRemote(ctx, dir) {
  const branch = ctx.git(dir, ['symbolic-ref', '--short', 'HEAD']);
  if (branch) {
    const pr = ctx.git(dir, ['config', '--get', `branch.${branch}.pushRemote`]);
    if (pr) return pr;
  }
  const pd = ctx.git(dir, ['config', '--get', 'remote.pushDefault']);
  if (pd) return pd;
  if (branch) {
    const br = ctx.git(dir, ['config', '--get', `branch.${branch}.remote`]);
    if (br && br !== '.') return br;
  }
  return 'origin';
}

// Decide for one GitHub repository slug that a change would touch.
function checkSlug(ctx, slug, what) {
  const v = ctx.visibility(slug);
  if (v === 'PRIVATE' || v === 'INTERNAL') return null;
  if (v === 'PUBLIC') return { decision: 'ask', reason: `${what} (${slug}, public repository)` };
  return { decision: 'ask', reason: `${what} (${slug}; visibility could not be verified)` };
}

// ---------- per-command handlers ----------

// `git subtree push` takes the repository and the ref as `git push` does; its options may stand
// before the verb. Returns those arguments, or null for another subtree command.
const SUBTREE_VALUE_OPTIONS = new Set(['-P', '--prefix', '-b', '--branch', '-m', '--message', '--annotate', '--onto']);
function subtreePushArgs(args) {
  const rest = [];
  for (let j = 0; j < args.length; j++) {
    if (SUBTREE_VALUE_OPTIONS.has(args[j])) j++;
    else if (!args[j].startsWith('-')) rest.push(args[j]);
  }
  return rest[0] === 'push' ? rest.slice(1) : null;
}

// Whether an address that names no GitHub repository may still be one, because the shell
// fills in a part of it: `https://github.com/you/$(basename "$PWD").git`.
function mayBeGithub(url) {
  const bare = url.replace(/\$\([^)]*\)|`[^`]*`/g, '$X');
  if (!bare.includes('$')) return false;
  const host = /^\w+:\/\/(?:[^/]*@)?([^/:]*)/.exec(bare);
  return /github\.com/i.test(bare) || Boolean(host && host[1].includes('$'));
}

function handleGit(words, cwd, ctx, depth = 0) {
  let i = 1;
  let dir = cwd;
  let gitDir = ctx.env.GIT_DIR;
  const aliases = new Map();
  while (i < words.length && words[i].startsWith('-')) {
    const w = words[i];
    if (w === '-C') { dir = resolveDir(dir, words[i + 1], ctx.home); i += 2; continue; }
    if (w === '-c') {
      const m = /^alias\.([^=]+)=(.*)$/is.exec(words[i + 1] || '');
      if (m) aliases.set(m[1].toLowerCase(), m[2]);
      i += 2;
      continue;
    }
    if (w === '--git-dir') { gitDir = words[i + 1]; i += 2; continue; }
    if (w.startsWith('--git-dir=')) gitDir = w.slice(10);
    if (w === '--work-tree' || w === '--namespace') { i += 2; continue; }
    i++;
  }
  // `git -c alias.x='!git push' x`: an alias given on the command line. A value that starts
  // with ! is a shell command; any other value stands for a git subcommand and its arguments.
  const alias = words[i] === undefined ? undefined : aliases.get(words[i].toLowerCase());
  if (alias !== undefined && depth < 3) {
    const rest = words.slice(i + 1);
    const inner = { ...ctx, env: { ...ctx.env, GIT_DIR: gitDir } };
    if (alias.startsWith('!')) return analyzeCommand([alias.slice(1), ...rest].join(' '), dir, inner, false, depth + 1);
    return handleGit(['git', ...alias.split(/\s+/).filter(Boolean), ...rest], dir, inner, depth + 1);
  }
  const args = words[i] === 'push' ? words.slice(i + 1)
    : words[i] === 'subtree' ? subtreePushArgs(words.slice(i + 1)) : null;
  if (!args) return [];
  const positionals = [];
  let repoOpt = null;
  for (let j = 0; j < args.length; j++) {
    const a = args[j];
    if (a === '--') { positionals.push(...args.slice(j + 1)); break; }
    if (a.startsWith('--repo=')) { repoOpt = a.slice(7); continue; }
    if (a === '--repo') { repoOpt = args[++j]; continue; }
    if (['-o', '--push-option', '--receive-pack', '--exec'].includes(a)) { j++; continue; }
    if (a.startsWith('-')) continue;
    positionals.push(a);
  }
  const target = repoOpt || positionals[0];
  let url;
  if (target && (looksLikeUrl(target) || looksLikePath(target))) url = target;
  else {
    const repo = repoDir(ctx, dir, gitDir);
    url = remoteUrl(ctx, repo, target || defaultPushRemote(ctx, repo));
  }
  if (!url) return [{ decision: 'ask', reason: 'git push: could not determine the target repository' }];
  const slug = githubSlug(url);
  if (!slug && mayBeGithub(url)) return [{ decision: 'ask', reason: 'git push: the address is only known when the command runs' }];
  if (!slug) return []; // not GitHub (local path, GitLab, ...)
  const r = checkSlug(ctx, slug, 'git push');
  return r ? [r] : [];
}

// A boolean flag as gh (pflag) reads it: true, false, or null when absent. The last
// occurrence wins. pflag accepts 1/t/T/true/TRUE/True and 0/f/F/false/FALSE/False;
// any other value makes gh fail, and the guard counts it as true to stay on the safe side.
const PFLAG_FALSE = new Set(['0', 'f', 'F', 'false', 'FALSE', 'False']);
function boolFlag(args, name) {
  let value = null;
  for (const a of args) {
    if (a === name) value = true;
    else if (a.startsWith(name + '=')) value = !PFLAG_FALSE.has(a.slice(name.length + 1));
  }
  return value;
}

// The value of a flag as gh reads it: the last occurrence wins, and both
// `--flag=v` and the short forms `-Rv` / `-R=v` are accepted.
function flagValue(args, names) {
  let value;
  for (let j = 0; j < args.length; j++) {
    for (const n of names) {
      if (args[j] === n) { value = args[j + 1]; break; }
      if (n.startsWith('--') && args[j].startsWith(n + '=')) { value = args[j].slice(n.length + 1); break; }
      if (!n.startsWith('--') && args[j].startsWith(n) && args[j].length > n.length) {
        value = args[j].slice(n.length).replace(/^=/, '');
        break;
      }
    }
  }
  return value;
}

// The command as seen without the exported GIT_DIR and GH_REPO values, and with each of them.
function withExported(ctx) {
  return [ctx, ...ctx.exported.filter(([name]) => !(name in ctx.env)).map(([name, value]) => ({ ...ctx, env: { ...ctx.env, [name]: value } }))];
}

// The repositories a gh command without --repo may touch: GH_REPO, or the remotes here.
// `gh repo` commands do not read GH_REPO.
function cwdSlugs(ctx, cwd, withUpstream, readsGhRepo = true) {
  if (readsGhRepo && ctx.env.GH_REPO) return [repoSlug(ctx.env.GH_REPO)];
  const dir = repoDir(ctx, cwd);
  const slugs = [];
  const origin = githubSlug(remoteUrl(ctx, dir, 'origin'));
  if (origin) slugs.push(origin);
  if (withUpstream) {
    const remotes = (ctx.git(dir, ['remote']) || '').split(/\s+/).filter(Boolean);
    if (remotes.includes('upstream')) {
      const up = githubSlug(remoteUrl(ctx, dir, 'upstream'));
      if (up) slugs.push(up);
    }
  }
  return slugs;
}

// Flags of `gh repo edit` that take the next word as their value (from `gh repo edit --help`).
// Boolean flags take their value only as `--flag=false`, so they never consume a word.
const GH_REPO_EDIT_VALUE_FLAGS = [
  '--add-topic', '--default-branch', '-d', '--description', '-h', '--homepage',
  '--remove-topic', '--squash-merge-commit-message', '--visibility',
];

// The first positional argument, skipping flags and the values of the given flags.
function repoPositional(args, valueFlags) {
  for (let j = 0; j < args.length; j++) {
    const a = args[j];
    if (a === '--') return args[j + 1] || null;
    if (valueFlags.includes(a)) { j++; continue; }
    if (a.startsWith('-')) continue;
    return a;
  }
  return null;
}

// gh accepts OWNER/REPO, HOST/OWNER/REPO or a URL; visibility is looked up as OWNER/REPO.
function repoSlug(s) {
  if (looksLikeUrl(s)) return githubSlug(s) || s;
  const parts = s.split('/');
  return parts.length === 3 ? `${parts[1]}/${parts[2]}` : s;
}

const GH_READ = {
  pr: ['list', 'view', 'status', 'checkout', 'diff', 'checks'],
  issue: ['list', 'view', 'status'],
  release: ['list', 'view', 'download'],
  workflow: ['list', 'view'],
  run: ['list', 'view', 'watch', 'download'],
  label: ['list'],
};

function handleGh(words, cwd, ctx) {
  const args = words.slice(1);
  const group = args[0];
  const action = args[1];
  const rest = args.slice(2);
  if (group === 'repo') {
    if (action === 'create') {
      return boolFlag(rest, '--public') ? [{ decision: 'deny', reason: DENY_PUBLIC }] : [];
    }
    if (action === 'sync') {
      // Without a destination, sync updates the local clone and nothing on GitHub.
      const dest = repoPositional(rest, ['--source', '-s', '--branch', '-b']);
      const r = dest && checkSlug(ctx, repoSlug(dest), 'gh repo sync');
      return r ? [r] : [];
    }
    // `gh repo rename <new-name>`: the positional is the new name, the target is --repo/-R.
    // edit, archive, unarchive and delete take the repository as their positional.
    const target = action === 'rename'
      ? flagValue(rest, ['--repo', '-R']) || null
      : repoPositional(rest, action === 'edit' ? GH_REPO_EDIT_VALUE_FLAGS : []);
    const slugs = target ? [repoSlug(target)] : cwdSlugs(ctx, cwd, false, false);
    if (action === 'edit') {
      const vis = flagValue(rest, ['--visibility']);
      if (vis && vis.toLowerCase() === 'public') return [{ decision: 'deny', reason: DENY_PUBLIC }];
      // A variable, substitution, brace expansion or expression could become "public".
      if (vis && !/^(private|internal)$/i.test(vis)) return [{ decision: 'ask', reason: `gh repo edit: the visibility value ${vis} is not a plain word` }];
      if (!slugs.length) return [{ decision: 'ask', reason: 'gh repo edit: could not determine the target repository' }];
      return slugs.map((s) => checkSlug(ctx, s, 'gh repo edit')).filter(Boolean);
    }
    if (action === 'delete') return [{ decision: 'ask', reason: `gh repo delete${target ? ' ' + target : ''}: deletes the repository` }];
    if (action === 'fork') return [{ decision: 'ask', reason: 'gh repo fork: creates a public fork' }];
    if (['rename', 'archive', 'unarchive'].includes(action)) {
      if (!slugs.length) return [{ decision: 'ask', reason: `gh repo ${action}: could not determine the target repository` }];
      return slugs.map((s) => checkSlug(ctx, s, `gh repo ${action}`)).filter(Boolean);
    }
    return [];
  }
  if (Object.hasOwn(GH_READ, group || '')) {
    if (!action || GH_READ[group].includes(action)) return [];
    const explicit = flagValue(rest, ['--repo', '-R']);
    const slugs = explicit ? [explicit] : cwdSlugs(ctx, cwd, true);
    const what = `gh ${group} ${action}`;
    if (!slugs.length) return [{ decision: 'ask', reason: `${what}: could not determine the target repository` }];
    return slugs.map((s) => checkSlug(ctx, s, what)).filter(Boolean);
  }
  if (group === 'gist') {
    if (['create', 'edit', 'delete', 'rename'].includes(action)) return [{ decision: 'ask', reason: `gh gist ${action}: a gist lives at a public link` }];
    return [];
  }
  if (group === 'alias') return handleGhAlias(action, rest);
  if (group === 'api') return handleApi(args.slice(1), ctx);
  return [];
}

// `gh alias set NAME EXPANSION`: the expansion is a gh command without the gh, or a shell
// command (`!…`, --shell). The alias can be used later, in any directory, so what it runs is
// judged here, without looking up a repository.
function handleGhAlias(action, rest) {
  if (action === 'import') return [{ decision: 'ask', reason: 'gh alias import: the guard cannot see the aliases in the file' }];
  if (action !== 'set') return [];
  const expansion = rest.filter((w) => w === '-' || !w.startsWith('-'))[1];
  if (expansion === '-') return [{ decision: 'ask', reason: 'gh alias set: the guard cannot see the alias it reads from stdin' }];
  return expansion ? scanText(`gh ${expansion}\n${expansion.replace(/^!/, '')}`) : [];
}

function handleApi(a, ctx) {
  let endpoint = null;
  let method = null;
  let hasFields = false;
  let hasInput = false;
  const fieldValues = [];
  // -F/--field reads a value from a file with @file (or stdin with @-); -f/--raw-field does not.
  const typed = [];
  for (let j = 0; j < a.length; j++) {
    const w = a[j];
    if (w === '-X' || w === '--method') { method = a[++j]; continue; }
    if (/^-X./.test(w)) { method = w.slice(2).replace(/^=/, ''); continue; }
    if (w.startsWith('--method=')) { method = w.slice(9); continue; }
    if (['-f', '-F', '--field', '--raw-field'].includes(w)) {
      hasFields = true;
      fieldValues.push(a[++j] || '');
      if (w === '-F' || w === '--field') typed.push(a[j] || '');
      continue;
    }
    if (/^-[fF]./.test(w)) {
      hasFields = true;
      fieldValues.push(w.slice(2).replace(/^=/, ''));
      if (w[1] === 'F') typed.push(w.slice(2).replace(/^=/, ''));
      continue;
    }
    if (/^--(raw-)?field=/.test(w)) {
      hasFields = true;
      fieldValues.push(w.split('=').slice(1).join('='));
      if (w.startsWith('--field=')) typed.push(w.split('=').slice(1).join('='));
      continue;
    }
    if (w === '--input') { hasFields = true; hasInput = true; j++; continue; }
    if (w.startsWith('--input=')) { hasFields = true; hasInput = true; continue; }
    if (['-H', '--header', '-q', '--jq', '-t', '--template', '--cache', '-p', '--preview', '--hostname'].includes(w)) { j++; continue; }
    if (w.startsWith('-')) continue;
    if (!endpoint) endpoint = w;
  }
  const fields = fieldValues.join(' ');
  if (endpoint === 'graphql') {
    // The guard cannot see a query that comes from a file or stdin, so it may be a mutation.
    if (hasInput || typed.some((v) => /^[^=]*=@/.test(v))) {
      return [{ decision: 'ask', reason: 'gh api graphql: the query comes from a file or stdin, so it may change GitHub' }];
    }
    const query = fieldValues.find((v) => v.startsWith('query='))?.slice(6) || '';
    if (/^(\$\(|`)/.test(query) || isUnknownVar(ctx.vars, query)) {
      return [{ decision: 'ask', reason: 'gh api graphql: the query is held in a variable or a substitution, so it may change GitHub' }];
    }
    if (/\bmutation\b/i.test(fields)) {
      if (/visibility\s*:\s*PUBLIC/i.test(fields)) return [{ decision: 'deny', reason: DENY_PUBLIC }];
      return [{ decision: 'ask', reason: 'gh api graphql: a mutation that changes GitHub' }];
    }
    return [];
  }
  const m = String(method || (hasFields ? 'POST' : 'GET')).toUpperCase();
  if (m === 'GET' || m === 'HEAD') return [];
  if (/visibility\s*=\s*public/i.test(fields) || /private\s*=\s*false/i.test(fields)) return [{ decision: 'deny', reason: DENY_PUBLIC }];
  return [{ decision: 'ask', reason: `gh api ${m} ${endpoint || ''}`.trim() + ': writes to GitHub' }];
}

const PS_WEB = new Set(['invoke-webrequest', 'invoke-restmethod', 'iwr', 'irm']);

// A request body that makes a repository public (REST JSON, httpie's `private:=false`, or a
// GraphQL mutation).
const PUBLIC_BODY = [/"?visibility"?\s*:?[:=]\s*"?public/i, /"?private"?\s*:?[:=]\s*\$?false/i];

// curl's short options that take a value, in the same word (`-XPATCH`) or the next one.
const CURL_VALUE_OPTIONS = 'AbcCdDeEFHKmoPQrtTuUwxXyYz';

// Read the method curl uses: short options may be clustered (`-sd DATA`, `-sXPATCH`).
function curlMethod(words) {
  let method = null;
  let data = false;
  let query = false; // -G sends the data in the URL
  for (let j = 1; j < words.length; j++) {
    const w = words[j];
    if (w === '--request') { method = words[++j]; continue; }
    if (/^--request=/.test(w)) { method = w.slice(10); continue; }
    if (/^--(data|json|form|upload-file)/.test(w)) { data = true; continue; }
    if (w === '--get') { query = true; continue; }
    if (!/^-[^-]/.test(w)) continue;
    for (let i = 1; i < w.length; i++) {
      if (w[i] === 'G') query = true;
      if (!CURL_VALUE_OPTIONS.includes(w[i])) continue;
      const value = i + 1 < w.length ? w.slice(i + 1) : words[++j];
      if (w[i] === 'X') method = value;
      else if ('dFT'.includes(w[i])) data = true;
      break;
    }
  }
  return method || (data && !query ? 'POST' : 'GET');
}

const HTTPIE_VALUE_OPTIONS = new Set([
  '-a', '--auth', '-A', '--auth-type', '-o', '--output', '-p', '--print', '-s', '--style', '--session',
  '--session-read-only', '--timeout', '--verify', '--proxy', '--cert', '--cert-key', '--pretty', '--boundary',
]);

// httpie: `http [METHOD] URL [ITEM…]`. Without a method, a data item (`a=b`, `a:=1`, `a@file`)
// makes it a POST; `a==b` is a query parameter and `A:b` a header.
function httpieMethod(words) {
  const args = [];
  let data = false;
  for (let j = 1; j < words.length; j++) {
    if (HTTPIE_VALUE_OPTIONS.has(words[j])) { j++; continue; }
    if (words[j].startsWith('--raw')) data = true;
    if (!words[j].startsWith('-')) args.push(words[j]);
  }
  if (args.length > 1 && /^[A-Za-z]+$/.test(args[0])) return args[0];
  return data || args.slice(1).some((w) => /^[^=:@\s]+(:=|=(?!=)|@)/.test(w)) ? 'POST' : 'GET';
}

// In Windows PowerShell curl and wget are aliases of Invoke-WebRequest and take its parameters.
const PS_WEB_PARAM = /^-(met\w*|custommethod|bod\w*|inf\w*|uri)(:|$)/i;

// Read the method of wget and of PowerShell's web cmdlets.
function webMethod(words, psCmdlet) {
  let method = null;
  let data = false;
  for (let j = 1; j < words.length; j++) {
    const w = words[j];
    if (psCmdlet) {
      // PowerShell: any unambiguous prefix (-Meth), and -Param:value.
      const p = /^-([A-Za-z]+)(?::(.*))?$/.exec(w);
      if (p && p[1].length >= 2 && ['method', 'custommethod'].some((n) => n.startsWith(p[1].toLowerCase()))) {
        method = p[2] !== undefined ? p[2] : words[++j];
        continue;
      }
      if (p && p[1].length >= 2 && ['body', 'infile'].some((n) => n.startsWith(p[1].toLowerCase()))) { data = true; continue; }
    }
    if (/^--method=/i.test(w)) { method = w.slice(9); continue; }
    if (/^--(post|body)-(data|file)/i.test(w)) data = true;
  }
  return method || (data ? 'POST' : 'GET');
}

function handleHttp(words, ctx) {
  const tool = baseName(words[0]);
  const psCmdlet = PS_WEB.has(tool) || (/^(curl|wget)$/.test(tool) && words.some((w) => PS_WEB_PARAM.test(w)));
  // `Invoke-RestMethod @params`: look for the parameters in the whole command.
  if (psCmdlet && words.some((w) => /^@[A-Za-z_]\w*$/.test(w)) && /(api|uploads)\.github\.com/i.test(ctx.command)
    && /method['"]?[\s:=]+['"]?(post|patch|put|delete|\$)/i.test(ctx.command)) {
    const onlyGithub = (ctx.command.match(/https?:\/\/[^/\s'"]+/gi) || []).every((u) => /github\.com$/i.test(u));
    if (onlyGithub && PUBLIC_BODY.some((re) => re.test(ctx.command))) return [{ decision: 'deny', reason: DENY_PUBLIC }];
    return [{ decision: 'ask', reason: `${tool}: writes to the GitHub API` }];
  }
  const joined = words.join(' ');
  const github = /(api|uploads)\.github\.com/i.test(joined);
  // The URL may be held in a variable the guard cannot see.
  const hidden = !github && !words.some((w) => /^https?:\/\//i.test(w)) && words.slice(1).some((w) => startsHidden(ctx.vars, w));
  if (!github && !hidden) return [];
  const method = tool === 'curl' && !psCmdlet ? curlMethod(words)
    : /^https?$/.test(tool) ? httpieMethod(words) : webMethod(words, psCmdlet);
  const m = String(method).toUpperCase();
  if (m === 'GET' || m === 'HEAD') return [];
  const makesPublic = PUBLIC_BODY.some((re) => re.test(joined));
  if (github && makesPublic) return [{ decision: 'deny', reason: DENY_PUBLIC }];
  if (github) return [{ decision: 'ask', reason: `${tool} ${m}: writes to the GitHub API` }];
  // Many APIs take a URL from a variable; ask only when this one looks like GitHub's.
  if (makesPublic || words.some((w) => /^\$\{?\w*(github|gh_)|^\$.*\/(repos|gists)(\/|\?|$)/i.test(w))) {
    return [{ decision: 'ask', reason: `${tool} ${m}: the URL is held in a variable and may be the GitHub API` }];
  }
  return [];
}

// Pattern scan for commands we cannot parse (command substitution, eval, Code Mode).
function scanText(source) {
  const text = source.replace(/\\\r?\n/g, ' '); // line continuations
  const out = [];
  if (/\bgh\s+repo\s+(edit|create)\b[^\n]*(--visibility[= ]+public|--public)/i.test(text)) out.push({ decision: 'deny', reason: DENY_PUBLIC });
  if (/\bgit\b[^\n]*\bpush\b/i.test(text)) out.push({ decision: 'ask', reason: 'the command contains a git push whose target could not be resolved' });
  if (/\bgh\s+(pr|issue|release|gist)\s+(create|comment|edit|merge|close|reopen|review|delete|upload|ready|lock)\b/i.test(text)) out.push({ decision: 'ask', reason: 'the command contains a gh command that writes to GitHub' });
  if (/\bgh\s+repo\s+(edit|delete|fork|rename|archive)\b/i.test(text)) out.push({ decision: 'ask', reason: 'the command contains a gh command that changes repository settings' });
  if (/\bgh\s+api\b[^\n]*(\s-X\s*(POST|PATCH|PUT|DELETE)|--method[= ](POST|PATCH|PUT|DELETE)|\s-[fF]\s|--field|--input)/i.test(text)) out.push({ decision: 'ask', reason: 'the command writes to the GitHub API' });
  if (/(api|uploads)\.github\.com/i.test(text) && /(-X\s*(POST|PATCH|PUT|DELETE)|method\s*[:=]?\s*['"]?(POST|PATCH|PUT|DELETE)|--data|\s-d\s)/i.test(text)) out.push({ decision: 'ask', reason: 'the command writes to the GitHub API' });
  return out;
}

// Programs that print the files they are given.
const FILE_READERS = new Set(['cat', 'get-content', 'gc', 'type']);

// PowerShell cmdlets that write a file, with the parameters their positional arguments bind to.
const PS_WRITERS = {
  'set-content': ['path', 'value'],
  sc: ['path', 'value'],
  'add-content': ['path', 'value'],
  ac: ['path', 'value'],
  'out-file': ['filepath'],
  'new-item': ['path'],
  ni: ['path'],
  'tee-object': ['filepath'],
};
const PS_WRITER_PARAMS = [
  'path', 'literalpath', 'filepath', 'value', 'inputobject', 'encoding', 'width', 'stream', 'filter',
  'include', 'exclude', 'credential', 'delimiter', 'itemtype', 'name', 'variable',
];

// Programs that only copy a heredoc to a file or to stdout.
const PASSTHROUGH = new Set(['cat', 'tee']);

// Which program ends up reading the heredoc of segment k: follow cat/tee through pipes.
// null means the body is only written to a file or printed.
// `direct` is true when the body reaches the reader unchanged (straight, or through a plain
// `cat`) and the reader's output does not feed another program.
function heredocReader(segs, k) {
  let plain = true;
  for (let j = k; j < segs.length; j++) {
    const words = stripPrefixes(tokenize(segs[j].text, false));
    const name = baseName(words[0] || '');
    if (!PASSTHROUGH.has(name)) {
      // git's output written to a file can be run later, like a pipe into sh.
      const toFile = /(^|[^0-9])>|(^|\s)1>|&>/.test(segs[j].text.replace(/2>&1/g, ''));
      return { name, words, direct: plain && segs[j].sep !== '|' && !toFile };
    }
    if (name !== 'cat' || words.length > 1) plain = false;
    if (segs[j].sep !== '|') return null;
  }
  return null;
}

// The git subcommand and its arguments, past global options such as -C <dir>.
function gitSubcommand(words) {
  let i = 1;
  while (i < words.length && words[i].startsWith('-')) {
    i += ['-C', '-c', '--git-dir', '--work-tree', '--namespace'].includes(words[i]) ? 2 : 1;
  }
  return { sub: words[i], args: words.slice(i + 1) };
}

// `git commit -F -` and `git tag -F -` read a message from stdin: text, never run.
function readsMessageFromStdin(words) {
  const { sub, args } = gitSubcommand(words);
  if (sub !== 'commit' && sub !== 'tag') return false;
  return flagValue(args, ['--file', '-F']) === '-';
}

function analyzeHeredocs(segs, k, dir, ctx, depth) {
  const results = [];
  const reader = heredocReader(segs, k);
  for (const doc of segs[k].heredocs) {
    // An unquoted heredoc expands $(...) and `...` before any program sees it.
    if (!doc.quoted) {
      const subs = substitutions(doc.body);
      if (subs.length) results.push(...scanText(subs.join('\n')));
    }
    if (!reader) continue;
    // A request body read from the heredoc (`gh api --input -`, `-F query=@-`, curl -d @-).
    if ((reader.name === 'gh' || HTTP.has(reader.name)) && PUBLIC_BODY.some((re) => re.test(doc.body))) {
      results.push({ decision: 'deny', reason: DENY_PUBLIC });
    }
    if (reader.name === 'git' && reader.direct && readsMessageFromStdin(reader.words)) continue;
    const name = reader.name;
    if (SHELLS.has(name) && name !== 'cmd' && depth < 3) {
      results.push(...analyzeCommand(doc.body, dir, ctx, /^(pwsh|powershell)$/.test(name), depth + 1));
    } else {
      results.push(...scanText(doc.body));
    }
  }
  return results;
}

// Write words back as one Bash command in which each stays a single word.
function quoteWords(words) {
  return words.map((w) => `'${w.replace(/'/g, "'\\''")}'`).join(' ');
}

// `find … -exec CMD ;` runs CMD, `-execdir` in the directory of each file it finds, which the
// guard does not know.
function handleFind(words, dir, ctx, depth) {
  const results = [];
  for (let j = 1; j < words.length; j++) {
    const m = /^-(?:exec|ok)(dir)?$/.exec(words[j]);
    if (!m) continue;
    let end = j + 1;
    while (end < words.length && words[end] !== ';' && words[end] !== '+') end++;
    results.push(...analyzeCommand(quoteWords(words.slice(j + 1, end)), m[1] ? unknownDir(dir) : dir, ctx, false, depth + 1));
    j = end;
  }
  return results;
}

// `wsl [options] COMMAND` runs a command in Linux, starting in the current directory. An option
// not listed here manages WSL itself (`--list`, `--shutdown`) and runs nothing.
const WSL_VALUE_OPTIONS = new Set(['-d', '--distribution', '-u', '--user', '--shell-type', '--distribution-id']);
function handleWsl(words, cwd, ctx, depth) {
  let dir = cwd;
  let j = 1;
  for (; j < words.length; j++) {
    const w = words[j];
    if (w === '--cd') {
      const to = words[++j] || '';
      dir = resolveDir(dir, to.replace(/^\/mnt\/([a-z])(?=\/|$)/, '$1:'), ctx.home);
    } else if (WSL_VALUE_OPTIONS.has(w.split('=')[0])) { if (!w.includes('=')) j++; }
    else if (w === '--' || w === '-e' || w === '--exec') { j++; break; }
    else if (w !== '--system' && w !== '~') break;
  }
  if (j >= words.length || words[j].startsWith('-')) return [];
  // Linux's shell reads the command, so `wsl "git push"` runs git.
  return analyzeCommand(`${words[j]} ${quoteWords(words.slice(j + 1))}`, dir, ctx, false, depth + 1);
}

// `Start-Process FILE -ArgumentList …` runs FILE with those arguments.
const START_PROCESS = new Set(['start-process', 'saps', 'start']);
const START_PROCESS_PARAMS = [
  'filepath', 'argumentlist', 'args', 'pspath', 'path', 'workingdirectory', 'windowstyle', 'verb', 'credential',
  'redirectstandardinput', 'redirectstandardoutput', 'redirectstandarderror', 'environment',
];
function handleStartProcess(words, dir, ctx, depth) {
  const { named, positional } = psArgs(words, START_PROCESS_PARAMS);
  const file = named.filepath ?? named.path ?? named.pspath ?? positional.shift();
  if (!file) return [];
  const list = (named.argumentlist ?? named.args ?? positional.shift() ?? '').replace(/^@?\(|\)$/g, '');
  const cwd = named.workingdirectory === undefined ? dir : resolveDir(dir, named.workingdirectory, ctx.home);
  return analyzeCommand(`${file} ${list.replace(/,/g, ' ')}`, cwd, ctx, true, depth + 1);
}

// PowerShell's eval.
const EXPRESSION_RUNNERS = new Set(['iex', 'invoke-expression']);

// Flags that hand a shell a command string. sh-family shells accept -c inside a cluster
// (bash -lc). PowerShell accepts any unambiguous prefix of a parameter name.
const SH_COMMAND = /^-[A-Za-z]*c[A-Za-z]*$/;
// -Command or -CommandWithArgs (-cwa), by any prefix pwsh and Windows PowerShell accept,
// written with - or /.
function isPsCommandFlag(w) {
  const p = /^[-/]([A-Za-z]+)$/.exec(w);
  if (!p) return false;
  const n = p[1].toLowerCase();
  return n === 'c' || n === 'co' || n === 'cwa' || (n.length >= 3 && 'commandwithargs'.startsWith(n));
}
// Windows PowerShell parameters that take a value; with none of -Command, -File or
// -EncodedCommand, the first other word starts a command.
const PS_VALUE_PARAM = /^[-/](ex\w*|ep|w\w*|v\w*|inp\w*|if|o\w*|of|conf\w*|psc\w*|settings\w*|workingdirectory|wd)$/i;
const PS_FILE = /^[-/](f|fi|fil|file)$/i;
const PS_ENCODED = /^[-/](e|ec|en|enc|enco|encod|encode|encoded|encodedc|encodedco|encodedcom|encodedcomm|encodedcomma|encodedcomman|encodedcommand)$/i;
const CMD_COMMAND = /^\/[ck]$/i;

// Analyse the command a shell is given with -c, -Command, /c or -EncodedCommand.
// Returns null when the shell gets no command string (e.g. it reads a script or stdin).
function shellInner(name, words, dir, ctx, depth) {
  const ps = name === 'pwsh' || name === 'powershell';
  for (let k = 1; k < words.length - 1; k++) {
    const w = words[k];
    if (ps && PS_ENCODED.test(w)) {
      const b64 = words[k + 1];
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4) {
        return [{ decision: 'ask', reason: `${name} -EncodedCommand: the command could not be decoded` }];
      }
      return analyzeCommand(Buffer.from(b64, 'base64').toString('utf16le'), dir, ctx, true, depth + 1);
    }
    const isCommand = ps ? isPsCommandFlag(w) : name === 'cmd' ? CMD_COMMAND.test(w) : SH_COMMAND.test(w);
    if (isCommand) {
      let s = k + 1;
      // sh-family shells read options after -c too (`bash -c -- 'cmd'`, `bash -c -e 'cmd'`);
      // the command string is the first word that is not one.
      if (!ps && name !== 'cmd') {
        while (s < words.length && /^[-+]/.test(words[s])) {
          if (words[s] === '--') { s++; break; }
          s += /^[-+][oO]$/.test(words[s]) ? 2 : 1;
        }
      }
      const text = words.slice(s).join(' ');
      if (ps && isUnknownVar(ctx.vars, text)) return [{ decision: 'ask', reason: `${name} runs a command held in ${text}, which the guard cannot see` }];
      // cmd.exe has no # comments, so keep the parser from reading one.
      return analyzeCommand(name === 'cmd' ? text.replace(/#/g, '\\#') : text, dir, ctx, ps, depth + 1);
    }
    if (ps && PS_FILE.test(w)) return null;
  }
  if (name === 'powershell') {
    for (let k = 1; k < words.length; k++) {
      if (PS_VALUE_PARAM.test(words[k])) { k++; continue; }
      if (/^[-/]/.test(words[k])) continue;
      return analyzeCommand(words.slice(k).join(' '), dir, ctx, true, depth + 1);
    }
  }
  return null;
}

// Programs whose output is their arguments: what they print is what a shell after
// them in a pipe runs.
const PRINTERS = new Set(['echo', 'printf', 'write-output', 'write-host', 'write']);

function openers(text) {
  const m = /^(?:[({]\s*)+/.exec(text);
  return m ? m[0].replace(/\s/g, '').length : 0;
}
function closers(text) {
  let n = 0;
  for (let i = text.length - 1; i >= 0; i--) {
    if (text[i] === ')' || text[i] === '}') n++;
    else if (!/\s/.test(text[i])) break;
  }
  return n;
}

// The segments of the subshell or group `( … )` / `{ … }` that ends at segment j, or [segs[j]].
function groupEndingAt(segs, j) {
  let depth = 0;
  for (let i = j; i >= 0; i--) {
    if (i < j && segs[i].sep === '|' && depth <= 0) break;
    depth += closers(segs[i].text) - openers(segs[i].text);
    if (depth <= 0) return segs.slice(i, j + 1);
  }
  return [segs[j]];
}

// The segments whose output segment k reads through a pipe: the one before it, or the whole
// subshell or group `( … ) | sh` that ends there. null when segment k is not piped into.
function pipeSource(segs, k) {
  const j = k - 1;
  if (j < 0 || segs[j].sep !== '|') return null;
  const src = groupEndingAt(segs, j);
  // `… | cat | sh` and `… | tee log | sh` pass on what the command before them prints.
  if (src.length === 1 && !src[0].heredocs.length) {
    const words = stripPrefixes(tokenize(src[0].text, false));
    const head = baseName(words[0] || '');
    if (head === 'tee' || (head === 'cat' && words.length === 1)) {
      const up = pipeSource(segs, j);
      if (up) return [...up, ...src];
    }
  }
  return src;
}

// Whether an earlier part of the pipeline that ends at segment k prints known text (echo,
// printf, a heredoc) that a later program transforms: `echo … | base64 -d | sh`.
function pipeFedByData(segs, k, sources) {
  for (let i = k - 1; i >= 0 && segs[i].sep === '|'; i--) {
    if (sources.includes(segs[i])) continue;
    const head = baseName(stripPrefixes(tokenize(segs[i].text, false))[0] || '');
    if (PRINTERS.has(head) || segs[i].heredocs.length) return true;
  }
  return false;
}

// What the producers in a pipe or a redirection print, as far as the guard can tell: the
// arguments of echo/printf/Write-Output, a PowerShell string literal, heredoc bodies (a commit
// message read with -F - comes back in git's output), and files `cat` reads that this command
// wrote. `known` is false when another program also prints; `unseen` is true when `cat` reads
// a file this command wrote with content the guard could not see.
function printedText(sources, ps, readWritten = () => undefined) {
  const parts = [];
  let known = true;
  let unseen = false;
  for (const seg of sources) {
    for (const doc of seg.heredocs) parts.push(doc.body);
    const words = stripPrefixes(tokenize(seg.text, ps));
    const head = baseName(words[0] || '');
    if (!words.length || head === 'tee' || head === 'tee-object') continue;
    if (PRINTERS.has(head)) {
      let args = words.slice(1);
      while (args.length && /^-/.test(args[0])) args = args.slice(1);
      let text = args.join(' ');
      if (head === 'printf' || head === 'echo') text = text.replace(/\\n/g, '\n');
      parts.push(text);
    } else if (FILE_READERS.has(head)) {
      for (const f of words.slice(1).filter((w) => !w.startsWith('-'))) {
        const w = readWritten(f);
        if (w === undefined) { known = false; continue; }
        if (w.text) parts.push(w.text);
        if (!w.known) { known = false; unseen = true; }
      }
    } else if (ps && /^['"@]/.test(seg.text.replace(/^[\s(]+/, ''))) {
      const text = words.join(' ');
      parts.push(text);
      if (text.includes(',')) parts.push(text.replace(/,\s*/g, '\n')); // `'a', 'b'`: one line each
      if (/^[\s(@]*"[\s\S]*\$/.test(seg.text)) known = false; // "… $x …": part of it is not visible
    } else {
      known = false;
    }
  }
  return { text: parts.join('\n'), known, unseen };
}

// Text with quoted parts blanked out, so operators inside strings are not matched.
function blankQuotes(text, blank = ' ') {
  return text.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, (m) => blank.repeat(m.length));
}

// The files a segment writes stdout to (`> f`, `>> f`, `1> f`, `&> f`) or reads stdin from (`< f`).
function redirectTargets(text, op) {
  const blank = blankQuotes(text, '_');
  const re = op === '<' ? /(^|[^<0-9])0?<(?![<(&])\s*/g : /(^|[^<>&0-9]|[^0-9]1)(?:>>?|&>>?)(?![&(])\s*/g;
  const out = [];
  for (let m; (m = re.exec(blank));) {
    const word = tokenize(text.slice(m.index + m[0].length), false)[0];
    if (word && !word.startsWith('/dev/')) out.push({ word, append: m[0].includes('>>') });
  }
  return out;
}

// Git writes these message files; running one as a script runs a commit message.
const MESSAGE_FILE = /(^|[\\/])(COMMIT_EDITMSG|TAG_EDITMSG|MERGE_MSG|SQUASH_MSG)$/i;

// The script file a command runs, if any: `sh f.sh`, `bash < f.sh`, `source f.sh`, `. f.sh`,
// `./f.sh`, `pwsh -File f.ps1`.
function scriptOf(name, words, seg, ps) {
  if (SHELLS.has(name) && name !== 'cmd') {
    const pwshLike = /^(pwsh|powershell)$/.test(name);
    for (let k = 1; k < words.length; k++) {
      const w = words[k];
      if (pwshLike && PS_FILE.test(w)) return words[k + 1] || null;
      if (pwshLike && /^[-/]/.test(w)) { if (PS_VALUE_PARAM.test(w)) k++; continue; }
      if (!pwshLike && /^[-+]/.test(w)) { if (/^[-+][oO]$/.test(w)) k++; continue; }
      return w;
    }
    const input = redirectTargets(seg, '<')[0];
    return input ? input.word : null;
  }
  if (name === 'source' || (!ps && name === '.')) return words[1] || null;
  if (/[\\/]/.test(words[0]) || /\.(sh|bash|ps1)$/i.test(words[0])) return words[0];
  return null;
}

// Unmatched ( and ) in one segment, outside quotes: a Bash subshell opens or closes there.
function parenBalance(text) {
  let depth = 0;
  let min = 0;
  const open = []; // where the text inside each ( that is still open begins
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') { i++; continue; }
    if (c === "'" || c === '"') {
      const e = text.indexOf(c, i + 1);
      if (e === -1) break;
      i = e;
      continue;
    }
    if (c === '(') { depth++; open.push(i + 1); }
    else if (c === ')') { min = Math.min(min, --depth); open.pop(); }
  }
  return { opens: depth - min, closes: -min, inner: open.length ? text.slice(open[open.length - 1]) : '' };
}

// Add text to what the guard knows of a file. `>>` keeps what was there; a file this command
// did not write may already hold anything.
function noteWrite(written, key, append, { text, known }) {
  const before = written.get(key);
  if (!append) written.set(key, { text, known });
  else if (before) written.set(key, { text: `${before.text}\n${text}`, known: before.known && known });
  else written.set(key, { text, known: false });
}

// What `Set-Content f 'text'`, `… | Out-File f` and the like write.
function recordCmdletWrite(words, segs, k, readWritten, note) {
  const { named, positional } = psArgs(words, PS_WRITER_PARAMS);
  const head = baseName(words[0]);
  const slots = PS_WRITERS[head].filter((n) => named[n] === undefined && !(n !== 'value' && named.literalpath !== undefined));
  positional.slice(0, slots.length).forEach((v, i) => { named[slots[i]] = v; });
  const base = named.literalpath ?? named.path ?? named.filepath;
  const file = named.name !== undefined && /^(new-item|ni)$/.test(head) ? path.join(base || '.', named.name) : base;
  if (!file) return;
  const literal = named.value ?? named.inputobject;
  let printed;
  if (literal !== undefined) {
    // An array writes one line per item. The tokenizer dropped the quotes, so also read the
    // value whole: the comma may be part of the text.
    const text = literal.replace(/(`r)?`n/g, '\n');
    printed = {
      text: text.includes(',') ? `${text}\n${text.replace(/,/g, '\n')}` : text,
      known: !/[$(]/.test(literal) && positional.length <= slots.length,
    };
  } else printed = printedText(pipeSource(segs, k) || [], true, readWritten);
  const append = /^(add-content|ac)$/.test(head) || words.some((w) => /^-ap/i.test(w));
  note(file, append, printed);
}

// Record what segment k writes to files, so a later `sh f.sh` in the same command can be read.
// `note(file, append, printed)` stores it.
function recordWrites(segs, k, ps, readWritten, note) {
  const seg = segs[k];
  const plain = stripPrefixes(tokenize(seg.text, ps));
  const words = ps ? psCommandWords(plain) : plain;
  const head = baseName(words[0] || '');
  if (ps && Object.hasOwn(PS_WRITERS, head)) recordCmdletWrite(words, segs, k, readWritten, note);
  const targets = redirectTargets(seg.text, '>');
  if (head === 'tee') {
    const append = words.includes('-a') || words.includes('--append');
    targets.push(...words.slice(1).filter((w) => !w.startsWith('-')).map((word) => ({ word, append })));
  }
  if (!targets.length) return;
  // A writer that only passes its input on (cat, tee) writes what the pipe before it prints.
  let sources = groupEndingAt(segs, k);
  const piped = (head === 'cat' || head === 'tee') && pipeSource(segs, k);
  if (piped) sources = [...piped, ...sources];
  const printed = printedText(sources, ps, readWritten);
  for (const t of targets) note(t.word, t.append, printed);
}

// Whether a $( … ) in a PowerShell segment changes the directory. In the text the first line
// is the segment itself, up to the first substitution.
const PS_MOVE = /(?:^|[;({|&])\s*(?:cd|chdir|sl|set-location|push-location|pushd|pop-location|popd)(?![\w-])/im;
function substitutionMoves(seg) {
  const { text, subst } = executableText(seg, true);
  return subst && PS_MOVE.test(text.slice(text.indexOf('\n') + 1));
}

// A directory that git and gh cannot resolve, so the push target counts as unknown.
function unknownDir(dir) {
  return path.join(dir, '?unknown directory?');
}

// Read a command and return what it would change. PowerShell is read twice: as written, and
// with its blocks and groups opened. The first reading keeps arguments such as
// `--visibility ('pub' + 'lic')` whole, the second finds the commands inside the brackets.
function analyzeCommand(command, cwd, ctx, ps, depth = 0) {
  const opened = ps ? openPsGroups(command) : null;
  const written = new Map(ctx.written);
  const results = analyzeLine(command, cwd, ctx, ps, depth);
  if (opened !== null) results.push(...analyzeLine(opened, cwd, { ...ctx, written, opened: true }, ps, depth));
  return results;
}

// Note the GIT_DIR and GH_REPO values a segment exports for the commands after it.
function recordRepoEnv(text, ps, ctx) {
  const add = (name, value) => {
    if (value && !ctx.exported.some(([n, v]) => n === name && v === value)) ctx.exported.push([name, value]);
  };
  if (ps) {
    const m = /^\$env:(GIT_DIR|GH_REPO)\s*=\s*([\s\S]+)$/i.exec(text);
    const value = m && tokenize(`x ${m[2]}`, true)[1];
    if (m && value !== '$null') add(m[1].toUpperCase(), value);
    return;
  }
  const words = tokenize(text, false);
  while (words.length && KEYWORDS.has(words[0])) words.shift();
  if (!/^(export|declare|typeset)$/.test(words[0] || '')) return;
  for (const w of words.slice(1)) {
    const m = REPO_ENV.exec(w);
    if (m) add(m[1], m[2]);
    // `export NAME` exports the value it already has.
    else if (w === 'GIT_DIR' || w === 'GH_REPO') for (const v of ctx.vars.get(w) || []) if (typeof v === 'string') add(w, v);
  }
}

// The groups a segment opens before its command, in order: `(` for a subshell, `{` for a
// group or a function body. `rest` is the text after them.
const LEAD = /^\s*(?:(\()|(\{)(?=\s|$)|(?:if|then|elif|else|do|while|until|!)(?=[\s(]|$)|function\s+[\w.:-]+(?:\s*\(\))?(?=\s|$)|[A-Za-z_][\w.:-]*\s*\(\)(?=\s*(?:\{|$)))/;
function leadingGroups(text, afterName) {
  const groups = [];
  let rest = text;
  let body = afterName; // the next { opens a function body
  for (let m; (m = LEAD.exec(rest)); rest = rest.slice(m[0].length)) {
    if (m[1] || m[2]) groups.push({ kind: m[1] || m[2], body });
    body = !m[1] && !m[2] && /^\s*function\s|\)$/.test(m[0]);
  }
  return { groups, rest, named: body && !rest.trim() };
}

function analyzeLine(command, cwd, ctx, ps, depth) {
  const results = [];
  let dir = cwd;
  let prevDir = null; // for `cd -`
  const pushed = []; // pushd / Push-Location stack
  // The open groups, innermost last: a Bash subshell `(`, a group `{` or a `case`. `start` is
  // the directory at its beginning, `list` the one at the start of the current list of commands,
  // which holds again after an & because the list ran in the background.
  const frames = [{ kind: 'line', start: cwd, list: cwd }];
  const top = () => frames[frames.length - 1];
  const openGroup = (kind, more = {}) => frames.push({ kind, ...more, start: dir, list: dir });
  // End the innermost group of this kind and return it. Only a subshell can be ended from
  // inside another group.
  const closeGroup = (kind) => {
    let at = frames.length - 1;
    while (at > 0 && frames[at].kind !== kind && (kind === '(' || frames[at].kind !== '(')) at--;
    if (at < 1 || frames[at].kind !== kind) return null;
    const frame = frames[at];
    frames.length = at;
    return frame;
  };
  const markCase = (mark) => {
    if (mark === 'case') { openGroup('case'); return; }
    const frame = mark === 'esac' ? closeGroup('case') : frames.findLast((f) => f.kind === 'case');
    if (!frame) return;
    if (dir !== frame.start) frame.moved = true;
    // Every branch starts where the case did. If one of them moved, nobody knows where the
    // commands after it run.
    dir = mark === 'esac' && frame.moved ? unknownDir(frame.start) : frame.start;
    top().list = dir;
  };
  const readWritten = (f, from = dir) => ctx.written.get(resolveDir(from, f, ctx.home));
  // Analyse a file this command wrote and now runs; anything else is not the guard's to read.
  const runWritten = (file, scriptPs, here, local) => {
    const w = readWritten(file, here);
    if (!w) return;
    results.push(...analyzeCommand(w.text, here, local, scriptPs, depth + 1));
    if (!w.known) results.push({ decision: 'ask', reason: `${file} was written earlier in this command, and the guard cannot see all of it` });
  };
  const segs = ps ? parseSegments(command, false) : dropCasePatterns(parseSegments(command));

  // A command held in a variable whose value the guard cannot see. Unquoted, `$CMD` can be any
  // command. With arguments, or quoted, it names one program: it matters if that may be git, or
  // if the arguments are ones only gh takes. In PowerShell a variable on its own is only shown.
  const hiddenCommand = (seg, words, name, here, local) => {
    const runsText = name === 'eval' || (ps && EXPRESSION_RUNNERS.has(name));
    // `V=$(program); eval "$V"` is `eval "$(program)"`, the usual way to load settings; the
    // text of the substitution has been scanned.
    const loaded = !ps && (ctx.vars.get(words[1]?.replace(/\W/g, '')) || []).some((v) => v instanceof Hidden);
    if (runsText && words.length === 2 && !loaded && isUnknownVar(ctx.vars, words[1])) {
      return [{ decision: 'ask', reason: `${name} runs a command held in ${words[1]}, which the guard cannot see` }];
    }
    if (!isUnknownVar(ctx.vars, words[0])) return [];
    const args = words.slice(1);
    if (!args.length) {
      if (ps || seg.includes(`"${words[0]}"`)) return [];
      return [{ decision: 'ask', reason: `the command is held in ${words[0]}, which the guard cannot see` }];
    }
    if (ps && args[0].startsWith('-')) return []; // `$x -eq 'push'` is a comparison
    const asGit = mayBeGit(ctx.vars, words[0]) ? withExported(local).flatMap((c) => handleGit(['git', ...args], here, c, depth)) : [];
    return [...asGit, ...scanText(`gh ${args.join(' ')}`)];
  };

  // Analyse one simple command, in the directory reached so far. `expanded` is true when its
  // variables have been filled in.
  const runSegment = (seg, k, expanded) => {
    step(ctx);
    const info = { chdir: [], env: {} };
    const tokens = tokenize(seg, ps);
    const plain = stripPrefixes(tokens, info);
    const words = ps ? psCommandWords(plain) : plain;
    if (!words.length) {
      // `OUT="$(git push)"`: only an assignment, but its substitution runs.
      const ex = executableText(seg, ps);
      if (ex.subst) results.push(...scanText(ex.text));
      return;
    }
    const here = info.chdir.reduce((d, p) => resolveDir(d, p, ctx.home), dir);
    const local = { ...ctx, env: { ...ctx.env, ...info.env } };
    const name = baseName(words[0]);
    if (name === 'git') for (const c of withExported(local)) results.push(...handleGit(words, here, c, depth));
    else if (name === 'gh') for (const c of withExported(local)) results.push(...handleGh(words, here, c));
    else if (HTTP.has(name)) results.push(...handleHttp(words, ctx));
    else if (SHELLS.has(name) && depth < 3) {
      const inner = shellInner(name, words, here, local, depth);
      // `… | pwsh -Command -` reads its command from the pipe, so go on to the pipe below.
      if (inner) { results.push(...inner); if (!pipeSource(segs, k)) return; }
    } else if (name === 'find' && depth < 3) {
      results.push(...handleFind(words, here, local, depth));
    } else if (name === 'wsl' && depth < 3) {
      results.push(...handleWsl(words, here, local, depth));
    } else if (ps && START_PROCESS.has(name) && depth < 3) {
      results.push(...handleStartProcess(words, here, local, depth));
    } else if (name === 'trap' && depth < 3) {
      const command = words.slice(1).find((w) => w !== '--');
      if (command && !command.startsWith('-')) results.push(...analyzeCommand(command, here, local, false, depth + 1));
    }
    // In `n=$(cat $f)` the words after the assignment are still inside the substitution.
    const lead = tokens.slice(0, tokens.length - plain.length).join(' ');
    if (!expanded && !/\$\(|`/.test(lead)) results.push(...hiddenCommand(seg, words, name, here, local));
    // A shell (or iex) reading a pipe runs what the commands before it print.
    const pipeRunner = (SHELLS.has(name) && name !== 'cmd') || (ps && EXPRESSION_RUNNERS.has(name) && words.length === 1);
    const sources = pipeRunner && depth < 3 ? pipeSource(segs, k) : null;
    if (sources) {
      const innerPs = ps ? !SHELLS.has(name) || /^(pwsh|powershell)$/.test(name) : /^(pwsh|powershell)$/.test(name);
      const printed = printedText(sources, ps, readWritten);
      results.push(...analyzeCommand(printed.text, here, local, innerPs, depth + 1));
      if (!printed.known && pipeFedByData(segs, k, sources)) results.push({ decision: 'ask', reason: 'text is transformed before a shell runs it' });
      if (printed.unseen) results.push({ decision: 'ask', reason: 'a shell runs a file this command wrote, and the guard cannot see its content' });
    }
    const script = depth < 3 ? scriptOf(name, words, seg, ps) : null;
    if (script) {
      if (MESSAGE_FILE.test(script)) results.push({ decision: 'ask', reason: `${script} is a commit message run as a script` });
      else runWritten(script, /^(pwsh|powershell)$/.test(name) || /\.ps1$/i.test(script), here, local);
    }
    // `iex (Get-Content p.ps1 -Raw)`
    if (ps && EXPRESSION_RUNNERS.has(name) && depth < 3) {
      for (const w of words.slice(1)) runWritten(w.replace(/[()]/g, ''), true, here, local);
    }
    if (name === 'eval' || (ps && EXPRESSION_RUNNERS.has(name))) results.push(...scanText(seg));
    else {
      const ex = executableText(seg, ps);
      // handleGit has read a push itself.
      if (ex.subst) results.push(...scanText((isPush(words) && ex.inner) || ex.text));
    }
  };

  const changeDir = (name, words) => {
    const target = words.slice(1).find((w) => !w.startsWith('-') || w === '-');
    const before = dir;
    // With nothing to go back to, the directory comes from the shell's state, which the
    // guard cannot see: an unknown directory makes a later push ask.
    if (POPD.has(name)) dir = pushed.length ? pushed.pop() : unknownDir(dir);
    else if (target === '-') dir = prevDir !== null ? prevDir : unknownDir(dir);
    else if (/^(pushd|push-location)$/.test(name)) {
      if (target) { pushed.push(dir); dir = resolveDir(dir, target, ctx.home); }
      else if (pushed.length) { const last = pushed.pop(); pushed.push(dir); dir = last; }
    } else dir = resolveDir(dir, target, ctx.home);
    if (dir !== before) prevDir = before;
  };

  // Note what segment k writes. With every variable known, the filled-in readings say it all;
  // they are parts of one write, so they add up.
  const recordFiles = (seg, k, texts) => {
    if (!ps && !/>|\btee\b/.test(seg)) return;
    const complete = texts.length && !varNames(seg, ps).some((n) => isUnknownVar(ctx.vars, `$${n}`));
    const touched = new Set();
    for (const text of complete ? texts : [seg, ...texts]) {
      const list = text === seg ? segs : segs.map((s, n) => (n === k ? { ...s, text } : s));
      recordWrites(list, k, ps, readWritten, (file, append, printed) => {
        const key = resolveDir(dir, file, ctx.home);
        noteWrite(ctx.written, key, append || touched.has(key), printed);
        touched.add(key);
      });
    }
  };

  let afterName = false; // the segment before was `name()`, so a { opens its body
  for (let k = 0; k < segs.length; k++) {
    const { text: seg, sep } = segs[k];
    const before = k ? segs[k - 1].sep : ';';
    let grouped = false; // the segment opens a group: `(cd x`, `{ cd x`
    let closes = 0;
    let inner = ''; // the command after a `$(` that later segments close
    if (!ps) {
      if (before === '&') dir = top().list;
      if (!['&&', '||', '|'].includes(before)) top().list = dir;
      for (const mark of segs[k].marks) if (mark !== 'esac') markCase(mark);
      const { groups, rest, named } = leadingGroups(seg, afterName);
      afterName = named;
      for (const { kind, body } of groups) openGroup(kind, { body, piped: before === '|' });
      const b = parenBalance(rest);
      for (let n = 0; n < b.opens; n++) openGroup('(');
      grouped = rest !== seg; // also `… | if cd x; then`
      closes = b.closes;
      inner = b.inner;
    }
    if (segs[k].heredocs.length) results.push(...analyzeHeredocs(segs, k, dir, ctx, depth));
    const texts = expandVars(seg, ps, ctx);
    recordFiles(seg, k, texts);
    if (ps) recordPsVars(seg, ctx, ctx.opened);
    else recordBashVars(seg, texts, ctx.vars);
    for (const text of [seg, ...texts]) recordRepoEnv(text, ps, ctx);
    const words = ps ? psCommandWords(stripPrefixes(tokenize(seg, ps))) : stripPrefixes(tokenize(seg, ps));
    const name = baseName(words[0] || '');
    if (CD.has(name) || POPD.has(name)) {
      // A part of a Bash pipeline runs in its own subshell, unless it stands in a group there.
      if (ps || (sep !== '|' && (before !== '|' || grouped))) changeDir(name, words);
      const ex = executableText(seg, ps);
      if (ex.subst) results.push(...scanText(ex.text));
      // `cd $(a || b)`: the substitution goes on, and the cd takes effect when it ends.
      if (inner && words.some((w) => w.includes('$('))) top().start = unknownDir(dir);
    } else {
      runSegment(seg, k, false);
      for (const text of texts) runSegment(text, k, true);
      // `OUT=$(cd x && git push)`
      const first = inner && sep !== '|' ? stripPrefixes(tokenize(inner, ps)) : [];
      if (CD.has(baseName(first[0] || '')) || POPD.has(first[0])) changeDir(baseName(first[0]), first);
    }
    // PowerShell runs $( … ) in this session, so a cd in it stays.
    if (ps && substitutionMoves(seg)) dir = unknownDir(dir);
    if (!ps) {
      if (segs[k].marks.includes('esac')) markCase('esac');
      // A { … } group runs in this shell, unless it is part of a pipeline.
      const group = /^\}/.test(seg) ? closeGroup('{') : null;
      if (group && (group.piped || sep === '|')) dir = group.start;
      // Nobody knows whether and when the function is called.
      else if (group && group.body && dir !== group.start) dir = unknownDir(group.start);
      for (; closes > 0; closes--) dir = closeGroup('(')?.start ?? dir;
    }
  }
  return results;
}

function combine(results) {
  const deny = results.filter((r) => r.decision === 'deny');
  const ask = results.filter((r) => r.decision === 'ask');
  if (deny.length) return { decision: 'deny', reason: DENY_PUBLIC };
  if (ask.length) {
    const details = [...new Set(ask.map((r) => r.reason))].join('; ');
    return { decision: 'ask', reason: `GitHub guard: this step may change something public: ${details}. Do you approve?` };
  }
  return { decision: null, reason: '' };
}

const MCP_READ = /^(get|list|search|read|view|fetch|download|query)/i;
const MCP_WRITE = /(create|update|merge|push|fork|comment|delete|review|close|reopen|edit|add|remove|request|assign|transfer|archive|publish|release|star|upload|submit|dismiss|lock|write|set)/i;

function decide(input, deps) {
  const ctx = makeCtx(deps);
  const tool = String(input.tool_name || '');
  const ti = input.tool_input || {};
  const cwd = input.cwd || process.cwd();
  if (tool === 'Bash' || tool === 'PowerShell') {
    ctx.command = String(ti.command || '');
    return combine(analyzeCommand(ctx.command, cwd, ctx, tool === 'PowerShell'));
  }
  if (tool === 'REPL') return combine(scanText(String(ti.code || '')));
  if (tool.startsWith('mcp__') && /github/i.test(tool)) {
    const action = tool.split('__').pop();
    const body = JSON.stringify(ti);
    if (/"visibility"\s*:\s*"public"/i.test(body) || /"private"\s*:\s*false/i.test(body)) return combine([{ decision: 'deny', reason: DENY_PUBLIC }]);
    if (MCP_READ.test(action)) return combine([]);
    if (MCP_WRITE.test(action)) return combine([{ decision: 'ask', reason: `${action} (GitHub tool)` }]);
  }
  return combine([]);
}

// ---------- entry point ----------

function realRun(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 10000, windowsHide: true });
  return { code: r.status === null ? -1 : r.status, stdout: r.stdout || '' };
}

// Unattended mode. A question nobody answers stops an autonomous run until morning. While
// `unattended.json` next to this file holds a time in the future (`{ "until": "<ISO time>" }`),
// a question becomes a denial, so the assistant skips the step and goes on. It can only make
// the guard stricter; without a readable time, or once it has passed, the guard asks as usual.
function whenUnattended(result) {
  if (result.decision !== 'ask') return result;
  let until;
  try {
    const raw = fs.readFileSync(path.join(__dirname, 'unattended.json'));
    // `>` in Windows PowerShell 5.1 writes UTF-16.
    const text = raw.toString(raw[0] === 0xff && raw[1] === 0xfe ? 'utf16le' : 'utf8');
    until = JSON.parse(text.replace(/^\uFEFF/, '')).until;
  } catch {
    return result;
  }
  if (typeof until !== 'string' || !(Date.now() < Date.parse(until))) return result;
  const what = result.reason.replace(/[.;]? do you approve[^?]*\?$/i, '');
  return {
    decision: 'deny',
    reason: `${what}. Nobody is there to approve it (unattended until ${until}). Skip this step, do not work around it, list it in your report, and go on with other work.`,
  };
}

function main() {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => { raw += d; });
  process.stdin.on('end', () => {
    let result;
    try {
      const input = JSON.parse(raw || '{}');
      result = decide(input, { run: realRun, home: require('node:os').homedir() });
    } catch (e) {
      // Fail closed only when the call looks GitHub-related.
      result = /\b(git|gh)\b|github/i.test(raw)
        ? { decision: 'ask', reason: `GitHub guard failed (${e.message}); do you approve this step?` }
        : { decision: null };
    }
    result = whenUnattended(result);
    if (result.decision) {
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: result.decision,
          permissionDecisionReason: result.reason,
        },
      }));
    }
    process.exit(0);
  });
}

module.exports = { decide, splitSegments, tokenize, githubSlug };
if (require.main === module) main();
