# claude-code-setup

[![test](https://github.com/metehan-ugus/claude-code-setup/actions/workflows/test.yml/badge.svg)](https://github.com/metehan-ugus/claude-code-setup/actions/workflows/test.yml)

A working Claude Code setup, cleaned up so others can read it and borrow what
fits. It is not an installer and not a blank template: every file here comes
from a setup that is used daily, with personal details replaced by placeholders.

> Status: all parts are in place. Changes are listed in the
> [changelog](CHANGELOG.md); what may come next is in the [roadmap](ROADMAP.md).
> This repo is the published copy. It was made from a private working repo
> whose history was cleaned before release (see
> [publishing](docs/publishing.md)); the working repo stays private.

## What's inside

| Part | What it is | Status |
|---|---|---|
| [GitHub guard](#github-guard) | A PreToolUse hook that stops risky GitHub actions (public pushes, visibility changes, …) until a human confirms, with tests | Done |
| [Layered CLAUDE.md](claude-md/) | Example user, workspace-root and project files, and how Claude Code combines them | Done |
| [Custom commands](skills/) | Three skills: a read-only daily brief, a portfolio workshop, and project setup and audits at the projects root | Done |
| [Scheduled tasks](scheduled-tasks/) | Four daily task prompts (career radar, content radar, morning brief, evening wrap-up) that hand work to each other through page databases | Done |
| [Architecture](docs/architecture.md) | How the tasks, pages, skills and hooks fit together across two machines, with diagrams | Done |
| [Mistakes log](docs/mistakes.md) | What went wrong while building and running this, how each problem was noticed and fixed | Done |

## Principles

Each piece exists because something went wrong, or nearly did, without it.

1. **Hard limits live in code, not in prompts.** A line in CLAUDE.md such as
   "never make a repo public" is a request the model usually follows. A hook
   runs before every tool call and holds in every permission mode, including
   `bypassPermissions`. Rules whose failure cannot be undone (publishing,
   deleting) go into a hook; style and habits stay in CLAUDE.md.
2. **Ask, don't block, when a human can decide.** The guard denies only the
   one action that should never be automated (making a repo public). Everything
   else that touches public content becomes a confirmation prompt, so normal
   work keeps moving.
3. **Private work stays frictionless.** Pushes to private repos, reads and
   local commands pass silently. A guard that prompts all day gets switched off.
4. **Fail closed, but only where it matters.** If the guard cannot tell whether
   a repo is public, or crashes on input that mentions git or GitHub, it asks.
   On unrelated input it stays quiet.
5. **Every rule has a test.** The guard parses shell commands, which is easy to
   get subtly wrong. Each behaviour is pinned by a test that runs on Windows and
   macOS.
6. **Instructions are layered.** Personal preferences, rules shared by all
   projects and project facts each live in their own CLAUDE.md. Claude Code
   concatenates the layers instead of letting one override another, so a
   lower layer adds and never contradicts. Procedures go into skills, which
   load only when used. See [`claude-md/`](claude-md/).
7. **Mistakes are written down.** When the setup misbehaves, the fix and the
   reason go into a log, so the same mistake is not made twice. See
   [`docs/mistakes.md`](docs/mistakes.md).
8. **Automations prepare, people decide.** Scheduled tasks research, draft and
   summarise, but never send, publish or buy, and never write the owner's
   decisions. A suggested status change goes into a queue that the owner
   approves on the page. See [`docs/architecture.md`](docs/architecture.md).

## GitHub guard

[`hooks/github-guard.js`](hooks/github-guard.js) is a Claude Code
[PreToolUse hook](https://code.claude.com/docs/en/hooks). Claude
Code sends it each `Bash`, `PowerShell`, `REPL` and GitHub MCP tool call as
JSON on stdin; the hook answers with `deny`, `ask`, or nothing.

| Decision | When |
|---|---|
| **deny** | Making a repo public: `gh repo edit --visibility public`, `gh repo create --public`, or the same through `gh api`, `curl`, a `gh` alias or a GitHub MCP tool. Only the repository owner does this. |
| **ask** | A change that may reach public GitHub content: `git push` to a public repo (or one whose visibility cannot be checked), `gh pr/issue/release/workflow/run/label` writes when origin or upstream is public, gists, forks, repo deletes, renames, archives and settings edits of a public repo (or one whose visibility cannot be checked; a rename targets the repo given with `--repo`, or the current one), `gh api` and `curl` writes to the GitHub API, GraphQL mutations (and GraphQL queries it cannot see: read from a file or stdin, or held in an unknown variable), a command held in a variable whose value it cannot see, GitHub MCP write tools. |
| nothing | Reads, private repos, non-GitHub remotes, everything else. |

How it works:

- It splits the command into simple commands on `;`, `&&`, `|` and newlines,
  respecting quotes, comments and continued lines, and follows `cd`, `bash -c` (also inside a flag
  cluster such as `-lc`), `pwsh -Command` and `pwsh -EncodedCommand`.
- It finds a command wherever the shell starts one: after `if`, `then`,
  `do`, `else` and `!`, in a `case` branch and in `trap '…'`; behind `sudo`,
  `env`, `nice`, `timeout`, `xargs`, `stdbuf`, `setsid`, `flock`,
  `find -exec` and `wsl`; in PowerShell after an assignment
  (`$r = git push`), inside any `( … )` or `{ … }`, and in
  `Start-Process -ArgumentList`; and behind a `git -c alias.x=…` alias.
- Variables the command sets are followed: `CMD='git push'; $CMD` is a push.
  The guard does not know which branch of an `if` runs, so a variable keeps
  every value it was given, and they are checked next to the text as written.
  A known value can add a question, never remove one.
- A hook that times out does not stop the command, so the work per command is
  limited in steps and in time. When a command that mentions git or gh goes
  past the limit, the guard asks.
- It checks the directory and repository the command really uses: `git -C`,
  `--git-dir`, `GIT_DIR`, `GH_REPO`, `env -C`, `pushd`/`popd` and `cd -` are
  followed. A `cd` in a subshell, in `$( … )`, in one part of a pipe or in the
  background ends there. After a `case` with a `cd` in a branch, the directory
  counts as unknown.
- Flags are read the way the program reads them: `--flag value` and
  `--flag=value`, the last of a repeated flag, pflag booleans such as
  `--public=true`, and PowerShell's `-Param:value` and abbreviations.
- For `git push` it resolves the real target: an explicit URL, the named remote,
  or the default push remote (`branch.<name>.pushRemote`, `remote.pushDefault`,
  `branch.<name>.remote`, then `origin`). It then asks `gh repo view` for the
  repo's visibility and caches the answer for the call.
- Heredocs are data unless something runs them. A body written to a file with
  `cat` or `tee` is skipped. A body fed to `bash`, `sh`, `zsh`, `pwsh` or
  `powershell` is analysed as commands. A body fed to any other program (`node`,
  `python`, …) is scanned for risky patterns. In an unquoted heredoc,
  `$(...)` and backticks are still checked, because the shell runs them. A
  heredoc given to `git commit -F -` or `git tag -F -` is a message, not code,
  unless git's output goes on to a shell or a file.
- Text that reaches a shell is code: what `echo`, `printf`, a PowerShell
  string or a subshell prints into `bash` or `iex`, and a script the same
  command writes and then runs (`cat > f.sh <<'EOF' … EOF` then `sh f.sh`,
  `source f.sh` or `./f.sh`; `Set-Content` or `Out-File` then `./p.ps1`). If
  it cannot see all of such a script, it asks.
- Commands it cannot parse (command substitution, `eval`, `Invoke-Expression`,
  REPL code) are scanned with patterns and lean towards asking. Only the part
  the shell runs is scanned: quoted text such as a commit message is data,
  except for `$(...)` (and, in Bash, backticks) inside double quotes.

To use it, copy `github-guard.js` to `~/.claude/hooks/` and merge
[`hooks/settings.example.json`](hooks/settings.example.json) into
`~/.claude/settings.json`, replacing `<home>` with your home directory. It
needs `git` and an authenticated `gh` on `PATH`.

### Unattended runs

A question is useless when nobody is there to answer it: an autonomous
overnight run stops at the first public push and waits until morning. For such
a run, put an `unattended.json` next to the installed hook with the time you
will be back:

```json
{ "until": "2030-01-31T08:00:00+01:00" }
```

Until then every **ask** becomes a **deny** whose message tells the assistant to
skip the step, not to work around it, and to list it in its report. After that
time the guard asks again by itself, so forgetting to remove the file is
harmless. The file can only make the guard stricter. If it is missing, broken or
has no valid time, the guard asks as usual.

### Limits

It reads command text, so a determined script can still reach GitHub in
ways it does not recognise. It is a seatbelt for an assistant that is trying to
follow the rules, not a sandbox.

Known gaps are listed under "Next" in [ROADMAP.md](ROADMAP.md). The one most
likely to matter: a remote that uses an SSH host alias
(`git@github-work:you/repo.git`, common with two GitHub accounts) is not
recognised as GitHub, so a push to it runs without a question.

## How to use it

Read, don't install. Pick a piece, read its explanation, and copy what you need
into your own `~/.claude/` or project folder.

### Quick start

```sh
git clone https://github.com/metehan-ugus/claude-code-setup.git
cd claude-code-setup
npm test        # no install step: the hook and tests have no dependencies
```

Then take what fits:

- **GitHub guard:** copy `hooks/github-guard.js` to `~/.claude/hooks/` and
  merge [`hooks/settings.example.json`](hooks/settings.example.json) into
  `~/.claude/settings.json` (details in [GitHub guard](#github-guard)). On
  macOS, use full paths for `node` and `gh`; see
  [mistake 3](docs/mistakes.md#3-the-hook-could-lose-node-and-gh-on-macos).
- **CLAUDE.md layers:** start from the three files in [`claude-md/`](claude-md/)
  and replace the placeholders (`<you>`, `<org>`, …) with your own rules.
- **Skills:** copy a folder from [`skills/`](skills/) to `~/.claude/skills/`.
  They expect page databases you will not have; the
  [skills index](skills/README.md) says what to swap.
- **Scheduled tasks:** the prompts in [`scheduled-tasks/`](scheduled-tasks/)
  are templates; [their README](scheduled-tasks/README.md) explains the
  conventions and how to adapt them.

## Requirements

- Claude Code
- Node.js 18+ (only for the hook and its tests; no dependencies)
- Windows or macOS

## Running the tests

```sh
npm test        # node --test: unit tests and end-to-end tests of the hook
npm run lint    # syntax, JSON and .editorconfig checks
```

The unit tests run the guard against a fake set of repos and remotes. The
end-to-end tests run the hook script the way Claude Code does, against real
local git repos. Two end-to-end tests rely on a stand-in `gh` script and are
skipped on Windows, where a script without an extension cannot be run by name.

A [CI workflow](.github/workflows/test.yml) runs both commands on Ubuntu,
Windows and macOS with Node 18 and 22: on every push to `main`, on pull
requests and by hand from the Actions tab. The whole suite runs on all three;
on Windows the two end-to-end tests above are skipped, with the reason in the
test output, and they run on Ubuntu and macOS.

## License

[MIT](LICENSE). Copy, change and reuse the pieces freely; keep the license
notice in substantial copies.
