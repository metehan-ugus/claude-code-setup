# Roadmap

## 1. Skeleton and principles
Acceptance: repo exists (private), README explains what this is and how to read
it, CLAUDE.md states the generalization rules.
- [x] .gitignore, .gitattributes, CLAUDE.md, ROADMAP.md, README skeleton
- [x] README: "Principles" section (why each piece exists, what it guards against)
- [x] Decide license (MIT, added in milestone 6)

## 2. GitHub guard with tests
Acceptance: `hooks/github-guard.js` runs on Node 18+ with no dependencies;
`node --test` passes on Windows and macOS; every block/allow rule has a test.
- [x] Copy hook from the live setup and strip personal data (messages in English, no names)
- [x] Port the existing test suite to `node:test` (real names replaced with placeholders)
- [x] Add `package.json` with `test` script (no dependencies)
- [x] Choose lint/format approach and record it in CLAUDE.md
- [x] Example `settings.json` snippet that wires the hook
- [x] README section: what the guard blocks and why
- [x] Heredoc bodies written by `cat`/`tee` are data; bodies fed to a shell are
  analysed; bodies fed to other programs stay cautious (tests first)
- [x] Update the installed copies of the hook from this repo (0.1.3 on both
  machines; later versions follow each release)

## 3. Layered CLAUDE.md
Acceptance: a root example and at least one project example that show how the
layers combine; no personal or client data.
- [x] Generalized root CLAUDE.md
- [x] Generalized project CLAUDE.md
- [x] Generalized user CLAUDE.md (`~/.claude/CLAUDE.md`)
- [x] Short doc on how the layers are loaded and when to use each

## 4. Custom commands (skills)
Acceptance: each skill is generalized, has a one-paragraph explanation and
works without the author's private tools.
- [x] Pick which skills to include (`brief`, `workshop`, `workspace`)
- [x] Generalize each one (placeholders for ids, paths, accounts)
- [x] Index of skills in README (`skills/README.md`, linked from the main README)

## 5. Scheduled tasks and architecture
Acceptance: templates run on both machines' schedulers or are clearly marked;
one architecture diagram shows how the pieces fit.
- [x] Scheduled-task templates with placeholders (cloud tasks; local use is
  described in `scheduled-tasks/README.md`)
- [x] Architecture diagram (Mermaid or SVG) and short explanation
- [x] Note on the two-machine split (heavy work vs. always-on)

## 6. Mistakes log, secret scan, publishing
Acceptance: gitleaks scan of the full history is clean; checklist is complete;
owner decides on visibility. Split in two: 6a prepared the content in the
private working repo, 6b made this repo from it with a cleaned history. The
working repo stays private.
See [`docs/publishing.md`](docs/publishing.md).

### 6a. Content and checks
- [x] `docs/mistakes.md`: what broke while building this and how it was fixed
- [x] Choose and add a license (MIT) and `CHANGELOG.md`
- [x] CI workflow: tests and lint on Ubuntu, Windows and macOS, Node 18 and
  22 (checked with `actionlint`)
- [x] Remove the "Private context" section from CLAUDE.md (moved to the
  git-ignored `CLAUDE.local.md`)
- [x] README: quick start, license section (CI badge after the first green run)
- [x] gitleaks scan of full git history and working tree, findings resolved
- [x] Grep for personal names, client names, hostnames, user paths, UUIDs
- [x] Publishing checklist in `docs/publishing.md`

### 6b. Clean repo and release
- [x] CI can be started by hand (`workflow_dispatch`)
- [x] Clean copy: full history rewritten with `git filter-repo` (private
  section removed from `CLAUDE.md`, noreply e-mail, Conventional Commits);
  final tree identical to the working repo
- [x] Every commit scanned with the word search and gitleaks; tests and lint
  pass on the final tree
- [x] Release prep: CHANGELOG `0.1.0` with date, annotated tag `v0.1.0`
- [x] Rename the working repo (stays private) and create a new public repo
  with the original name from the clean copy
- [x] Check the new repo (README, license, commit e-mail, tag)
- [x] Owner decides on visibility: public
- [x] First green CI run on all six jobs; CI badge back in the README

## Guard false alarms and flag spellings (0.1.2)
Acceptance: a commit message that only mentions a risky command no longer
asks or denies; every spelling of a flag the guard keys on is read the way
the program reads it; every case below has a test.
- [x] Treat a quoted heredoc given to `git commit -F -` (or `git tag -F -`)
  as data ([mistake 9](docs/mistakes.md#9-the-guard-read-a-commit-message-as-a-command))
- [x] Keep analysing what the shell runs inside a message: `$(...)` and
  backticks in a double-quoted `-m "..."` or an unquoted heredoc (Bash);
  `$(...)` in double quotes and `@"..."@` (PowerShell, where the backtick
  is an escape)
- [x] Single-quoted `-m '...'` and PowerShell `@'...'@` are data
- [x] Flag spellings: pflag booleans (`--public=true`), `--flag=value`,
  PowerShell `-Param:value` and prefixes, `sh -lc`, `pwsh -EncodedCommand`
  ([mistake 10](docs/mistakes.md#10-the-guard-knew-only-one-spelling-of-a-flag))

## Guard gaps found in the 0.1.2 review (0.1.3)
Found by the reviewer sub-agent; they predate 0.1.2. Each one let a push or
another public change run without a question. Acceptance: each case below
has a test and asks.
- [x] Bash: a command after a keyword (`if …; then git push; fi`, `do`,
  `else`, `!`) and behind `timeout`, `nice -n`, `xargs`
- [x] Bash: `echo '…' | bash`, `bash -c -- '…'`,
  `git -c alias.x='!git push' x`
- [x] Bash: `cd` inside a subshell `( … )`, and `popd`
- [x] PowerShell: `$r = git push`, `(git push)`, `. { … }` and `& { … }`,
  `"…" | iex`, and `\"` (not an escape in PowerShell) in segment splitting
- [x] `gh api graphql` with the query in a file (`-F query=@file`, `--input`)
- [x] Data written first and run later: `cat > f.sh; sh f.sh`, and a
  `git commit -F -` message whose output leaves a subshell `( … ) | sh` or a
  group `{ … } > f.sh`, or that is run as `sh .git/COMMIT_EDITMSG`
- [x] What the reviewer found in these fixes: a `(` in a `#` comment read as
  a subshell, `cd -`/`popd` with nothing to go back to, `| pwsh -Command -`,
  pipes through `cat`, `tee` and `base64 -d`, functions in a `!` alias, `>>`,
  and a heredoc body given to `gh api --input -`
  ([mistake 11](docs/mistakes.md#11-the-guard-looked-for-commands-only-at-the-start))

## Guard gaps found in the 0.1.3 review (0.2.0)
Found by the reviewer sub-agent while reviewing the 0.1.3 fixes. Acceptance:
each case has a test and asks (or denies, where it makes a repo public).
- [x] PowerShell scripts written with cmdlets and then run:
  `Set-Content p.ps1 '…'; ./p.ps1`, `… | Out-File p.ps1`,
  `Get-Content p.ps1 | iex`
- [x] PowerShell blocks: `if (…) { git push }`, `try { … }`, `foreach`,
  `ForEach-Object { … }`, `Invoke-Command -ScriptBlock`, `[void](git push)`,
  `Write-Output (git push)`
- [x] Bash: `case … esac` branches, `trap '…' EXIT`, a command held in a
  variable (`$CMD`, `bash -c "$cmd"`)
- [x] Deny paths the guard cannot see: `gh alias set` then the alias, a
  GraphQL query or API URL held in a variable, httpie's positional method,
  `Start-Process gh -ArgumentList …`, curl's `-sd` and `-d@file`
- [x] The wrong directory or repo: `env -C`, `git --git-dir`, `GIT_DIR=`,
  `cd x & …` (runs in the background), and a push URL with a port
  (`ssh://git@ssh.github.com:443/…`)
- [x] Wrappers and writers not covered: `stdbuf`, `setsid`, `flock`,
  `find -exec`, `wsl`, `gh repo sync`, `gh workflow run`,
  `git subtree push`
- [x] False alarm: Claude Code's own commit form
  `git commit -m "$(cat <<'EOF' … EOF)"` asks when the message mentions a
  push
- [x] Check for new false alarms: about 32,000 commands from daily use were
  replayed through 0.1.3 and the new version. The first run asked 57 new
  questions in private repos; the final version asks 4. 300,000 damaged
  copies of those commands caused no crash.
- [x] Independent review of the fixes, and generated commands run in real
  shells with a fake `git` and `gh` to compare what ran with what the guard
  said (`docs/mistakes.md`, entry 13)
- [x] Second review: continued lines, `;;` on its own line, quoted file names
  in redirections, a time limit on the lookups, and addresses or directories
  the command computes (`git -C $(…) push`)

## Next: gaps found while fixing these
Seen while working on 0.2.0 and left out of it. Same acceptance: a failing
test first, then a decision of ask or deny.
- [ ] SSH host aliases: a remote such as `git@github-work:you/repo.git` is not
  recognised as GitHub, so a push to it passes
- [ ] Git aliases already in the git config (`git config alias.p push`, then
  `git p`)
- [ ] A shell on another machine: `ssh host 'git push'`
- [ ] Scripts the guard loses track of: renamed (`mv f.sh g.sh; sh g.sh`),
  written with a .NET call (`[IO.File]::WriteAllText`), or read back with
  `bash -c "$(cat f.sh)"`
- [ ] Commands in a Bash array (`"${cmd[@]}"`) or built with
  `[scriptblock]::Create`
- [ ] A `cd` in only one branch of an `if` or after `||`: the guard assumes it
  happened, so the push after it is checked in that directory only
- [ ] Commands in `$( … )` are matched with patterns instead of being parsed.
  So `out=$(git push)` asks in a private repo too, and inside a quoted
  `"$( … )"` a push after another quoted `$( … )` can be missed
- [ ] False deny: a PR body given as `--body-file - <<EOF` that contains
  `"private": false`
- [ ] Commands nested more than three shells deep pass without a question

## 7. Sub-agent example (optional)
Not required for applications; revisit after milestones 1–6 are done.
Acceptance: one generalized sub-agent with a short explanation of when to use
it and what it must not do.
- [ ] Pick one: independent verifier or code-review agent
- [ ] Generalize it (no private tools, ids or paths)
- [ ] README entry and a note on how it fits the architecture
