# Skills

Three custom commands from a setup in daily use, with ids, links, names and
machines replaced by placeholders. Each one is a single `SKILL.md`.

| Skill | Command | What it does | Writes? |
|---|---|---|---|
| [`brief`](brief/SKILL.md) | `/brief` | Reads the records that scheduled tasks leave in a few claude.ai pages (morning summary, job tracker, content ideas, evening wrap-up, portfolio) and reports them in one screen, so a Code session knows the state of the day. | No |
| [`workshop`](workshop/SKILL.md) | `/workshop` | Works with a portfolio-planning page: reports selected projects and open decisions, starts a project with a plan and acceptance criteria, closes it and leaves a note for the next morning's round. | Status fields, only after approval |
| [`workspace`](workspace/SKILL.md) | `/workspace` | Runs at the root of the projects folder: a state table of every repo, setting up the shared root CLAUDE.md, starting a new private repo with CLAUDE.md, ROADMAP and README, auditing one repo. Writes no product code. | New project files, after approval |

## Why these are skills and not CLAUDE.md

Each one is a multi-step procedure needed in a few sessions a day. A skill's
body is loaded only when the command runs, so it costs nothing elsewhere. The
rules every session needs (language, GitHub limits) stay in the
[CLAUDE.md layers](../claude-md/); the limits that must hold even if the model
ignores them are in the [GitHub guard](../hooks/github-guard.js). The skills
repeat a few of those rules on purpose, close to the step where they matter.

## What they need

| Tool | Used by | For |
|---|---|---|
| Artifact database tools (`db_get`, `db_list`, `db_query`, `db_write`) from the claude.ai artifacts connector | `brief` (read only), `workshop`, `workspace` (one field) | Reading and writing the data behind claude.ai pages that the scheduled tasks also use |
| Claude Docs connector, `read` tool | `brief` | Reading a job-postings Claude Sheet |
| `git` | `workspace` | Repo state, new repos |
| `gh`, authenticated | `workspace` | Visibility checks, creating private repos |
| `gitleaks` (optional) | `workspace` | History scan during an audit; the skill suggests installing it, never installs it |

Without the Artifact tools, `brief` and `workshop` have nothing to read. Both
stop and say so instead of guessing.

## Adapting them

1. **Copy, then rename.** Put each folder under `~/.claude/skills/<name>/`
   (all your projects) or `<repo>/.claude/skills/<name>/` (one repo). The
   folder name becomes the command. Check that it does not shadow a built-in
   command: a skill with the same name replaces it.
2. **Fill the placeholders.**
   - `<...-slug>`: the artifact's slug (a UUID); `<...-url>`: its claude.ai
     link; `<jobs-sheet-id>`: the sheet's id.
   - `<your-language>`, `<your-timezone>`.
   - `<projects-folder>`, `<projects-folder-2>`, `<laptop>`,
     `<always-on-machine>`: where projects live and which machine does what.
   - `<github-account>`, `<old-account>`, `<client-repo-a>`, `<product-x>`
     and the like: accounts and names the rules protect.
3. **Swap the data source.** The field lists are examples of one schema. If
   your routines write somewhere else (a JSON file in a repo, a Notion
   database, an issue tracker), replace the Sources and Data sections with that
   and the matching tools. Keep the read-only rule of `brief` and the
   "status fields only, only with approval" rule of `workshop`.
4. **Trim.** Drop the sources you don't have. `/brief` with one source is still
   useful.
5. **Keep the template in one place.** `/workspace setup` fills a root
   CLAUDE.md template. Here it points to
   [`claude-md/workspace-root.md`](../claude-md/workspace-root.md); the live
   version pastes it inline so the skill works on a machine without this repo.

## Why they don't load in this repo

They live in `skills/`, not `.claude/skills/`, so a Claude Code session opened
in this repo does not pick them up. From the
[skills docs](https://code.claude.com/docs/en/skills), skills load from:

- `~/.claude/skills/<name>/SKILL.md` (personal),
- `.claude/skills/<name>/SKILL.md` in the working directory and its parents up
  to the repo root (project),
- `<subdir>/.claude/skills/` once Claude works on a file in that subdirectory
  (nested),
- the managed settings directory (enterprise),
- a plugin's `skills/` folder, wherever the plugin is enabled.

A top-level `skills/` folder is read only when the folder holding it is loaded
as a plugin (`--plugin-dir`, a marketplace install, or a plugin directory with
`.claude-plugin/plugin.json` under a skills folder; see
[plugin loading](https://code.claude.com/docs/en/plugins/loading)). This repo
has no `.claude-plugin/`, and should not get one, so the examples stay
examples. To check, type `/` in a session opened here: `/brief`,
`/workshop` and `/workspace` should not be offered.

The live copies are not in `~/.claude/skills/` either: they are installed
from claude.ai as plugins, each with a single skill.
