'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { decide } = require('../github-guard.js');

// A small fake world: local repos with their remotes, and GitHub repo visibility.
const WORLD = {
  repos: {
    '/work/pub': { branch: 'main', remotes: { origin: 'git@github.com:you/pub.git' } },
    '/work/priv': { branch: 'main', remotes: { origin: 'https://github.com/you/priv.git' } },
    '/work/fork': {
      branch: 'fix-32981',
      remotes: {
        origin: 'https://github.com/you/project.git',
        upstream: 'https://github.com/upstream-org/project.git',
      },
    },
    '/work/gitlab': { branch: 'main', remotes: { origin: 'git@gitlab.com:someone/thing.git' } },
    '/work/pushremote': {
      branch: 'dev',
      remotes: { origin: 'https://github.com/you/priv.git', pub: 'https://github.com/you/pub.git' },
      config: { 'branch.dev.pushRemote': 'pub' },
    },
    '/work/privfork': {
      branch: 'feature',
      remotes: {
        origin: 'https://github.com/you/priv.git',
        upstream: 'https://github.com/upstream-org/project.git',
      },
    },
    '/work/unknown': { branch: 'main', remotes: { origin: 'https://github.com/you/does-not-exist.git' } },
  },
  visibility: {
    'you/pub': 'PUBLIC',
    'you/priv': 'PRIVATE',
    'you/project': 'PUBLIC',
    'upstream-org/project': 'PUBLIC',
  },
};

function fakeRun(world = WORLD) {
  const calls = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'git' && args[0] === '-C') {
      // Compare resolved paths on both sides so the fake repos also match on Windows (D:\work\priv).
      const want = path.resolve(args[1]);
      const key = Object.keys(world.repos).find((k) => path.resolve(k) === want);
      const repo = key && world.repos[key];
      const rest = args.slice(2);
      if (!repo) return { code: 128, stdout: '' };
      if (rest[0] === 'remote' && rest[1] === 'get-url') {
        const name = rest[rest.length - 1];
        return repo.remotes[name] ? { code: 0, stdout: repo.remotes[name] + '\n' } : { code: 2, stdout: '' };
      }
      if (rest[0] === 'remote' && rest.length === 1) {
        return { code: 0, stdout: Object.keys(repo.remotes).join('\n') + '\n' };
      }
      if (rest[0] === 'symbolic-ref') return { code: 0, stdout: repo.branch + '\n' };
      if (rest[0] === 'config' && rest[1] === '--get') {
        const v = (repo.config || {})[rest[2]];
        return v ? { code: 0, stdout: v + '\n' } : { code: 1, stdout: '' };
      }
      return { code: 1, stdout: '' };
    }
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      const v = world.visibility[args[2]];
      return v ? { code: 0, stdout: JSON.stringify({ visibility: v }) } : { code: 1, stdout: '' };
    }
    return { code: 1, stdout: '' };
  };
  run.calls = calls;
  return run;
}

function bash(command, cwd = '/work/priv', run = fakeRun()) {
  return decide({ tool_name: 'Bash', tool_input: { command }, cwd }, { run, home: '/home/user' }).decision;
}

// --- Making something public is never Claude's call: deny ---
test('denies gh repo edit --visibility public', () => {
  assert.equal(bash('gh repo edit you/priv --visibility public --accept-visibility-change-consequences'), 'deny');
});
test('denies gh repo edit --visibility=public', () => {
  assert.equal(bash('gh repo edit --visibility=public'), 'deny');
});
test('denies creating a public repo', () => {
  assert.equal(bash('gh repo create demo --public --source . --push'), 'deny');
});
test('denies making public through gh api', () => {
  assert.equal(bash('gh api -X PATCH repos/you/priv -f visibility=public'), 'deny');
  assert.equal(bash('gh api repos/you/priv -X PATCH -F private=false'), 'deny');
});
test('denies a public visibility hidden behind an earlier --visibility', () => {
  // gh uses the last value of a repeated flag.
  assert.equal(bash('gh repo edit you/priv --visibility private --visibility public --accept-visibility-change-consequences'), 'deny');
  assert.equal(bash('gh repo edit you/priv --visibility=private --visibility=PUBLIC'), 'deny');
});
test('denies even with an env prefix', () => {
  assert.equal(bash('GH_TOKEN=abc gh repo edit --visibility public'), 'deny');
});

// --- Private work flows freely ---
test('allows creating a private repo', () => {
  assert.equal(bash('gh repo create demo --private --source . --push'), null);
});
test('allows git push to a private repo', () => {
  assert.equal(bash('git push origin main', '/work/priv'), null);
});
test('allows a plain git push whose default remote is private', () => {
  assert.equal(bash('git push', '/work/priv'), null);
});
test('ignores unrelated commands', () => {
  assert.equal(bash('npm test && git status && git log --grep push'), null);
});
test('does not treat a commit message as a push', () => {
  assert.equal(bash('git commit -m "push the fix"'), null);
});
test('allows pushes to non-GitHub hosts', () => {
  assert.equal(bash('git push', '/work/gitlab'), null);
});

// --- Public changes need a human's yes: ask ---
test('asks before git push to a public repo', () => {
  assert.equal(bash('git push origin main', '/work/pub'), 'ask');
});
test('asks before git push --delete on a public repo', () => {
  assert.equal(bash('git push --delete origin old-branch', '/work/pub'), 'ask');
});
test('follows cd before git push', () => {
  assert.equal(bash('cd ../pub && git push', '/work/priv'), 'ask');
});
test('follows git -C before push', () => {
  assert.equal(bash('git -C /work/pub push origin main', '/work/priv'), 'ask');
});
test('uses branch pushRemote when no remote is given', () => {
  assert.equal(bash('git push', '/work/pushremote'), 'ask');
});
test('asks when the push target is a GitHub URL of a public repo', () => {
  assert.equal(bash('git push https://github.com/you/pub.git main', '/work/priv'), 'ask');
});
test('asks when visibility cannot be checked', () => {
  assert.equal(bash('git push', '/work/unknown'), 'ask');
});
test('asks before opening a PR when the fork has a public upstream', () => {
  assert.equal(bash('gh pr create --fill', '/work/fork'), 'ask');
});
test('asks before a PR whose upstream is public even when origin is private', () => {
  assert.equal(bash('gh pr create --fill', '/work/privfork'), 'ask');
});
test('says whether the repo is public or could not be checked', () => {
  const reason = (cmd, cwd) => decide({ tool_name: 'Bash', tool_input: { command: cmd }, cwd }, { run: fakeRun(), home: '/home/user' }).reason;
  assert.match(reason('git push', '/work/pub'), /public repository/);
  assert.match(reason('git push', '/work/unknown'), /could not be verified/);
});
test('allows PR on a private repo without upstream', () => {
  assert.equal(bash('gh pr create --fill', '/work/priv'), null);
});
test('allows reading PRs and issues', () => {
  assert.equal(bash('gh pr list && gh issue view 12 -R upstream-org/project', '/work/fork'), null);
});
test('asks before commenting on an issue in a public repo', () => {
  assert.equal(bash('gh issue comment 32981 -R upstream-org/project -b "I can take this"'), 'ask');
});
test('asks before deleting a repo', () => {
  assert.equal(bash('gh repo delete you/priv --yes'), 'ask');
});
test('asks before forking', () => {
  assert.equal(bash('gh repo fork upstream-org/project --clone'), 'ask');
});
test('asks before editing a public repo description', () => {
  assert.equal(bash('gh repo edit you/pub --description "x"'), 'ask');
});
test('allows editing a private repo description', () => {
  assert.equal(bash('gh repo edit you/priv --description "x"'), null);
});
test('finds the gh repo edit target after flags that take a value', () => {
  // gh accepts flags before the repository argument; `x` is the description, not the repo.
  assert.equal(bash('gh repo edit --description x you/pub', '/work/priv'), 'ask');
  assert.equal(bash('gh repo edit -d x you/priv', '/work/pub'), null);
  assert.equal(bash('gh repo edit --enable-wiki=false you/pub', '/work/priv'), 'ask');
});
test('reads a URL as the gh repo edit target', () => {
  assert.equal(bash('gh repo edit https://github.com/you/priv --description x', '/work/pub'), null);
  assert.equal(bash('gh repo edit https://github.com/you/pub --description x', '/work/priv'), 'ask');
});

// --- gh repo rename: the positional argument is the NEW name; the target is --repo or the current repo ---
test('allows renaming a private repo named with --repo', () => {
  assert.equal(bash('gh repo rename new-name --repo you/priv --yes', '/work/pub'), null);
  assert.equal(bash('gh repo rename new-name -R you/priv', '/work/pub'), null);
  assert.equal(bash('gh repo rename new-name --repo=you/priv', '/work/pub'), null);
  assert.equal(bash('gh repo rename new-name -R github.com/you/priv', '/work/pub'), null);
});
test('asks before renaming a public repo named with --repo', () => {
  assert.equal(bash('gh repo rename new-name --repo you/pub', '/work/priv'), 'ask');
});
test('uses the last --repo when it is repeated, as gh does', () => {
  assert.equal(bash('gh repo rename new-name -R you/priv -R you/pub', '/work/priv'), 'ask');
  assert.equal(bash('gh pr create -R you/priv --repo you/pub', '/work/priv'), 'ask');
});
test('reads -R=OWNER/REPO like gh does', () => {
  assert.equal(bash('gh repo rename new-name -R=you/priv', '/work/pub'), null);
});
test('renames the current repo when no --repo is given', () => {
  assert.equal(bash('gh repo rename new-name', '/work/priv'), null);
  assert.equal(bash('gh repo rename new-name', '/work/pub'), 'ask');
});
test('asks before a rename whose target visibility is unknown', () => {
  assert.equal(bash('gh repo rename new-name --repo you/does-not-exist', '/work/priv'), 'ask');
  assert.equal(bash('gh repo rename new-name', '/work/unknown'), 'ask');
  assert.equal(bash('gh repo rename new-name', '/work/gitlab'), 'ask');
});

// --- gh repo archive/unarchive: the positional argument is the repository ---
test('checks the repository argument of archive and unarchive', () => {
  for (const action of ['archive', 'unarchive']) {
    assert.equal(bash(`gh repo ${action} you/priv --yes`, '/work/pub'), null, action);
    assert.equal(bash(`gh repo ${action} you/pub --yes`, '/work/priv'), 'ask', action);
    assert.equal(bash(`gh repo ${action} --yes you/pub`, '/work/priv'), 'ask', action);
    assert.equal(bash(`gh repo ${action} --yes`, '/work/priv'), null, action);
    assert.equal(bash(`gh repo ${action}`, '/work/pub'), 'ask', action);
    assert.equal(bash(`gh repo ${action} you/does-not-exist`, '/work/priv'), 'ask', action);
  }
});
test('asks for gh api writes, allows reads', () => {
  assert.equal(bash('gh api repos/upstream-org/project/issues/1/comments -f body=hi'), 'ask');
  assert.equal(bash('gh api repos/upstream-org/project/issues/1'), null);
  assert.equal(bash("gh api graphql -f query='query { viewer { login } }'"), null);
  assert.equal(bash("gh api graphql -f query='mutation { addStar(input:{}) { clientMutationId } }'"), 'ask');
});
test('asks for curl writes to the GitHub API, allows reads', () => {
  assert.equal(bash('curl -X POST https://api.github.com/repos/a/b/issues -d "{}"'), 'ask');
  assert.equal(bash('curl -s https://api.github.com/repos/a/b'), null);
});
test('asks for gists and releases', () => {
  assert.equal(bash('gh gist create notes.md'), 'ask');
  assert.equal(bash('gh release create v1.0 -R you/pub'), 'ask');
});

// --- Commands hidden inside other commands ---
test('looks inside bash -c', () => {
  assert.equal(bash('bash -c "cd /work/pub && git push"', '/work/priv'), 'ask');
});
test('asks when a push hides in a substitution', () => {
  assert.equal(bash('echo $(git push origin main)', '/work/priv'), 'ask');
});

// --- Other tools ---
test('asks for GitHub MCP write tools, allows reads', () => {
  const run = fakeRun();
  const d = (tool_name) => decide({ tool_name, tool_input: {}, cwd: '/work/priv' }, { run, home: '/home/user' }).decision;
  assert.equal(d('mcp__github__create_pull_request'), 'ask');
  assert.equal(d('mcp__github__add_issue_comment'), 'ask');
  assert.equal(d('mcp__github__get_file_contents'), null);
  assert.equal(d('mcp__github__search_issues'), null);
  assert.equal(d('mcp__claude-artifacts__db_write'), null);
});
test('scans code-mode REPL code for pushes', () => {
  const run = fakeRun();
  const r = decide({ tool_name: 'REPL', tool_input: { code: "await bash('git push origin main')" }, cwd: '/work/priv' }, { run, home: '/home/user' });
  assert.equal(r.decision, 'ask');
});
test('handles redirections without mistaking them for remotes', () => {
  assert.equal(bash('git push origin main 2>&1', '/work/priv'), null);
  assert.equal(bash('git push 2>&1 | tail -5', '/work/priv'), null);
  assert.equal(bash('git push > out.log 2>&1', '/work/priv'), null);
});
test('does not flag a grep for the words git push', () => {
  assert.equal(bash('grep -rn "git push" docs/'), null);
});
test('handles the PowerShell tool', () => {
  const run = fakeRun();
  const r = decide({ tool_name: 'PowerShell', tool_input: { command: 'Set-Location /work/pub; git push' }, cwd: '/work/priv' }, { run, home: '/home/user' });
  assert.equal(r.decision, 'ask');
});

// --- Heredocs: the body is data unless a shell or another program runs it ---
const writeFile = (body, op = "cat > notes.md <<'EOF'") => `${op}\n${body}\nEOF`;
const RISKY_BODY = 'gh repo edit --visibility public\ngit push origin main\nUse `gh pr create` | then; push';

test('heredoc written to a file by cat is not analyzed', () => {
  assert.equal(bash(writeFile(RISKY_BODY), '/work/pub'), null);
});
test('heredoc with the redirection after the delimiter is not analyzed', () => {
  assert.equal(bash(writeFile(RISKY_BODY, "cat <<'EOF' > notes.md"), '/work/pub'), null);
});
test('heredoc written by tee is not analyzed', () => {
  assert.equal(bash(writeFile(RISKY_BODY, "tee notes.md <<'EOF' >/dev/null"), '/work/pub'), null);
});
test('heredoc with <<- and a tab-indented terminator is not analyzed', () => {
  assert.equal(bash('cat > notes.md <<-EOF\n\tgit push origin main\n\tEOF', '/work/pub'), null);
});
test('commands after a heredoc are still analyzed', () => {
  assert.equal(bash(writeFile('just text') + '\ngit push origin main', '/work/pub'), 'ask');
  assert.equal(bash(writeFile('just text') + '\ngh repo edit --visibility public', '/work/priv'), 'deny');
});
test('command substitution in an unquoted heredoc still runs, so it is checked', () => {
  assert.equal(bash('cat > notes.md <<EOF\nlog: $(git push origin main)\nEOF', '/work/priv'), 'ask');
  assert.equal(bash("cat > notes.md <<'EOF'\nlog: $(git push origin main)\nEOF", '/work/priv'), null);
});
test('heredoc given to a shell is analyzed as commands', () => {
  assert.equal(bash("bash <<'EOF'\ncd /work/pub\ngit push\nEOF", '/work/priv'), 'ask');
  assert.equal(bash("sh -s <<'EOF'\ngh repo edit --visibility public\nEOF", '/work/priv'), 'deny');
  assert.equal(bash("zsh <<'EOF'\ngit push origin main\nEOF", '/work/priv'), null);
});
test('heredoc given to PowerShell is analyzed as PowerShell', () => {
  assert.equal(bash("pwsh -NoProfile -Command - <<'EOF'\nSet-Location /work/pub; git push\nEOF", '/work/priv'), 'ask');
  assert.equal(bash("powershell <<'EOF'\ngit push origin main\nEOF", '/work/priv'), null);
});
test('heredoc piped from cat into a shell is analyzed as commands', () => {
  assert.equal(bash("cat <<'EOF' | bash\ncd /work/pub && git push\nEOF", '/work/priv'), 'ask');
});
test('heredoc given to another program stays cautious', () => {
  assert.equal(bash("node <<'EOF'\nrequire('child_process').execSync('git push origin main');\nEOF", '/work/priv'), 'ask');
  assert.equal(bash("python3 - <<'EOF'\nimport subprocess; subprocess.run(['git', 'push'])\nEOF", '/work/priv'), 'ask');
  assert.equal(bash("node <<'EOF'\nconsole.log('hello');\nEOF", '/work/priv'), null);
});
test('a here-string is not mistaken for a heredoc', () => {
  assert.equal(bash('cat <<< "hello" && git push origin main', '/work/pub'), 'ask');
});

function pwsh(command, cwd = '/work/priv', run = fakeRun()) {
  return decide({ tool_name: 'PowerShell', tool_input: { command }, cwd }, { run, home: '/home/user' }).decision;
}

// --- Flags written as --flag=value, PowerShell's -Param:value, short clusters ---
test('denies gh repo create --public=<true> in every form pflag accepts', () => {
  for (const v of ['true', '1', 't', 'T', 'TRUE', 'True']) {
    assert.equal(bash(`gh repo create demo --public=${v}`), 'deny', v);
  }
  // An invalid value makes gh fail; the guard stays on the safe side.
  assert.equal(bash('gh repo create demo --public=yes'), 'deny');
  assert.equal(bash('gh repo create demo --public=$PUB'), 'deny');
});
test('reads gh repo create --public the way gh does: last value wins', () => {
  assert.equal(bash('gh repo create demo --public=false --private'), null);
  assert.equal(bash('gh repo create demo --public --public=false --private'), null);
  assert.equal(bash('gh repo create demo --public=false --public'), 'deny');
});
test('asks when the visibility value is not a literal', () => {
  assert.equal(bash('gh repo edit --visibility $V', '/work/priv'), 'ask');
  assert.equal(bash('gh repo edit you/priv --visibility="$V"', '/work/priv'), 'ask');
  assert.equal(pwsh('gh repo edit --visibility $v', '/work/priv'), 'ask');
});
test('treats gh api --input=<file> as a write', () => {
  assert.equal(bash('gh api repos/you/priv --input=body.json'), 'ask');
  assert.equal(bash('gh api repos/you/priv -X=GET'), null);
});
test('reads PowerShell -Method:<value> and abbreviated -Method', () => {
  assert.equal(pwsh('Invoke-RestMethod -Method:Delete -Uri https://api.github.com/repos/you/pub'), 'ask');
  assert.equal(pwsh('irm -Meth Delete https://api.github.com/repos/you/pub'), 'ask');
  assert.equal(pwsh('irm https://api.github.com/repos/you/pub -Method:Get'), null);
  assert.equal(pwsh('irm https://api.github.com/repos/you/pub'), null);
});
test('looks inside sh -c when -c is part of a flag cluster', () => {
  assert.equal(bash('bash -lc "git push origin main"', '/work/pub'), 'ask');
  assert.equal(bash("sh -ec 'cd /work/pub && git push'", '/work/priv'), 'ask');
  assert.equal(bash('bash -lc "git push origin main"', '/work/priv'), null);
});
test('looks inside pwsh -EncodedCommand and abbreviated -Command', () => {
  const enc = (s) => Buffer.from(s, 'utf16le').toString('base64');
  for (const flag of ['-EncodedCommand', '-enc', '-ec', '-e']) {
    assert.equal(bash(`pwsh -NoProfile ${flag} ${enc('git push origin main')}`, '/work/pub'), 'ask', flag);
  }
  assert.equal(bash(`powershell -enc ${enc('gh repo edit --visibility public')}`, '/work/priv'), 'deny');
  assert.equal(bash(`pwsh -enc ${enc('git status')}`, '/work/pub'), null);
  assert.equal(bash('pwsh -enc not-base64!', '/work/priv'), 'ask');
  assert.equal(bash('pwsh -Comm "git push origin main"', '/work/pub'), 'ask');
});

// --- Commit messages are data; what the shell runs inside them is not ---
const RISKY_MESSAGE = 'fix: deny gh repo edit --visibility public\n\nAlso `git push` and $(git push origin main) as text.';
test('a quoted heredoc given to git commit -F - is data', () => {
  for (const op of ['git commit -F -', 'git commit -q -F-', 'git commit --file=-', 'git commit --file -', 'git -C /work/priv commit -F -', 'git tag -a v1 -F -']) {
    assert.equal(bash(`${op} <<'EOF'\n${RISKY_MESSAGE}\nEOF`, '/work/pub'), null, op);
  }
  assert.equal(bash(`cat <<'EOF' | git commit -F -\n${RISKY_MESSAGE}\nEOF`, '/work/pub'), null);
});
test('an unquoted heredoc given to git commit still runs its substitutions', () => {
  assert.equal(bash('git commit -F - <<EOF\nlog: $(git push origin main)\nEOF', '/work/pub'), 'ask');
  assert.equal(bash('git commit -F - <<EOF\nfix: deny gh repo edit --visibility public\nEOF', '/work/pub'), null);
});
test('a heredoc given to other git commands stays cautious', () => {
  assert.equal(bash("git hash-object --stdin <<'EOF'\ngh repo edit --visibility public\nEOF"), 'deny');
  assert.equal(bash("git commit -F notes.txt <<'EOF'\ngh repo edit --visibility public\nEOF"), 'deny');
});
test('a single-quoted git commit -m is data in Bash', () => {
  assert.equal(bash("git commit -m 'see `gh repo edit --visibility public` and $(git push origin main)'", '/work/pub'), null);
});
test('a double-quoted git commit -m runs $(...) and backticks in Bash', () => {
  assert.equal(bash('git commit -m "log: $(git push origin main)"', '/work/pub'), 'ask');
  assert.equal(bash('git commit -m "log: `git push origin main`"', '/work/pub'), 'ask');
  assert.equal(bash('git commit -m "mentions \\`git push\\` as text"', '/work/pub'), null);
  assert.equal(bash('git commit -m "fix: deny gh repo edit --visibility public"', '/work/pub'), null);
});
test('PowerShell: single quotes are data, $() in double quotes runs, backtick escapes', () => {
  assert.equal(pwsh("git commit -m 'see $(git push origin main)'", '/work/pub'), null);
  assert.equal(pwsh('git commit -m "log: $(git push origin main)"', '/work/pub'), 'ask');
  assert.equal(pwsh('git commit -m "mentions ``gh repo edit --visibility public`` here"', '/work/pub'), null);
  assert.equal(pwsh('git commit -m "escaped `$(git push origin main)"', '/work/pub'), null);
});
test('PowerShell here-strings: @\'...\'@ is data, @"..."@ runs $()', () => {
  const single = "@'\nit's about gh repo edit --visibility public\ngit push origin main\n'@ | git commit -F -";
  assert.equal(pwsh(single, '/work/pub'), null);
  const dbl = '@"\nlog: $(git push origin main)\n"@ | git commit -F -';
  assert.equal(pwsh(dbl, '/work/pub'), 'ask');
});
// Found by the reviewer: inputs the executable-text parse must not get wrong.
test('a quoted ) inside $(...) does not end the substitution', () => {
  assert.equal(bash('echo "$(echo \'a)b\'; git push origin main)"', '/work/pub'), 'ask');
  assert.equal(bash('echo "$(echo \')\'; gh repo edit you/priv --visibility public --accept-visibility-change-consequences)"', '/work/priv'), 'deny');
  assert.equal(bash('echo $(echo ")"; git push origin main)', '/work/pub'), 'ask');
});
test('Bash ANSI-C quoting $\'...\' is read with its escapes', () => {
  assert.equal(bash("echo $'it\\'s' $(git push origin main)", '/work/pub'), 'ask');
  assert.equal(bash("echo $'\\'' ; git push origin main", '/work/pub'), 'ask');
  assert.equal(bash("git commit -m $'line one\\nmentions `git push`'", '/work/pub'), null);
});
test('a parse the guard is unsure of falls back to scanning the whole command', () => {
  assert.equal(bash('echo "unterminated $(git push origin main', '/work/pub'), 'ask');
  assert.equal(bash("echo 'unterminated `git push origin main`", '/work/pub'), 'ask');
});
test('process substitution runs', () => {
  assert.equal(bash('cat <(git push origin main)', '/work/pub'), 'ask');
  assert.equal(bash('diff <(echo a) >(git push origin main)', '/work/pub'), 'ask');
});
test('a commit message is only data when git output does not feed another program', () => {
  const msg = 'x; git push origin main';
  assert.equal(bash(`git commit --allow-empty -F - <<'EOF' | sh\n${msg}\nEOF`, '/work/pub'), 'ask');
  assert.equal(bash(`tee s.sh <<'EOF' | git commit -F -\n${msg}\nEOF`, '/work/pub'), 'ask');
  assert.equal(bash(`git commit -F - <<'EOF' 2>&1\n${msg}\nEOF`, '/work/pub'), null);
});
test('PowerShell accepts / as the parameter prefix', () => {
  const enc = Buffer.from('git push origin main', 'utf16le').toString('base64');
  assert.equal(pwsh("pwsh /c 'git push origin main'", '/work/pub'), 'ask');
  assert.equal(bash("powershell /c 'git push origin main'", '/work/pub'), 'ask');
  assert.equal(bash("pwsh -NoProfile /Command 'git push origin main'", '/work/pub'), 'ask');
  assert.equal(bash(`pwsh /EncodedCommand ${enc}`, '/work/pub'), 'ask');
  assert.equal(bash('powershell /File build.ps1', '/work/pub'), null);
});
test('an escaped $ does not start $\'...\' quoting', () => {
  assert.equal(bash("echo \\$'\\' ; git push origin main", '/work/pub'), 'ask');
  assert.equal(bash("echo $$'\\' ; git push origin main", '/work/pub'), 'ask');
  assert.equal(bash("echo \\$$'\\'' ; git push origin main", '/work/pub'), 'ask');
});
test('a commit message is not data when git output goes to a file', () => {
  const msg = 'x; git push origin main';
  assert.equal(bash(`git commit --allow-empty -F - <<'EOF' > s.sh\n${msg}\nEOF\nsh s.sh`, '/work/pub'), 'ask');
  assert.equal(bash(`git commit -F - <<'EOF' >> log.txt\n${msg}\nEOF`, '/work/pub'), 'ask');
});
test('PowerShell -Command prefixes the reviewer found, and -CommandWithArgs', () => {
  for (const flag of ['-co', '-Co', '-cwa', '-CommandWithArgs', '-commandw']) {
    assert.equal(bash(`pwsh ${flag} 'git push origin main'`, '/work/pub'), 'ask', flag);
  }
});
test('Windows PowerShell runs bare arguments as a command', () => {
  assert.equal(bash('powershell git push origin main', '/work/pub'), 'ask');
  assert.equal(bash('powershell -NoProfile -ExecutionPolicy Bypass git push origin main', '/work/pub'), 'ask');
  assert.equal(bash('powershell -File build.ps1', '/work/pub'), null);
});
test('Invoke-RestMethod -CustomMethod is a method', () => {
  assert.equal(pwsh('irm https://api.github.com/repos/you/pub -CustomMethod PATCH'), 'ask');
});
test('a visibility value that is not a plain word asks', () => {
  assert.equal(bash('gh repo edit you/priv --visibility {public,} --accept-visibility-change-consequences', '/work/priv'), 'ask');
  assert.equal(pwsh("gh repo edit you/priv --visibility ('pub'+'lic') --accept-visibility-change-consequences", '/work/priv'), 'ask');
  assert.equal(bash('gh repo edit you/priv --visibility private', '/work/priv'), null);
});

test('eval and real substitutions are still scanned', () => {
  assert.equal(bash("eval 'git push origin main'", '/work/priv'), 'ask');
  assert.equal(bash('git push $(echo origin) main', '/work/priv'), 'ask');
  assert.equal(pwsh('Write-Output $(git push origin main)', '/work/priv'), 'ask');
  assert.equal(pwsh("Invoke-Expression 'git push origin main'", '/work/priv'), 'ask');
  assert.equal(pwsh("iex 'git push origin main'", '/work/priv'), 'ask');
});

// --- 0.1.3: gaps the 0.1.2 review found; each one let a public change through ---
// /work/pub pushes to a public repo, so a push the guard reads correctly there asks.

test('a command after a shell keyword is still a command', () => {
  assert.equal(bash('if true; then git push; fi', '/work/pub'), 'ask');
  assert.equal(bash('if git push; then echo ok; fi', '/work/pub'), 'ask');
  assert.equal(bash('for r in a; do git push; done', '/work/pub'), 'ask');
  assert.equal(bash('if false; then :; else git push; fi', '/work/pub'), 'ask');
  assert.equal(bash('while true; do git push; break; done', '/work/pub'), 'ask');
  assert.equal(bash('! git push', '/work/pub'), 'ask');
  assert.equal(bash('if true; then git status; fi', '/work/pub'), null);
});
test('a command behind timeout, nice -n, xargs, env -u and sudo -u is still a command', () => {
  assert.equal(bash('timeout 10 git push', '/work/pub'), 'ask');
  assert.equal(bash('timeout -k 5 -s KILL 10s git push', '/work/pub'), 'ask');
  assert.equal(bash('nice -n 5 git push', '/work/pub'), 'ask');
  assert.equal(bash('echo origin | xargs git push', '/work/pub'), 'ask');
  assert.equal(bash('echo origin | xargs -n 1 -I {} git push {}', '/work/pub'), 'ask');
  assert.equal(bash('env -u HOME git push', '/work/pub'), 'ask');
  assert.equal(bash('sudo -u builder git push', '/work/pub'), 'ask');
  assert.equal(bash('timeout 10 git push', '/work/priv'), null);
});
test('text piped into a shell runs', () => {
  assert.equal(bash("echo 'git push' | bash", '/work/pub'), 'ask');
  assert.equal(bash("printf 'cd /work/pub\\ngit push\\n' | sh", '/work/priv'), 'ask');
  assert.equal(bash("echo 'gh repo edit --visibility public' | bash", '/work/priv'), 'deny');
  assert.equal(bash("echo 'git status' | bash", '/work/pub'), null);
});
test('bash -c reads past -- and other options to its command string', () => {
  assert.equal(bash("bash -c -- 'git push'", '/work/pub'), 'ask');
  assert.equal(bash("bash -e -c -- 'git push'", '/work/pub'), 'ask');
  assert.equal(bash("bash -o pipefail -c 'git push'", '/work/pub'), 'ask');
});
test('a git alias given with -c runs what it stands for', () => {
  assert.equal(bash("git -c alias.x='!git push' x", '/work/pub'), 'ask');
  assert.equal(bash('git -c alias.p=push p', '/work/pub'), 'ask');
  assert.equal(bash('git -c alias.p=push p origin main', '/work/priv'), null);
  assert.equal(bash("git -c alias.x='!gh repo edit --visibility public' x", '/work/priv'), 'deny');
});
test('cd inside a subshell does not change the directory outside it', () => {
  assert.equal(bash('(cd /work/priv); git push', '/work/pub'), 'ask');
  assert.equal(bash('(cd /work/priv && git status); git push', '/work/pub'), 'ask');
  assert.equal(bash('(cd /work/pub && git push)', '/work/priv'), 'ask');
  assert.equal(bash('(cd /work/pub); git push', '/work/priv'), null);
});
test('popd and cd - go back to the previous directory', () => {
  assert.equal(bash('pushd /work/priv; popd; git push', '/work/pub'), 'ask');
  assert.equal(bash('cd /work/priv; cd -; git push', '/work/pub'), 'ask');
  assert.equal(bash('pushd /work/pub; popd; git push', '/work/priv'), null);
});
test('PowerShell: an assignment, parentheses and script blocks still run the command', () => {
  assert.equal(pwsh('$r = git push', '/work/pub'), 'ask');
  assert.equal(pwsh('$r=git push', '/work/pub'), 'ask');
  assert.equal(pwsh('$out += git push 2>&1', '/work/pub'), 'ask');
  assert.equal(pwsh('$r = (git push)', '/work/pub'), 'ask');
  assert.equal(pwsh('(git push)', '/work/pub'), 'ask');
  assert.equal(pwsh('(git push).Length', '/work/pub'), 'ask');
  assert.equal(pwsh('. { git push }', '/work/pub'), 'ask');
  assert.equal(pwsh('& { git push }', '/work/pub'), 'ask');
  assert.equal(pwsh('$r = git status', '/work/pub'), null);
});
test('PowerShell: a string piped into iex runs', () => {
  assert.equal(pwsh('"git push" | iex', '/work/pub'), 'ask');
  assert.equal(pwsh("'git push' | Invoke-Expression", '/work/pub'), 'ask');
  assert.equal(pwsh("Write-Output 'gh repo edit --visibility public' | iex", '/work/priv'), 'deny');
  assert.equal(pwsh('"git status" | iex', '/work/pub'), null);
});
test('PowerShell: a backslash before a quote is not an escape', () => {
  assert.equal(pwsh('echo "C:\\temp\\"; git push', '/work/pub'), 'ask');
  assert.equal(pwsh('Write-Output "a`"b"; git push', '/work/pub'), 'ask');
  assert.equal(pwsh('Write-Output "a`"; git push"', '/work/pub'), null);
});
test('gh api graphql with the query in a file asks', () => {
  assert.equal(bash('gh api graphql -F query=@mutation.graphql', '/work/priv'), 'ask');
  assert.equal(bash('gh api graphql --field query=@q.graphql', '/work/priv'), 'ask');
  assert.equal(bash('gh api graphql --input body.json', '/work/priv'), 'ask');
  assert.equal(bash('gh api graphql -F owner=you -f query=@literal-text', '/work/priv'), null);
  assert.equal(bash("gh api graphql -f query='query { viewer { login } }'", '/work/priv'), null);
});
test('a script written earlier in the same command and then run is analyzed', () => {
  assert.equal(bash("cat > f.sh <<'EOF'\ngit push\nEOF\nsh f.sh", '/work/pub'), 'ask');
  assert.equal(bash("cat <<'EOF' > f.sh\ncd /work/pub && git push\nEOF\nbash ./f.sh", '/work/priv'), 'ask');
  assert.equal(bash("echo 'git push' > f.sh; sh f.sh", '/work/pub'), 'ask');
  assert.equal(bash("cat > f.sh <<'EOF'\ngit push\nEOF\nchmod +x f.sh && ./f.sh", '/work/pub'), 'ask');
  assert.equal(bash("cat > f.sh <<'EOF'\ngit push\nEOF\nsource f.sh", '/work/pub'), 'ask');
  assert.equal(bash("cat > f.sh <<'EOF'\ngit push\nEOF\nbash < f.sh", '/work/pub'), 'ask');
  assert.equal(bash("cat > f.sh <<'EOF'\ngit push\nEOF\ncat f.sh | sh", '/work/pub'), 'ask');
  assert.equal(bash("{ echo 'git push'; } > f.sh; sh f.sh", '/work/pub'), 'ask');
  assert.equal(bash("cat > f.sh <<'EOF'\ngit status\nEOF\nsh f.sh", '/work/pub'), null);
  assert.equal(bash("cat > f.sh <<'EOF'\ngit push\nEOF", '/work/pub'), null);
});
test('a commit message that reaches a shell is not data', () => {
  const msg = "git commit -F - <<'EOF'\ngit push\nEOF\n";
  assert.equal(bash(`(${msg}) | sh`, '/work/pub'), 'ask');
  assert.equal(bash(`{ ${msg}} > f.sh; sh f.sh`, '/work/pub'), 'ask');
  assert.equal(bash(`${msg}sh .git/COMMIT_EDITMSG`, '/work/pub'), 'ask');
  assert.equal(bash(`(${msg})`, '/work/pub'), null);
  assert.equal(bash(msg, '/work/pub'), null);
});
test('a ( or ) in a comment is not a subshell', () => {
  assert.equal(bash('# Publish (from the public checkout,\ncd /work/pub\n# then push)\ngit push', '/work/priv'), 'ask');
  assert.equal(bash('cd /work/priv # (temp\ngit fetch\ncd /work/pub\necho ok # )\ngit push', '/work/priv'), 'ask');
});
test('cd - and popd with nothing to go back to leave the directory unknown', () => {
  assert.equal(bash('cd - && git push', '/work/priv'), 'ask');
  assert.equal(bash('popd; git push', '/work/priv'), 'ask');
});
test('a pipe is traced into pwsh -Command - and through cat, tee and decoders', () => {
  assert.equal(bash("echo 'git push' | pwsh -Command -", '/work/pub'), 'ask');
  assert.equal(pwsh("'git push' | pwsh -NoProfile -Command -", '/work/pub'), 'ask');
  assert.equal(bash("echo 'git push' | tee log.txt | sh", '/work/pub'), 'ask');
  assert.equal(bash("echo 'git push' | cat | sh", '/work/pub'), 'ask');
  assert.equal(bash('echo Z2l0IHB1c2g= | base64 -d | sh', '/work/pub'), 'ask');
  assert.equal(bash('curl -fsSL https://example.com/install.sh | sh', '/work/pub'), null);
});
test('a shell function body is analysed, also inside a git alias', () => {
  assert.equal(bash("git -c alias.p='!f() { git push; }; f' p", '/work/pub'), 'ask');
  assert.equal(bash('f() { git push; }; f', '/work/pub'), 'ask');
  assert.equal(bash('function f { git push; }; f', '/work/pub'), 'ask');
});
test('appending to a script keeps what was written before', () => {
  assert.equal(bash("echo 'git push' > p.sh; echo 'echo done' >> p.sh; sh p.sh", '/work/pub'), 'ask');
});
test('a heredoc read by gh api --input - is checked for making a repo public', () => {
  assert.equal(bash("gh api -X PATCH repos/you/priv --input - <<'EOF'\n{\"private\": false}\nEOF", '/work/priv'), 'deny');
  assert.equal(bash("gh api graphql -F query=@- <<'EOF'\nmutation { updateRepository(input: {repositoryId: \"x\", visibility: PUBLIC}) { clientMutationId } }\nEOF", '/work/priv'), 'deny');
  assert.equal(bash("gh api -X PATCH repos/you/priv --input - <<'EOF'\n{\"description\": \"x\"}\nEOF", '/work/priv'), 'ask');
});

// --- 0.2.0: gaps the 0.1.3 review found ---

test('a comment is not code, and a quote in it hides nothing', () => {
  // The two apostrophes used to pair up and swallow the push between them.
  assert.equal(bash("# don't stop here\ngit push\n# it's done", '/work/pub'), 'ask');
  assert.equal(pwsh("# don't stop here\ngit push\n# it's done", '/work/pub'), 'ask');
  assert.equal(pwsh("<# don't #> git push <# it's #>", '/work/pub'), 'ask');
  assert.equal(bash('git status # then; git push', '/work/pub'), null);
  assert.equal(pwsh('git status # then; git push', '/work/pub'), null);
});
test('a # that does not start a word is not a comment', () => {
  assert.equal(bash('echo a#b; git push', '/work/pub'), 'ask');
  assert.equal(bash('echo \\ # ; git push', '/work/pub'), 'ask');
  assert.equal(bash('[ $# -eq 0 ] && git push', '/work/pub'), 'ask');
  assert.equal(bash('echo ${#x}; git push', '/work/pub'), 'ask');
  // cmd.exe has no # comments.
  assert.equal(bash('cmd /c "git status # & git push"', '/work/pub'), 'ask');
});
const viaCat = (body, open = "<<'EOF'") => `"$(cat ${open}\n${body}\nEOF\n)"`;
test('the commit form git commit -m "$(cat <<\'EOF\' …)" is a message, not code', () => {
  assert.equal(bash(`git commit -m ${viaCat('fix: ask before git push\n\ngh repo edit --visibility public is denied')}`, '/work/pub'), null);
  assert.equal(bash(`git add -A && git commit -m ${viaCat('fix: "git push" (asks); it\'s\ngit push')} && git status`, '/work/pub'), null);
  assert.equal(bash(`git commit -m ${viaCat('fix: ask before git push', '<<EOF')}`, '/work/pub'), null);
});
test('code around or inside a $(cat <<EOF) message is still analysed', () => {
  assert.equal(bash(`git commit -m ${viaCat('fix: x')} && git push`, '/work/pub'), 'ask');
  assert.equal(bash(`git commit -m ${viaCat('fix: $(git push)', '<<EOF')}`, '/work/pub'), 'ask');
  // The heredoc ends at the first EOF line; what follows it runs.
  assert.equal(bash(`git commit -m ${viaCat("fix: x\nEOF\ngit push\ncat <<'EOF'\ny")}`, '/work/pub'), 'ask');
  assert.equal(bash(`git commit -m "$(sh <<'EOF'\ngit push\nEOF\n)"`, '/work/pub'), 'ask');
  assert.equal(bash(`bash -c ${viaCat('git push')}`, '/work/pub'), 'ask');
  assert.equal(bash(`bash -c ${viaCat('gh repo edit --visibility public')}`, '/work/priv'), 'deny');
});
test('PowerShell: a script written with a cmdlet and then run is analysed', () => {
  assert.equal(pwsh("Set-Content p.ps1 'git push'; ./p.ps1", '/work/pub'), 'ask');
  assert.equal(pwsh("Set-Content -Path p.ps1 -Value 'git push'; & ./p.ps1", '/work/pub'), 'ask');
  assert.equal(pwsh("Set-Content -Val:'git push' -LiteralPath p.ps1; ./p.ps1", '/work/pub'), 'ask');
  assert.equal(pwsh("Set-Content p.ps1 'git status', 'git push'; ./p.ps1", '/work/pub'), 'ask');
  assert.equal(pwsh("'git push' | Out-File p.ps1; ./p.ps1", '/work/pub'), 'ask');
  assert.equal(pwsh("'git push' | Set-Content p.ps1; pwsh -File p.ps1", '/work/pub'), 'ask');
  assert.equal(pwsh("New-Item p.ps1 -Value 'git push'; powershell ./p.ps1", '/work/pub'), 'ask');
  assert.equal(pwsh("@'\ngit push\n'@ | Set-Content p.ps1\n./p.ps1", '/work/pub'), 'ask');
  assert.equal(pwsh("Set-Content p.ps1 'gh repo edit --visibility public'; ./p.ps1", '/work/priv'), 'deny');
  assert.equal(pwsh("Set-Content p.ps1 'git status'; ./p.ps1", '/work/pub'), null);
  assert.equal(pwsh("Set-Content notes.md 'git push'", '/work/pub'), null);
});
test('PowerShell: Add-Content and Out-File -Append keep what was written before', () => {
  assert.equal(pwsh("Set-Content p.ps1 'git push'; Add-Content p.ps1 'echo done'; ./p.ps1", '/work/pub'), 'ask');
  assert.equal(pwsh("Set-Content p.ps1 'git push'; 'echo done' | Out-File p.ps1 -Append; ./p.ps1", '/work/pub'), 'ask');
});
test('PowerShell: a written script whose content is not literal asks when it runs', () => {
  assert.equal(pwsh("Set-Content p.ps1 ('git ' + 'push'); ./p.ps1", '/work/pub'), 'ask');
  assert.equal(pwsh('Set-Content p.ps1 "git $verb"; ./p.ps1', '/work/pub'), 'ask');
  assert.equal(pwsh('Get-Date | Out-File log.txt; Get-Content log.txt', '/work/pub'), null);
});
test('PowerShell: a written file read into iex is analysed', () => {
  assert.equal(pwsh("Set-Content p.ps1 'git push'; Get-Content p.ps1 | iex", '/work/pub'), 'ask');
  assert.equal(pwsh("Set-Content p.ps1 'git push'; iex (Get-Content p.ps1 -Raw)", '/work/pub'), 'ask');
  assert.equal(pwsh("Set-Content p.ps1 'git status'; iex (Get-Content p.ps1 -Raw)", '/work/pub'), null);
});
test('a script written outside a shell and run inside it is analysed', () => {
  assert.equal(bash("echo 'git push' > f.sh; bash -c 'sh f.sh'", '/work/pub'), 'ask');
  assert.equal(bash("bash -c \"echo 'git push' > f.sh\"; sh f.sh", '/work/pub'), 'ask');
});
test('PowerShell: a command inside a block runs', () => {
  for (const command of [
    'if ($true) { git push }',
    'if (git push) { echo ok }',
    'if ($a) { git status } else { git push }',
    'if ($a) { git status } elseif ($b) { git push }',
    'try { git push } catch { }',
    'try { git status } catch { } finally { git push }',
    'foreach ($r in 1..2) { git push }',
    'for ($i = 0; $i -lt 2; $i++) { git push }',
    'while ($true) { git status; git push; break }',
    'do { git push } while ($false)',
    'switch ($x) { 1 { git push } }',
    'function f { git push }; f',
    '1..2 | ForEach-Object { git push }',
    '1..2 | % { git push }',
    'Invoke-Command -ScriptBlock { git push }',
    'icm { git push }',
    'Start-Job { git push }',
    '[void](git push)',
    'Write-Output (git push)',
    '$x = @(git status; git push)',
    "if ($true) {\n  git push\n}",
    "if ($true) { Set-Content p.ps1 'git push'; ./p.ps1 }",
  ]) assert.equal(pwsh(command, '/work/pub'), 'ask', command);
  assert.equal(pwsh('if ($true) { gh repo edit --visibility public }', '/work/priv'), 'deny');
  assert.equal(pwsh('if ($true) { Set-Location /work/pub }; git push', '/work/priv'), 'ask');
});
test('PowerShell: a block that changes nothing public passes', () => {
  assert.equal(pwsh('if ($true) { git push }', '/work/priv'), null);
  assert.equal(pwsh('if ($true) { git status }', '/work/pub'), null);
  assert.equal(pwsh("if ($true) { git commit -m 'git push later' }", '/work/pub'), null);
  assert.equal(pwsh('Get-ChildItem | Where-Object { $_.Name -match "git push" }', '/work/pub'), null);
  assert.equal(pwsh('Write-Host "${env:USERNAME} (git push)"', '/work/pub'), null);
  assert.equal(pwsh('git status # later (git push)', '/work/pub'), null);
});
test('a command in a case branch runs', () => {
  for (const command of [
    'case x in x) git push;; esac',
    'case x in (x) git push;; esac',
    'case x in x)git push;; esac',
    'case "$1" in\n  a|b)\n    git push\n    ;;\n  *) echo no;;\nesac',
    'case "$1" in a) echo a;; "b c") git push;; esac',
    'if true; then case x in x) git push;; esac; fi',
    'case x in a) echo a;& b) git push;; esac',
  ]) assert.equal(bash(command, '/work/pub'), 'ask', command);
  assert.equal(bash('case x in x) git status;; esac', '/work/pub'), null);
});
test('the ) of a case pattern does not end a subshell', () => {
  assert.equal(bash('(cd /work/pub; case a in a) echo hi;; esac; git push)', '/work/priv'), 'ask');
  assert.equal(bash('(cd /work/priv; case a in a) echo hi;; esac); git push', '/work/pub'), 'ask');
  assert.equal(bash('case a in a) (cd /work/priv);; esac; git push', '/work/pub'), 'ask');
});
test('the command given to trap runs', () => {
  assert.equal(bash("trap 'git push' EXIT", '/work/pub'), 'ask');
  assert.equal(bash("trap -- 'git push' EXIT", '/work/pub'), 'ask');
  assert.equal(bash("trap 'gh repo edit --visibility public' EXIT", '/work/priv'), 'deny');
  assert.equal(bash("trap 'rm -f tmp' EXIT; trap - INT", '/work/pub'), null);
});
test('a command held in a variable is analysed', () => {
  for (const command of [
    "CMD='git push'; $CMD",
    "export CMD='git push'; ${CMD}",
    'cmd="git push"; bash -c "$cmd"',
    'cmd="git push"; eval "$cmd"',
    'cmd="git push"; echo "$cmd" | sh',
    'G=git; $G push',
    'G=git; "$G" push',
    'G=git; ${G} push',
    'V=push; git $V',
    'A=git; B="$A push"; $B',
    'for c in "git status" "git push"; do $c; done',
    "if [ -n \"$X\" ]; then C='git push'; else C='git status'; fi; $C",
    "C='git push'; (C='git status'); $C",
  ]) assert.equal(bash(command, '/work/pub'), 'ask', command);
  assert.equal(bash("CMD='gh repo edit --visibility public'; $CMD", '/work/priv'), 'deny');
  assert.equal(bash("V=public; gh repo edit --visibility $V", '/work/priv'), 'deny');
});
test('a command in a variable the guard cannot see asks', () => {
  assert.equal(bash('bash -c "$cmd"', '/work/priv'), 'ask');
  assert.equal(bash('eval "$cmd"', '/work/priv'), 'ask');
  assert.equal(bash('CMD=$(cat cmd.txt); $CMD', '/work/priv'), 'ask');
  assert.equal(bash('CMD=ls; CMD="$(cat cmd.txt)"; $CMD', '/work/priv'), 'ask');
  assert.equal(bash('$G push', '/work/pub'), 'ask');
  assert.equal(bash('$G repo edit --visibility public', '/work/priv'), 'deny');
});
test('a variable that is only text or another program stays quiet', () => {
  assert.equal(bash('MSG="git push"; echo "$MSG"', '/work/pub'), null);
  assert.equal(bash('MSG="see \\$(git push)"; git commit -m "$MSG"', '/work/pub'), null);
  assert.equal(bash("C='git push'; echo '$C'", '/work/pub'), null);
  assert.equal(bash('PY=python3; $PY build.py', '/work/pub'), null);
  assert.equal(bash('"$CHROME" --headless about:blank', '/work/pub'), null);
  assert.equal(bash('NODE=$(which node); "$NODE" test.js', '/work/pub'), null);
  assert.equal(bash('$NPM run build', '/work/pub'), null);
  assert.equal(bash('BIN=$(mktemp); "$BIN"', '/work/pub'), null);
});
test('a known variable does not make a check weaker', () => {
  // The remote depends on a branch the guard does not follow, so it still asks.
  assert.equal(bash('if a; then R=origin; else R=other; fi; git push $R', '/work/priv'), 'ask');
});
test('PowerShell: a command held in a variable is analysed', () => {
  assert.equal(pwsh("$c = 'git push'; iex $c", '/work/pub'), 'ask');
  assert.equal(pwsh('$c = "git push"; Invoke-Expression "$c"', '/work/pub'), 'ask');
  assert.equal(pwsh("$C = 'git push'; pwsh -Command $c", '/work/pub'), 'ask');
  assert.equal(pwsh("$g = 'git'; & $g push", '/work/pub'), 'ask');
  assert.equal(pwsh('& $g push', '/work/pub'), 'ask');
  assert.equal(pwsh("$v = 'public'; gh repo edit --visibility $v", '/work/priv'), 'deny');
  assert.equal(pwsh("$a = 'push', 'origin'; git @a", '/work/pub'), 'ask');
  assert.equal(pwsh("$a = @('push', 'origin'); git $a", '/work/pub'), 'ask');
  assert.equal(pwsh('iex $c', '/work/priv'), 'ask');
  assert.equal(pwsh('pwsh -Command $c', '/work/priv'), 'ask');
});
test('PowerShell: showing or using a variable is not running it', () => {
  assert.equal(pwsh("$c = 'git push'; $c", '/work/pub'), null);
  assert.equal(pwsh("$m = 'see git push'; git commit -m $m", '/work/pub'), null);
  assert.equal(pwsh('$r = git status; $r', '/work/pub'), null);
  assert.equal(pwsh('$exe = Join-Path $dir tool.exe; & $exe --version', '/work/pub'), null);
  assert.equal(pwsh('. $PROFILE', '/work/pub'), null);
});
test('gh alias set is judged by what the alias will run', () => {
  assert.equal(bash("gh alias set pubit 'repo edit --visibility public'", '/work/priv'), 'deny');
  assert.equal(bash("gh alias set pubit 'repo edit --visibility public'; gh pubit", '/work/priv'), 'deny');
  assert.equal(bash("gh alias set --clobber x '!gh repo create demo --public'", '/work/priv'), 'deny');
  // An alias outlives this directory, so a push in it asks even from a private repo.
  assert.equal(bash("gh alias set p '!git push'", '/work/priv'), 'ask');
  assert.equal(bash("gh alias set --shell p 'git push'", '/work/priv'), 'ask');
  assert.equal(bash('gh alias set p -', '/work/priv'), 'ask');
  assert.equal(bash('gh alias import aliases.yml', '/work/priv'), 'ask');
  assert.equal(bash("gh alias set co 'pr checkout'; gh alias list; gh alias delete co", '/work/priv'), null);
});
test('a GraphQL query held in a variable is analysed, or asks when unknown', () => {
  const mutation = 'mutation { updateRepository(input: {repositoryId: "x", visibility: PUBLIC}) { clientMutationId } }';
  assert.equal(bash(`Q='${mutation}'; gh api graphql -f query="$Q"`, '/work/priv'), 'deny');
  assert.equal(pwsh(`$q = '${mutation}'; gh api graphql -f query=$q`, '/work/priv'), 'deny');
  assert.equal(pwsh(`$q = @'\n${mutation}\n'@\ngh api graphql -f query="$q"`, '/work/priv'), 'deny');
  assert.equal(bash('gh api graphql -f query="$Q"', '/work/priv'), 'ask');
  assert.equal(bash('gh api graphql -f query="$(cat q.graphql)"', '/work/priv'), 'ask');
  assert.equal(bash("gh api graphql -f query='query($o: String!) { user(login: $o) { id } }' -f o=\"$O\"", '/work/priv'), null);
});
test('an API URL held in a variable does not hide the write', () => {
  assert.equal(bash('U=https://api.github.com/repos/you/priv; curl -X PATCH "$U" -d \'{"private":false}\'', '/work/priv'), 'deny');
  assert.equal(pwsh('$u = "https://api.github.com/repos/you/priv"; irm $u -Method Patch -Body \'{"private":false}\'', '/work/priv'), 'deny');
  assert.equal(bash('curl -X PATCH "$U" -d \'{"private":false}\'', '/work/priv'), 'ask');
  assert.equal(bash('curl -X POST "$GITHUB_API/user/repos" -d @body.json', '/work/priv'), 'ask');
  assert.equal(bash('curl -X POST "$API/orders" -d @order.json', '/work/priv'), null);
  assert.equal(bash('curl -X POST https://example.com/x -H "$AUTH" -d \'{"private":false}\'', '/work/priv'), null);
});
test('httpie: a positional method and request items are a write', () => {
  assert.equal(bash('http PATCH https://api.github.com/repos/you/priv private:=false', '/work/priv'), 'deny');
  assert.equal(bash('https PATCH api.github.com/repos/you/priv visibility=public', '/work/priv'), 'deny');
  assert.equal(bash('http PATCH api.github.com/repos/you/priv description=x', '/work/priv'), 'ask');
  assert.equal(bash('http -a you:token https://api.github.com/repos/you/priv/issues title=x', '/work/priv'), 'ask');
  assert.equal(bash('http https://api.github.com/search/repositories q==guard Accept:application/json', '/work/priv'), null);
  assert.equal(bash('http GET https://api.github.com/repos/you/priv', '/work/priv'), null);
});
test('Start-Process runs its -ArgumentList', () => {
  assert.equal(pwsh('Start-Process gh -ArgumentList "repo edit --visibility public"', '/work/priv'), 'deny');
  assert.equal(pwsh("Start-Process gh -ArgumentList 'repo', 'edit', '--visibility', 'public' -Wait", '/work/priv'), 'deny');
  assert.equal(pwsh("Start-Process -FilePath git -ArgumentList 'push' -NoNewWindow", '/work/pub'), 'ask');
  assert.equal(pwsh('saps git push', '/work/pub'), 'ask');
  assert.equal(pwsh('start git push -WorkingDirectory /work/pub', '/work/priv'), 'ask');
  assert.equal(pwsh("Start-Process pwsh -ArgumentList '-Command', 'git push'", '/work/pub'), 'ask');
  assert.equal(pwsh('Start-Process notepad.exe; Start-Process https://github.com/you/pub', '/work/pub'), null);
});
test('curl: clustered and glued short options are read', () => {
  const url = 'https://api.github.com/repos/you/priv';
  assert.equal(bash(`curl -sd '{"private":false}' ${url}`, '/work/priv'), 'deny');
  assert.equal(bash(`curl -d'{"visibility":"public"}' ${url}`, '/work/priv'), 'deny');
  assert.equal(bash(`curl -d@body.json ${url}`, '/work/priv'), 'ask');
  assert.equal(bash(`curl -sXPATCH ${url}`, '/work/priv'), 'ask');
  assert.equal(bash(`curl -sSLX DELETE ${url}`, '/work/priv'), 'ask');
  assert.equal(bash(`curl -sSfL -o data.json ${url}`, '/work/priv'), null);
  assert.equal(bash(`curl -sH 'Accept: application/json' -odX.json ${url}`, '/work/priv'), null);
  assert.equal(bash('curl -sG -d q=guard https://api.github.com/search/repositories', '/work/priv'), null);
});
test('env -C and sudo -D run the command in another directory', () => {
  for (const wrap of ['env -C /work/pub', 'env -C/work/pub', 'env --chdir=/work/pub', 'env --chdir /work/pub', 'sudo -D /work/pub', 'sudo --chdir=/work/pub']) {
    assert.equal(bash(`${wrap} git push`, '/work/priv'), 'ask', wrap);
  }
  assert.equal(bash("env -C /work/pub bash -c 'git push'", '/work/priv'), 'ask');
  assert.equal(bash("echo 'git push' > /tmp/f.sh; env -C /work/pub sh /tmp/f.sh", '/work/priv'), 'ask');
  assert.equal(bash("echo 'git push' > /tmp/f.sh; GIT_DIR=/work/pub/.git sh /tmp/f.sh", '/work/priv'), 'ask');
  assert.equal(bash('env -C /work/priv git push', '/work/pub'), null);
  // Only that command moves.
  assert.equal(bash('env -C /work/priv git status; git push', '/work/pub'), 'ask');
});
test('git --git-dir and GIT_DIR choose the repository', () => {
  for (const command of [
    'git --git-dir /work/pub/.git push',
    'git --git-dir=/work/pub/.git push',
    'GIT_DIR=/work/pub/.git git push',
    'env GIT_DIR=/work/pub/.git git push',
    'export GIT_DIR=/work/pub/.git; git push',
    "GIT_DIR=/work/pub/.git bash -c 'git push'",
    'git --git-dir="$D" push',
  ]) assert.equal(bash(command, '/work/priv'), 'ask', command);
  assert.equal(pwsh("$env:GIT_DIR = '/work/pub/.git'; git push", '/work/priv'), 'ask');
  assert.equal(bash('git --git-dir=/work/priv/.git push', '/work/pub'), null);
  assert.equal(bash('GIT_DIR=/work/priv/.git git push', '/work/pub'), null);
});
test('GIT_DIR ends where the shell ends it', () => {
  assert.equal(bash('GIT_DIR=/work/priv/.git git status; git push', '/work/pub'), 'ask');
  assert.equal(bash('(export GIT_DIR=/work/priv/.git); git push', '/work/pub'), 'ask');
  assert.equal(bash("bash -c 'export GIT_DIR=/work/priv/.git'; git push", '/work/pub'), 'ask');
  assert.equal(bash('export GIT_DIR=/work/priv/.git; unset GIT_DIR; git push', '/work/pub'), 'ask');
  assert.equal(pwsh("$env:GIT_DIR = '/work/priv/.git'; $env:GIT_DIR = $null; git push", '/work/pub'), 'ask');
});
test('GH_REPO chooses the repository of gh commands', () => {
  assert.equal(bash('GH_REPO=you/pub gh pr create --fill', '/work/priv'), 'ask');
  assert.equal(bash('export GH_REPO=you/pub; gh issue create -t x -b y', '/work/priv'), 'ask');
  assert.equal(pwsh("$env:GH_REPO = 'you/pub'; gh release create v1", '/work/priv'), 'ask');
  assert.equal(bash('GH_REPO=you/priv gh pr create --fill', '/work/pub'), null);
  assert.equal(bash('GH_REPO=you/pub gh pr create -R you/priv --fill', '/work/pub'), null);
});
test('a cd in the background or in a pipe does not change the directory after it', () => {
  assert.equal(bash('cd /work/priv & git push', '/work/pub'), 'ask');
  assert.equal(bash('cd /work/priv && git status & git push', '/work/pub'), 'ask');
  assert.equal(bash('cd /work/priv 2>&1 | cat; git push', '/work/pub'), 'ask');
  assert.equal(bash('cd /work/pub && sleep 1 & git push', '/work/priv'), null);
  assert.equal(bash('cd /work/priv && git push', '/work/pub'), null);
  assert.equal(bash('cd /work/pub && npm start & cd /work/pub; git push', '/work/priv'), 'ask');
});
test('a push URL with a port is still GitHub', () => {
  assert.equal(bash('git push ssh://git@ssh.github.com:443/you/pub.git main', '/work/priv'), 'ask');
  assert.equal(bash('git push ssh://git@github.com:22/you/pub.git main', '/work/priv'), 'ask');
  assert.equal(bash('git push https://github.com:443/you/pub main', '/work/priv'), 'ask');
  assert.equal(bash('git push ssh://git@ssh.github.com:443/you/priv.git main', '/work/pub'), null);
});
test('wrappers: stdbuf, setsid and flock run the command after them', () => {
  for (const command of [
    'stdbuf -oL git push',
    'stdbuf -o L -e 0 git push',
    'stdbuf --output=L git push',
    'setsid git push',
    'setsid -w git push',
    'flock /tmp/l git push',
    'flock -n /tmp/l git push',
    'flock -w 5 /tmp/l git push',
    "flock /tmp/l -c 'git push'",
    "flock -n /tmp/l --command 'git push'",
  ]) assert.equal(bash(command, '/work/pub'), 'ask', command);
  assert.equal(bash("flock /tmp/l -c 'gh repo edit --visibility public'", '/work/priv'), 'deny');
  assert.equal(bash('flock -n /tmp/l git push', '/work/priv'), null);
  assert.equal(bash('stdbuf -oL npm test', '/work/pub'), null);
});
test('find -exec runs a command', () => {
  assert.equal(bash("find . -name '*.md' -exec git push \\;", '/work/pub'), 'ask');
  assert.equal(bash("find . -type d -execdir git push ';'", '/work/pub'), 'ask');
  assert.equal(bash("find . -exec sh -c 'git push' \\;", '/work/pub'), 'ask');
  assert.equal(bash("find . -exec echo {} \\; -exec git push \\;", '/work/pub'), 'ask');
  assert.equal(bash("find . -name x -ok gh repo edit --visibility public \\;", '/work/priv'), 'deny');
  assert.equal(bash("find . -name '*.js' -exec grep -l 'git push' {} +", '/work/pub'), null);
  assert.equal(bash("find . -name 'git push'", '/work/pub'), null);
});
test('wsl runs a command', () => {
  assert.equal(pwsh('wsl git push', '/work/pub'), 'ask');
  assert.equal(pwsh('wsl -- git push', '/work/pub'), 'ask');
  assert.equal(pwsh('wsl.exe -d Ubuntu -u root -e git push', '/work/pub'), 'ask');
  assert.equal(pwsh("wsl bash -c 'git push'", '/work/pub'), 'ask');
  assert.equal(pwsh('wsl --cd /work/pub git push', '/work/priv'), 'ask');
  assert.equal(bash('wsl gh repo edit --visibility public', '/work/priv'), 'deny');
  assert.equal(pwsh('wsl --list --verbose; wsl --shutdown; wsl', '/work/pub'), null);
  assert.equal(pwsh('wsl ls -la', '/work/pub'), null);
});
test('gh repo sync asks when it updates a public repo', () => {
  assert.equal(bash('gh repo sync you/pub', '/work/priv'), 'ask');
  assert.equal(bash('gh repo sync you/pub --source other/x --branch main', '/work/priv'), 'ask');
  assert.equal(bash('gh repo sync you/priv', '/work/pub'), null);
  // Without a destination it only updates the local clone.
  assert.equal(bash('gh repo sync', '/work/pub'), null);
});
test('gh workflow, run and label: reading is quiet, changing a public repo asks', () => {
  for (const command of [
    'gh workflow run ci.yml', 'gh workflow disable ci.yml', 'gh workflow enable ci.yml',
    'gh run rerun 1', 'gh run cancel 1', 'gh run delete 1', 'gh label create bug', 'gh label delete bug --yes',
  ]) {
    assert.equal(bash(command, '/work/pub'), 'ask', command);
    assert.equal(bash(command, '/work/priv'), null, command);
  }
  for (const command of [
    'gh workflow list', 'gh workflow view ci.yml', 'gh run list', 'gh run view 1 --log', 'gh run watch 1',
    'gh run download 1', 'gh label list',
  ]) assert.equal(bash(command, '/work/pub'), null, command);
  assert.equal(bash('gh workflow run ci.yml -R you/pub', '/work/priv'), 'ask');
});
test('git subtree push is a push', () => {
  assert.equal(bash('git subtree push --prefix=dist origin gh-pages', '/work/pub'), 'ask');
  assert.equal(bash('git subtree --prefix=dist push origin gh-pages', '/work/pub'), 'ask');
  assert.equal(bash('git subtree --prefix dist push origin gh-pages', '/work/pub'), 'ask');
  assert.equal(bash('git subtree push -P dist https://github.com/you/pub.git main', '/work/priv'), 'ask');
  assert.equal(bash('git subtree push --prefix=dist origin gh-pages', '/work/priv'), null);
  assert.equal(bash('git subtree split --prefix=push; git subtree pull --prefix=lib up main', '/work/pub'), null);
});
test('variables: everyday forms found in real use stay quiet', () => {
  // Same as `eval "$(node env.mjs)"`, the usual way to load settings a program prints.
  assert.equal(bash('ENV=$(node env.mjs) && eval "$ENV" && unset ENV', '/work/pub'), null);
  assert.equal(bash('eval "$(ssh-agent -s)"', '/work/pub'), null);
  // $f is an argument inside $( … ), not the command.
  assert.equal(bash('n=$(cat $f | grep -c x); echo $n', '/work/pub'), null);
  assert.equal(bash('for f in *; do b=$(basename $f); done', '/work/pub'), null);
  assert.equal(bash('A=$(echo $S | cut -d" " -f1)', '/work/pub'), null);
  // "github" in the path of another API.
  assert.equal(bash('curl -X POST "$B/applications/private-github-app" -d @app.json', '/work/pub'), null);
});
test('variables: the same forms still ask when they push', () => {
  assert.equal(bash('ENV=$(echo "git push"); eval "$ENV"', '/work/pub'), 'ask');
  assert.equal(bash('n=$(git push); echo $n', '/work/pub'), 'ask');
  assert.equal(bash('A=1 $CMD', '/work/pub'), 'ask');
  assert.equal(bash('curl -X POST "$B/repos/you/pub/issues" -d @i.json', '/work/priv'), 'ask');
  assert.equal(bash('curl -X POST "$GH_API/gists" -d @i.json', '/work/priv'), 'ask');
});

// --- 0.2.0: what the review of these fixes found ---
test('many appends and values do not slow the guard down', () => {
  const start = Date.now();
  const bashAppends = Array.from({ length: 40 }, (_, i) => `A+=" --opt${i}"`).join('\n');
  assert.equal(bash(`A=x\n${bashAppends}\ngit push`, '/work/pub'), 'ask');
  const psAppends = Array.from({ length: 40 }, (_, i) => `$a += ' --opt${i}'`).join('\n');
  assert.equal(pwsh(`$a = 'x'\n${psAppends}\ngit push`, '/work/pub'), 'ask');
  // The hook has 30 seconds; a hook that times out does not stop the command.
  assert.ok(Date.now() - start < 5000, `${Date.now() - start} ms`);
});
test('a command too complex to follow to the end fails closed', () => {
  // Every value runs a shell that tries every value again.
  const values = Array.from({ length: 30 }, (_, i) => `'bash -c "$A" ${i}'`).join(' ');
  assert.throws(() => bash(`for A in ${values}; do bash -c "$A"; done; git status`, '/work/pub'), /too complex/);
});
test('a # inside nested quotes, ${…} or [[ … ]] is not a comment', () => {
  for (const command of [
    'git commit -m "$(printf "fix: issue #12")" && git push',
    'T="$(git log -1 --format="%h # %s")"; git push',
    'line=${line%% #*}; git push',
    'while read -r d; do [[ $d =~ ^(#|$) ]] && continue; git push; done < l.txt',
    'X="$(grep "it\'s" f)"; git push',
  ]) assert.equal(bash(command, '/work/pub'), 'ask', command);
  assert.equal(bash('echo "$(printf "issue #12")"; gh repo edit --visibility public', '/work/priv'), 'deny');
  assert.equal(pwsh('Write-Host "Closes $(Get-Title "issue #12")"; git push', '/work/pub'), 'ask');
  assert.equal(pwsh('Write-Host "$(Get-Title "issue #12")"; gh repo edit --visibility public', '/work/priv'), 'deny');
  // Real comments after such text are still dropped.
  assert.equal(bash('echo "$(printf "issue #12")" # git push\n[[ $a =~ b ]] # git push', '/work/pub'), null);
});
test('a cd inside a group that reads a pipe holds inside the group', () => {
  assert.equal(bash('tar cf - . | (cd /work/pub && tar xf - && git add -A && git push)', '/work/priv'), 'ask');
  assert.equal(bash('echo y | { cd /work/pub; git push; }', '/work/priv'), 'ask');
  assert.equal(bash('echo y | { cd /work/priv; cat; }; git push', '/work/pub'), 'ask');
  assert.equal(bash('{ cd /work/priv; ls; } | cat; git push', '/work/pub'), 'ask');
  assert.equal(bash('{ cd /work/priv; ls; } & git push', '/work/pub'), 'ask');
  assert.equal(bash('{ cd /work/pub; ls; }; git push', '/work/priv'), 'ask');
});
test('a background command inside a group stays in the group', () => {
  assert.equal(bash('cd /work/pub && { npm start & } && git push', '/work/priv'), 'ask');
  assert.equal(bash('cd /work/pub && (npm start & sleep 1; git push)', '/work/priv'), 'ask');
  assert.equal(bash('cd /work/pub && read -r a <&3 && git push', '/work/priv'), 'ask');
});
test('a cd in a case branch leaves the directory after esac unknown', () => {
  assert.equal(bash('case "$1" in a) cd /work/priv;; esac; git push', '/work/pub'), 'ask');
  assert.equal(bash('case "$1" in a) cd /work/pub; git push;; esac', '/work/priv'), 'ask');
  assert.equal(bash('case "$1" in a) cd /work/pub;; b) git push;; esac', '/work/priv'), null);
  assert.equal(bash('case "$1" in a) echo a;; esac; git push', '/work/priv'), null);
});
test('"$(cat <<EOF)" is text only as an argument of git and gh', () => {
  const doc = (body) => `"$(cat <<'EOF'\n${body}\nEOF\n)"`;
  const python = "subprocess.run(['git', 'push'])\nos.system('git push')";
  for (const program of ['python3 -c', 'node -e', 'ssh host', 'docker exec c sh -c', 'bash -c', 'eval']) {
    assert.equal(bash(`${program} ${doc(python)}`, '/work/pub'), 'ask', program);
  }
  assert.equal(bash(`python3 -c ${doc("os.system('gh repo edit --visibility public')")}`, '/work/priv'), 'deny');
  assert.equal(bash(`bash -lc 'git commit -m "$(cat <<EOF\nfix: a\n\nbody\nEOF\n)" && git push'`, '/work/pub'), 'ask');
  assert.equal(bash(`echo '"$(cat <<E\n'; git push; echo '\nE\n)"'`, '/work/pub'), 'ask');
  assert.equal(bash(`gh pr create --title x --body ${doc('Then run git push.')}`, '/work/priv'), null);
  assert.equal(bash(`gh api graphql -f query=${doc('query { viewer { login } }')}`, '/work/priv'), null);
});
test('a substitution in the word of a case runs', () => {
  assert.equal(bash('case "$(git push 2>&1)" in *rejected*) echo no;; esac', '/work/pub'), 'ask');
  assert.equal(bash('case $(gh repo edit --visibility public) in *) echo no;; esac', '/work/priv'), 'deny');
  assert.equal(bash('case "$(git status)" in *clean*) echo ok;; esac', '/work/pub'), null);
});
test('curl and wget as PowerShell aliases take -Method and -Body', () => {
  const url = 'https://api.github.com/repos/you/priv';
  for (const tool of ['curl', 'wget']) {
    assert.equal(pwsh(`${tool} ${url} -Method Patch -Body '{"private":false}'`, '/work/priv'), 'deny', tool);
    assert.equal(pwsh(`${tool} -Uri ${url}/issues -Meth Post -Body $b`, '/work/priv'), 'ask', tool);
    assert.equal(pwsh(`${tool} ${url}`, '/work/priv'), null, tool);
  }
});
test('an exported GIT_DIR or GH_REPO can add a question, never remove one', () => {
  for (const command of [
    "$env:GH_REPO = 'you/priv'; gh pr list; Remove-Item Env:GH_REPO; gh pr create --fill",
    "$env:GIT_DIR = '/work/priv/.git'; git status; Remove-Item Env:GIT_DIR; git push",
  ]) assert.equal(pwsh(command, '/work/pub'), 'ask', command);
  for (const command of [
    'export GIT_DIR=/work/priv/.git | cat; git push',
    'export GIT_DIR=/work/priv/.git; env -u GIT_DIR git push',
    'export GIT_DIR=/work/priv/.git; export -n GIT_DIR; git push',
    'if [ -n "$X" ]; then export GIT_DIR=/work/priv/.git; fi; git push',
    // gh repo commands do not read GH_REPO.
    'export GH_REPO=you/priv; gh repo edit --description x',
    'GH_REPO=you/priv gh repo archive',
  ]) assert.equal(bash(command, '/work/pub'), 'ask', command);
});
test('Start-Process takes its arguments as an array', () => {
  assert.equal(pwsh('Start-Process gh -ArgumentList @("repo","create","x","--public")', '/work/priv'), 'deny');
  assert.equal(pwsh("Start-Process git -ArgumentList @('push', 'origin') -Wait", '/work/pub'), 'ask');
  assert.equal(pwsh("Start-Process git -ArgumentList ('push') -Wait", '/work/pub'), 'ask');
});
test('a subshell after a keyword is read', () => {
  assert.equal(bash('if true; then (git push); fi', '/work/pub'), 'ask');
  assert.equal(bash('for d in a b; do (cd "$d" && git push); done', '/work/priv'), 'ask');
  assert.equal(bash('for d in a; do (cd /work/pub && git push); done; git push', '/work/priv'), 'ask');
  assert.equal(bash('if true; then (cd /work/priv && git status); fi; git push', '/work/pub'), 'ask');
  assert.equal(bash('if true; then (git push); fi', '/work/priv'), null);
});
test('scripts written from a list or to a file named by a variable', () => {
  assert.equal(pwsh("'git add -A', 'git push' | Set-Content p.ps1; ./p.ps1", '/work/pub'), 'ask');
  assert.equal(pwsh("$f = 'p.ps1'; Set-Content $f 'git push'; & $f", '/work/pub'), 'ask');
  assert.equal(pwsh("$f = 'p.ps1'; Set-Content $f 'git push'; ./p.ps1", '/work/pub'), 'ask');
  assert.equal(bash("f=x.sh; echo 'git push' > $f; sh x.sh", '/work/pub'), 'ask');
  assert.equal(pwsh("$c = 'npm test'; Set-Content t.ps1 $c; ./t.ps1", '/work/priv'), null);
  assert.equal(pwsh("$c = 'git push'; Set-Content t.ps1 $c; ./t.ps1", '/work/pub'), 'ask');
  assert.equal(pwsh('Set-Content t.ps1 $c; ./t.ps1', '/work/priv'), 'ask');
});
test('other spellings: f () with a space, wsl --option=value, many loop values', () => {
  assert.equal(bash('f () { git push; }; f', '/work/pub'), 'ask');
  assert.equal(pwsh('wsl --distribution=Ubuntu git push', '/work/pub'), 'ask');
  const items = Array.from({ length: 12 }, (_, i) => `"npm run t${i}"`).join(' ');
  assert.equal(bash(`for c in ${items} "git push"; do $c; done`, '/work/pub'), 'ask');
  assert.equal(bash(`for c in ${items}; do $c; done`, '/work/pub'), null);
  // Every combination of two variables, not only the matching positions.
  assert.equal(bash('for g in git ls; do for v in status push; do $g $v; done; done', '/work/pub'), 'ask');
});
test('a known or clearly unrelated variable does not ask', () => {
  assert.equal(bash("Q='query { viewer { login } }'; gh api graphql -f query=\"$Q\"", '/work/priv'), null);
  assert.equal(pwsh("$q = 'query { viewer { login } }'; gh api graphql -f query=$q", '/work/priv'), null);
  assert.equal(bash('URL=http://localhost:3000; curl -X POST "$URL/repos" -d @a.json', '/work/priv'), null);
  assert.equal(pwsh('$adb = Join-Path $sdk "adb.exe"; & $adb push app.apk /sdcard/', '/work/priv'), null);
  assert.equal(bash('$DOCKER push registry.example.com/app:1', '/work/priv'), null);
  assert.equal(pwsh('$cmd = "npm run $task"; Invoke-Expression $cmd', '/work/priv'), null);
  // …but these may be git.
  assert.equal(bash('GIT=$(command -v git); $GIT push', '/work/pub'), 'ask');
  assert.equal(pwsh('$g = (Get-Command git).Source; & $g push', '/work/pub'), 'ask');
  assert.equal(pwsh('$cmd = "git push $remote"; Invoke-Expression $cmd', '/work/pub'), 'ask');
});
test('a substitution in the argument of cd runs', () => {
  assert.equal(bash('cd "$(git push >&2; pwd)"', '/work/pub'), 'ask');
  assert.equal(bash('cd "$(git rev-parse --show-toplevel)"', '/work/pub'), null);
});
test('a substitution in an assignment runs', () => {
  assert.equal(bash('OUT="$(git push 2>&1)"; echo "$OUT"', '/work/pub'), 'ask');
  assert.equal(bash('OUT="$(gh repo edit --visibility public)"', '/work/priv'), 'deny');
  assert.equal(bash('OUT="$(git status)"; echo "$OUT"', '/work/pub'), null);
  // A message kept in a variable is text until something runs it.
  const doc = `"$(cat <<'EOF'\nthen git push\nEOF\n)"`;
  assert.equal(bash(`MSG=${doc}; git commit -m "$MSG"`, '/work/pub'), null);
  assert.equal(bash(`CMD=${doc.replace('then ', '')}; bash -c "$CMD"`, '/work/pub'), 'ask');
});
test('a cd inside $( … ) counts for the commands after it in there', () => {
  assert.equal(bash('OUT=$(cd /work/pub && git push 2>&1)', '/work/priv'), 'ask');
  assert.equal(bash('echo $(cd /work/pub; ls; git push)', '/work/priv'), 'ask');
  assert.equal(bash('OUT=$(ls $(pwd) && cd /work/pub && git push)', '/work/priv'), 'ask');
  // It ends with the substitution.
  assert.equal(bash('OUT=$(cd /work/pub && ls); git push', '/work/priv'), null);
  assert.equal(bash('OUT=$(cd /work/priv && ls); git push', '/work/pub'), 'ask');
});

test('a cd inside a PowerShell $( … ) moves the session', () => {
  assert.equal(pwsh('Write-Host "$(cd /work/pub)"; git push', '/work/priv'), 'ask');
  assert.equal(pwsh('Write-Host "$(Get-Date)"; git push', '/work/priv'), null);
});

test('comments and case patterns inside $( … ) do not end it early', () => {
  assert.equal(pwsh('Write-Host "$(# it\'s a note\nls)"; [void](git push)', '/work/pub'), 'ask');
  assert.equal(bash('echo "$(ls || case "$1" in a) git push;; *) echo no;; esac)"', '/work/pub'), 'ask');
  assert.equal(bash('echo "$(git log | grep -c case) in main"; ls', '/work/pub'), null);
});

test('a cd to a computed directory leaves the directory unknown', () => {
  assert.equal(bash('cd "$(pwd)/../pub" && git push', '/work/priv'), 'ask');
  assert.equal(bash('cd $(git rev-parse --show-toplevel || pwd); git push', '/work/priv'), 'ask');
  assert.equal(bash('cd $(git rev-parse --show-toplevel || pwd); git status', '/work/priv'), null);
});

test('a here-string inside a PowerShell $( … ) is skipped as text', () => {
  const nested = `Write-Host "$($t = @'\nit's one\n'@\nls)"`;
  assert.equal(pwsh(`[void](git push); ${nested}`, '/work/pub'), 'ask');
  assert.equal(pwsh(`[void](git status); ${nested}`, '/work/pub'), null);
});

test('PowerShell groups are opened even when the end of the command cannot be read', () => {
  assert.equal(pwsh('[void](git push); Write-Host "$(', '/work/pub'), 'ask');
});

test('a commit message inside a quoted $( … ) does not hide the command after it', () => {
  const msg = (body) => `"$(cat <<'EOF'\n${body}\nEOF\n)"`;
  assert.equal(bash(`OUT="$(git commit -m ${msg('it\'s "x" (y)')} && git push 2>&1)"`, '/work/pub'), 'ask');
  assert.equal(bash(`echo "$(git add . ; git commit -m ${msg('fix')}; gh release create v1)"`, '/work/pub'), 'ask');
  assert.equal(bash(`OUT="$(git commit -m ${msg('then git push')})"`, '/work/pub'), null);
  assert.equal(bash(`OUT="$(bash -c ${msg('git push')})"`, '/work/pub'), 'ask');
});

test('a subshell inside another group is opened', () => {
  for (const c of ['{ (git push); }', '( (git push) )', 'ls | { (git push); }', '{ ( (git push origin main) ) ; }']) {
    assert.equal(bash(c, '/work/pub'), 'ask', c);
    assert.equal(bash(c, '/work/priv'), null, c);
  }
  assert.equal(bash('{ (cd /work/pub && git push); }', '/work/priv'), 'ask');
  assert.equal(bash('{ (cd /work/pub && ls); }; git push', '/work/priv'), null);
});

test('a command continued on the next line is one command', () => {
  assert.equal(bash('git init && \\\ngh repo create x --public --source .'), 'deny');
  assert.equal(bash('gh repo create x \\\n  --public --source .'), 'deny');
  assert.equal(bash('git add -A && \\\n  git commit -m "x" && \\\n  git push origin main', '/work/pub'), 'ask');
  assert.equal(bash('cd /work/pub && \\\r\n  git push', '/work/priv'), 'ask');
  assert.equal(bash('OUT="$(git \\\n  push)"', '/work/pub'), 'ask');
  assert.equal(bash("bash -c 'git \\\n push'", '/work/pub'), 'ask');
  assert.equal(bash('git push \\\n  origin main', '/work/priv'), null);
  assert.equal(bash('ls \\\n  # git push\nls', '/work/pub'), null);
  assert.equal(pwsh('git `\n  push `\r\n  origin main', '/work/pub'), 'ask');
  assert.equal(pwsh('gh repo create x `\n  --public', '/work/priv'), 'deny');
  assert.equal(pwsh('if ($x) { git `\n  push }', '/work/pub'), 'ask');
  assert.equal(pwsh('git push `\n  origin main', '/work/priv'), null);
});

test('a case branch after ;; on its own line is found', () => {
  assert.equal(bash('case "$1" in\n  a)\n    echo 1\n    ;;\n  *) git push ;;\nesac', '/work/pub'), 'ask');
  assert.equal(bash('case "$1" in\n  a) echo 1; ;;\n  p) gh repo create x --public ;;\nesac'), 'deny');
  assert.equal(bash('case "$1" in\n  a) echo 1 # not\n  ;;\n  *) git push ;;\nesac', '/work/pub'), 'ask');
  assert.equal(bash('case "$1" in a|b) cd /work/pub; git push ;; esac', '/work/priv'), 'ask');
});

test('a quoted file name in a redirection is read', () => {
  const write = (name) => `cat > ${name} <<'EOF'\ngh repo create x --public\nEOF\n`;
  assert.equal(bash(`${write('"run.sh"')}bash run.sh`), 'deny');
  assert.equal(bash(`${write("'run.sh'")}bash "run.sh"`), 'deny');
  assert.equal(bash(`${write('"$S/run.sh"')}bash "$S/run.sh"`), 'deny');
  assert.equal(bash(`${write('"run.sh"')}ls`), null);
  assert.equal(bash('git push>push.log 2>&1', '/work/pub'), 'ask');
  assert.equal(bash('git push 2>&1', '/work/priv'), null);
});

test('slow lookups stop before the hook times out', () => {
  const dirs = Array.from({ length: 40 }, (_, i) => `r${i}`).join(' ');
  let clock = 0;
  let calls = 0;
  const run = (cmd) => { calls++; clock += cmd === 'gh' ? 1000 : 100; return { code: 1, stdout: '' }; };
  const call = { tool_name: 'Bash', tool_input: { command: `for r in ${dirs}; do git -C $r push; gh pr merge 1 -R you/$r; done` }, cwd: '/work/priv' };
  const result = decide(call, { run, home: '/home/you', now: () => clock });
  assert.equal(result.decision, 'ask');
  assert.ok(clock <= 16000, `${calls} lookups, ${clock} ms`);
});

test('the default of an unset variable is a possible value', () => {
  assert.equal(bash('GIT="${GIT_BIN:-git}"\n"$GIT" push origin main', '/work/pub'), 'ask');
  assert.equal(bash('${GIT:-git} push', '/work/pub'), 'ask');
});

test('a splatted PowerShell web request to GitHub is read', () => {
  const call = (uri, method, body) => `$p = @{\n  Uri = '${uri}'\n  Method = '${method}'\n  Body = '${body}'\n}\nInvoke-RestMethod @p`;
  assert.equal(pwsh(call('https://api.github.com/repos/you/priv', 'Patch', '{"private":false}')), 'deny');
  assert.equal(pwsh(call('https://api.github.com/repos/you/priv/issues', 'Post', '{}')), 'ask');
  assert.equal(pwsh(call('https://api.github.com/repos/you/priv', 'Get', '')), null);
  assert.equal(pwsh(call('https://api.example.com/x', 'Post', '{"private":false}')), null);
});

test('a cd in a function body leaves the directory unknown', () => {
  assert.equal(bash('cleanup() {\n cd /work/priv\n}\ntrap cleanup EXIT\ngit push', '/work/pub'), 'ask');
  assert.equal(bash('f() { echo hi; }\nf\ngit push', '/work/priv'), null);
  assert.equal(bash('echo y | if cd /work/pub; then git push; fi', '/work/priv'), 'ask');
});

test('a cd in a subshell after a keyword does not make a later push ask', () => {
  assert.equal(bash('time (cd sub && make); git push', '/work/priv'), null);
  assert.equal(bash('f() (cd sub && make); git push', '/work/priv'), null);
  assert.equal(bash('x=$( { cd sub; ls; } ); git push', '/work/priv'), null);
});

test('a substitution in a push to a private repo does not ask by itself', () => {
  assert.equal(bash('git push -u origin "$(git branch --show-current)"', '/work/priv'), null);
  assert.equal(bash('git push -u origin "$(git branch --show-current)"', '/work/pub'), 'ask');
  assert.equal(bash('git status "$(git push)"', '/work/pub'), 'ask');
});

test('a continued line inside $( … ) in a PowerShell string is one command', () => {
  assert.equal(pwsh('Write-Host "$(git `\n  push origin main)"', '/work/pub'), 'ask');
  assert.equal(pwsh('Write-Host "$(gh repo create x `\r\n  --public)"'), 'deny');
  assert.equal(pwsh('Write-Host "$(git `\n  status)"', '/work/pub'), null);
});

test('a push to a computed address asks', () => {
  for (const c of [
    'git push https://x-access-token:$(gh auth token)@github.com/you/pub.git HEAD:main',
    'git push "https://github.com/you/$(basename "$PWD").git" main',
    'git push --repo="https://github.com/$(gh api user -q .login)/pub.git" main',
    'git push https://`hostname`/you/pub.git',
    'git -C $(git rev-parse --show-toplevel) push origin main',
    'git submodule foreach git push origin $(git branch --show-current)',
  ]) assert.equal(bash(c, '/work/pub'), 'ask', c);
  assert.equal(pwsh('git push "https://github.com/you/$(Split-Path -Leaf .).git"', '/work/pub'), 'ask');
  assert.equal(pwsh('git -C $(git rev-parse --show-toplevel) push', '/work/pub'), 'ask');
  assert.equal(bash('git push "https://gitlab.com/you/$(basename "$PWD").git" main', '/work/pub'), null);
  assert.equal(bash('git push https://x:$(cat token)@github.com/you/priv.git', '/work/pub'), null);
  assert.equal(bash('git push origin $(git branch --show-current)', '/work/priv'), null);
});

test('a function body on the next line is one too', () => {
  assert.equal(bash('cleanup()\n{\n  cd /work/priv\n}\ngit push', '/work/pub'), 'ask');
  assert.equal(bash('function f() {\n  cd /work/priv\n}\ngit push', '/work/pub'), 'ask');
  assert.equal(bash('function f()\n{\n  ls\n}\ngit push', '/work/priv'), null);
});

test('&> glued to a word is a redirection', () => {
  assert.equal(bash('git push&>push.log', '/work/pub'), 'ask');
  assert.equal(bash('git push&>push.log', '/work/priv'), null);
});

test('a splatted request may give its method apart, and may go to another API', () => {
  const params = (host) => `$p = @{ Uri='https://${host}/repos/you/priv'; Headers=$h }\n`;
  assert.equal(pwsh(`${params('api.github.com')}Invoke-RestMethod @p -Method Patch -Body '{"private":false}'`), 'deny');
  assert.notEqual(pwsh(`${params('api.example.com')}irm https://api.github.com/user\nInvoke-RestMethod @p -Method Patch -Body '{"private":false}'`), 'deny');
});

test('a backtick at the end of a line of Bash text joins nothing', () => {
  const body = 'gh pr create --title x --body-file - <<\'EOF\'\n- wraps `git`\n- push is not affected\nEOF';
  assert.equal(bash(body, '/work/priv'), null);
});

test('a computed argument inside a PowerShell block stays in its command', () => {
  for (const c of [
    'if ($true) { git -C $(echo /work/pub) push }',
    '[void](git -C $(echo /work/pub) push)',
    'try { git -C (Resolve-Path ../pub) push } catch { }',
    'foreach ($i in 1..2) { git push "https://github.com/you/$(echo pub).git" }',
    'if ($true) { git log $(git push) }',
  ]) assert.equal(pwsh(c, '/work/pub'), 'ask', c);
  assert.equal(pwsh('if ($true) { git -C (Resolve-Path ../pub) status }', '/work/pub'), null);
  assert.equal(pwsh('if ($true) { git push origin (git branch --show-current) }', '/work/priv'), null);
});

test('${x%% #*} and [[ … ]] inside a quoted $( … ) hold no comment', () => {
  assert.equal(bash('OUT="$(a=${b%% #*}; case "$1" in\n  q)\n    ls\n    ;;\n  a|b) ls ;;\nesac && git commit -m "x" && git push)"', '/work/pub'), 'ask');
  assert.equal(bash('OUT="$(a=${b%% #*}; echo "x"; git push)"', '/work/pub'), 'ask');
  assert.equal(bash('OUT="$([[ $a =~ ^(#|x) ]] && echo "x" && git push)"', '/work/pub'), 'ask');
  assert.equal(bash('OUT="$(a=${b%% #*}; echo "x"; git log)"', '/work/pub'), null);
});

test('a case inside $( … ) is read branch by branch', () => {
  const inCase = (c) => `OUT=$(case "$1" in\n  q)\n    ls\n    ;;\n  a|b) ${c} ;;\nesac)`;
  assert.equal(bash(inCase('gh repo edit --visibility public'), '/work/priv'), 'deny');
  assert.equal(bash(inCase('git push'), '/work/pub'), 'ask');
  assert.equal(bash(`${inCase('cd /work/pub')}; git push`, '/work/priv'), null);
  assert.equal(bash(inCase('git status'), '/work/pub'), null);
});
