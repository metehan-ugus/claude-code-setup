# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] - 2026-12-24

### Added

- GitHub guard: unattended mode. While `unattended.json` next to the hook holds
  a time in the future, a question becomes a denial that tells the assistant to
  skip the step and report it, so an autonomous run does not stop at a prompt
  nobody answers.

### Security

The gaps the reviewer found during 0.1.3, and those found while reviewing
their fixes. Each let a push or another public change run without a question, or
a repo become public without a deny.

- GitHub guard: a command that continues on the next line (a backslash at the
  end of the line in Bash, a backtick in PowerShell) is read as one command.
  In every earlier version, `git add -A && \` with the push on the next line
  passed.
- GitHub guard: PowerShell commands inside any block or group are found
  (`if (…) { git push }`, `try`, `foreach`, `ForEach-Object`,
  `Invoke-Command`, `[void](…)`), and so is a script written with
  `Set-Content`, `Add-Content`, `Out-File`, `Tee-Object` or `New-Item` and
  then run, or read back into `iex`.
- GitHub guard: Bash `case` branches, `trap '…'` and commands held in a
  variable (`CMD='git push'; $CMD`, `bash -c "$cmd"`) are analysed. A command
  in a variable the guard cannot see asks.
- GitHub guard: making a repo public is also denied through `gh alias set`, a
  GraphQL query or API URL held in a variable, httpie's positional method
  (`http PATCH …`), `Start-Process gh -ArgumentList …` and curl's clustered
  options (`-sd`, `-sXPATCH`, `-d@file`).
- GitHub guard: the right directory and repo are checked with `env -C`,
  `sudo -D`, `git --git-dir`, `GIT_DIR`, `GH_REPO`, a `cd` that runs in the
  background or in a pipe, and an SSH URL with a port
  (`ssh://git@ssh.github.com:443/…`).
- GitHub guard: `stdbuf`, `setsid`, `flock`, `find -exec` and `wsl` no longer
  hide the command they run, and `gh repo sync`, `gh workflow`, `gh run` and
  `gh label` writes and `git subtree push` are checked.
- GitHub guard: a substitution in a plain assignment (`OUT="$(git push)"`) and
  a push after a `cd` inside `$( … )` are found.
- GitHub guard: the work and the time per command are limited. A command too
  complex to follow, or with too many repositories to look up, asks instead of
  running into the hook timeout, which would let it through.
- GitHub guard: a script written to a quoted file name (`cat > "run.sh"`) and
  then run is read, and so are `git push>log`, `${GIT:-git} push` and a
  splatted `Invoke-RestMethod @params`.
- GitHub guard: a push whose directory or address the command computes
  (`git -C $(…) push`) asks.
- GitHub guard: `#` comments (and `<# … #>`) are dropped before parsing. Two
  apostrophes in comments (`# don't … # it's`) used to pair up and hide the
  push between them.

### Fixed

- GitHub guard: Claude Code's own commit form
  (`git commit -m "$(cat <<'EOF' … EOF)"`) no longer asks or denies when the
  message mentions a push or a visibility change.
- GitHub guard: `git push -u origin "$(git branch --show-current)"` in a
  private repo no longer asks.

### Changed

- Workspace-root CLAUDE.md example: a section on weighing ideas. The assistant
  gives a verdict and better options before it writes code, and the owner
  decides.
- Example CLAUDE.md layers match the live setup again: routine decisions go to
  an independent reviewer sub-agent, with a list of what still goes to the
  owner, and backups go to one folder outside the projects instead of next to
  the original file.
- `CLAUDE.md` describes the repo as it is now: public, with every push approved
  by the owner. "Planned" notes are gone.
- `ROADMAP.md` and `docs/publishing.md`: finished release steps are ticked.
- README: the mistakes log is described without a count, which had gone stale.

## [0.1.3] - 2026-12-13

### Security

The gaps the reviewer found during 0.1.2. Each let a push or another public
change run without a question.

- GitHub guard: a command after a shell keyword (`if …; then git push; fi`,
  `do`, `else`, `!`) or behind `timeout`, `nice -n`, `xargs`, `env -u` or
  `sudo -u` is now found.
- GitHub guard: text piped into a shell runs, so it is analysed:
  `echo 'git push' | bash`, `printf … | sh`, `"git push" | iex`, and what a
  subshell prints into `sh`. `bash -c -- '…'` (options after `-c`) and an
  alias given with `git -c alias.x=…` are read too.
- GitHub guard: a `cd` inside a Bash subshell `( … )` no longer changes the
  directory after it, and `popd`, `Pop-Location` and `cd -` are followed.
- GitHub guard: PowerShell commands after an assignment (`$r = git push`),
  inside `( … )`, and in script blocks run with `&` or `.` are found. In
  PowerShell, `\"` no longer counts as an escape when splitting a command:
  `echo "C:\dir\"; git push` hid the push.
- GitHub guard: `gh api graphql` asks when the query comes from a file or
  stdin (`-F query=@file`, `--input`), since the guard cannot see whether it
  is a mutation.
- GitHub guard: a script the same command writes and then runs is analysed
  (`cat > f.sh <<'EOF' … EOF; sh f.sh`, `echo … > f.sh; sh f.sh`, `source`,
  `./f.sh`, `bash < f.sh`, `cat f.sh | sh`); when the guard cannot see all of
  it, it asks. A commit message whose git output goes on to a shell is
  analysed, and running `.git/COMMIT_EDITMSG` as a script asks.
- GitHub guard, found by a second review of these fixes: a `(` or `)` in a
  `#` comment no longer counts as a subshell; `cd -` and `popd` with nothing
  to go back to leave the directory unknown, so a push asks; a pipe is
  traced into `pwsh -Command -` and through `cat` and `tee`; text a program
  transforms before a shell runs it (`echo … | base64 -d | sh`) asks; a shell
  function body is analysed, also in a `!` git alias; `>>` keeps what was
  written before; and a heredoc body given to `gh api --input -` or
  `-F query=@-` that makes a repo public is denied.

### Changed

- README: CI badge back at the top, and the CI section now says the workflow
  runs on every push to `main`, on pull requests and by hand, with all six
  jobs green.

## [0.1.2] - 2026-12-13

### Security

- GitHub guard: `gh repo create --public=true` was not denied, nor `=1`,
  `=t`, `=T`, `=TRUE` or `=True`. `--public` is now read as a boolean flag the
  way gh reads it, last value wins; a value gh rejects counts as true.
- GitHub guard: other spellings of flags the guard keys on slipped through:
  `gh api --input=<file>` (read as a GET), `Invoke-RestMethod -Method:Delete`,
  `-Meth Delete` and `-CustomMethod` (read as a GET), `bash -lc "..."` (inner
  command not analysed), `pwsh -EncodedCommand`, `-co` and `-cwa`, and
  Windows PowerShell's bare `powershell <command>` (not analysed). All are
  now read as the program reads them, including PowerShell's `/` prefix
  (`pwsh /c`, `/Command`, `/EncodedCommand`).
- GitHub guard: `gh repo edit --visibility` with anything but `private` or
  `internal` (a variable, a substitution, brace expansion, a PowerShell
  expression) asks, since it could become `public`.
- GitHub guard: `Invoke-Expression` / `iex` is scanned like `eval`.

### Fixed

- GitHub guard: a commit message that only mentions a risky command no
  longer asks or denies. A heredoc given to `git commit -F -` or
  `git tag -F -` is the message, when it reaches git directly and git's
  output is neither piped on nor written to a file; an unquoted one still has its substitutions
  checked. Elsewhere only what the shell runs is scanned: in Bash, single
  quotes and `$'...'` are literal, while `$(...)`, backticks, `<(...)` and
  `>(...)` run, also inside double quotes; in PowerShell, single quotes and
  `@'...'@` are literal, `$(...)` runs inside double quotes and `@"..."@`, and
  the backtick is an escape. When the parse is unsure (an unterminated quote
  or substitution) the whole command is scanned, as before.

## [0.1.1] - 2026-12-13

### Fixed

- GitHub guard: `gh repo rename <new-name>` is checked against the repository
  it renames (`--repo`/`-R`, or the current one), not against the new name.
  Before, the visibility lookup always failed and every rename asked.
- GitHub guard: `gh repo edit`, `archive` and `unarchive` find the repository
  argument after flags and flag values (`gh repo edit -d x <owner>/<repo>`);
  before, such a command was checked against the current repo instead.
  URLs and `HOST/OWNER/REPO` are accepted.

### Security

- GitHub guard: a repeated flag is read the way gh reads it, the last value
  wins. In 0.1.0 the guard read the first one, so
  `gh repo edit <private-repo> --visibility private --visibility public` was
  not denied (gh makes the repo public), and `-R <private> -R <public>` was
  checked against the wrong repo. `-R=OWNER/REPO` is now read without the `=`.

## [0.1.0] - 2026-12-12

First public release. The history was copied from a private working repo and
cleaned: private notes removed from `CLAUDE.md`, commits authored with a
GitHub noreply address, early commit messages rewritten as Conventional
Commits. The final tree is identical to the working repo's.

### Added

- GitHub guard: a PreToolUse hook that denies making a repo public and asks
  before anything that may reach public GitHub content, with unit and
  end-to-end tests (`node:test`, no dependencies).
- Heredoc handling in the guard: bodies written by `cat`/`tee` are data,
  bodies fed to a shell are analysed, other programs stay cautious.
- Example `settings.json` snippet that wires the hook.
- Layered CLAUDE.md examples (user, workspace root, project) and a note on how
  Claude Code loads them.
- Three generalized skills: `/brief`, `/workshop`, `/workspace`.
- Four scheduled-task templates: career radar, content radar, morning brief,
  evening wrap-up.
- Architecture overview with Mermaid diagrams.
- Mistakes log with seven entries.
- Lint script without dependencies (`node --check`, JSON parse,
  `.editorconfig` rules).
- CI workflow for Ubuntu, Windows and macOS with Node 18 and 22; it can also
  be started by hand (`workflow_dispatch`).
- MIT license.
- Publishing checklist (`docs/publishing.md`).
