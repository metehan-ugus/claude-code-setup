# claude-code-setup

<!--
Example of a project layer: <projects-folder>/<project>/CLAUDE.md.
This is the CLAUDE.md of this repository, minus its private section.
It holds only what is specific to the project; the shared rules come from
the layers above.
-->

## Purpose
A cleaned-up, shareable version of a real, working Claude Code setup — not an
installer and not an empty template. Readers study it and adapt the pieces to
their own setup.

Audience: engineers reviewing the author's work (hiring) and developers who use
Claude Code day to day.

Contents: a GitHub guard (PreToolUse hook + tests), layered CLAUDE.md files,
custom commands (skills), scheduled-task templates, an architecture overview,
and a log of mistakes caught while building the system.

## Stack
- Markdown for docs, CLAUDE.md layers and skills
- Node.js 18+ for the hook and its tests — standard library only, no dependencies
- JSON for settings examples
- Must work on Windows and macOS (paths, line endings, shells)

## Commands
- Install: none (no dependencies)
- Test: `npm test` (runs `node --test`; finds `hooks/test/*.test.js`)
- Lint / format: `npm run lint` (`scripts/lint.js`, no dependencies): every
  `.js` passes `node --check`, every `.json` parses, and text files follow
  `.editorconfig` (LF, final newline, spaces, no trailing whitespace outside
  Markdown). No auto-formatter; fix by hand.
- Build: none

## Layout
```
hooks/            GitHub guard hook + tests
scripts/          repo tooling (lint)
claude-md/        example user, workspace-root and project CLAUDE.md layers
skills/           generalized custom commands
scheduled-tasks/  scheduled-task templates
docs/             architecture, mistakes log, publishing checklist
```

## Project rules
- Source material comes from a live personal setup. Everything copied in must be
  generalized: no personal names, e-mail addresses, client or product names,
  hostnames, usernames inside paths, internal URLs, tokens or keys. Use
  placeholders such as `<you>`, `<org>`, `~/.claude/...`.
- Never copy secrets, `.env` values or `settings.local.json`. Show file names
  only.
- Copy, don't move: the live setup stays untouched. Git history is the backup
  for committed files; back up anything else outside this repo before
  overwriting it.
- The hook has no runtime dependencies; tests use `node:test` and `node:assert`.
- Every behaviour of the hook has a test. Tests must pass on Windows and macOS.
- README and docs are in English, plain and concrete; no hype.
- The repo stays private until the publishing milestone is done and the owner
  decides. Never change its visibility.

## Definition of done
- Tests pass (`node --test`); lint clean.
- No personal or client data: grep for known names and paths before every
  commit.
- README and ROADMAP reflect the change; the matching ROADMAP box is ticked.
- Small, meaningful commits.
