# Layered CLAUDE.md

Three example files, one per layer, taken from a setup in daily use:

| File | Lives at | Holds |
|---|---|---|
| [`user.md`](user.md) | `~/.claude/CLAUDE.md` | Personal working preferences: how to report, what to ask before, git limits, an "autonomous mode" switch. Same in every project. |
| [`workspace-root.md`](workspace-root.md) | `<projects-folder>/CLAUDE.md` | Rules shared by every project in one folder: language, which decisions go to a reviewer and which to the owner, how to weigh a new idea, backups, GitHub rules, engineering practice, which machine does what. |
| [`project.md`](project.md) | `<projects-folder>/<project>/CLAUDE.md` | What only this project needs: purpose, stack, commands, layout, definition of done. |

The examples are not named `CLAUDE.md` on purpose. Claude Code loads a
`CLAUDE.md` in a subdirectory once it works on files there, so a file with
that name in this folder would become an instruction for anyone editing this
repo. Rename them when you copy them.

## How the layers are loaded

From the Claude Code [memory docs](https://code.claude.com/docs/en/memory):

1. **Order.** Locations load from broadest to most specific: managed policy
   (set by an organisation), user (`~/.claude/CLAUDE.md`), project
   (`./CLAUDE.md` or `./.claude/CLAUDE.md`), local (`./CLAUDE.local.md`,
   kept out of git).
2. **Walking up.** At launch Claude Code reads `CLAUDE.md` and
   `CLAUDE.local.md` in the working directory and in every directory above it,
   top-most first. The filesystem root itself is skipped. This is how
   `workspace-root.md` reaches every project below `<projects-folder>`
   without being copied into each one.
3. **Walking down.** A `CLAUDE.md` in a subdirectory of the working directory
   is not read at launch. It is loaded the first time Claude reads, writes or
   edits a file in that subdirectory.
4. **Combined, not overridden.** All files found are concatenated into the
   context. Files closer to the launch directory are read last. There is no
   rule that makes the more specific file win: if two instructions contradict
   each other, the docs say Claude may pick either one. So the layers must not
   contradict each other; a lower layer adds, it does not overrule.
5. **Imports.** A line `@path/to/file` pulls another file in, up to four hops
   deep. Imported text still costs context like any other.
6. **Size.** The docs suggest staying under 200 lines per file: longer files
   use more context and are followed less reliably.

To see which files a session actually loaded, run `/context all` and look under
**Memory files**.

For a project at `<projects-folder>/<project>`, a session started in that
folder therefore reads, in this order: `~/.claude/CLAUDE.md`,
`<projects-folder>/CLAUDE.md`, `<projects-folder>/<project>/CLAUDE.md`.

## What goes where

Each layer holds only what is true at its scope. A rule that applies to every
project is written once in the root layer; the project file does not repeat
it, and does not contradict it.

| Kind of content | Where | Why |
|---|---|---|
| Facts and rules needed in every session (language, git limits, "ask before deleting") | CLAUDE.md | Loaded at the start of every session. |
| Facts about one project (stack, commands, layout) | Project CLAUDE.md | Loaded only in that project. |
| A multi-step procedure (a daily status report, starting a portfolio project, an audit) | Skill | A skill's body is loaded only when it is used, so it costs nothing in sessions that don't need it. |
| A limit that must hold even if the model ignores it (never make a repo public) | Hook | CLAUDE.md is context, not enforced configuration; a PreToolUse hook runs before every tool call. See the [GitHub guard](../hooks/github-guard.js). |

The docs put the CLAUDE.md/skill line the same way: when an entry is a
multi-step procedure, or matters for only one part of the codebase, move it to
a [skill](https://code.claude.com/docs/en/skills) or a path-scoped rule.

In this setup that is why the root layer lists the custom commands in one line
each, while the steps those commands follow live in their skills: the list
tells Claude the commands exist, and the steps load only when a command runs.

## Adapting

- Start with the project layer; it pays off first.
- Move a rule up a layer only when a second project needs it.
- Keep anything personal (people, clients, account names) in the layers you do
  not share, and use placeholders in examples like these.
