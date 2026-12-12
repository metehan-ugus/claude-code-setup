# claude-code-setup

## Purpose
A cleaned-up, shareable version of a real, working Claude Code setup — not an
installer and not an empty template. Readers study it and adapt the pieces to
their own setup.

Audience: engineers reviewing the author's work (hiring) and developers who use
Claude Code day to day.

Contents (planned): a GitHub guard (PreToolUse hook + tests), layered CLAUDE.md
files (root + project), custom commands (skills), scheduled-task templates, an
architecture overview, and a log of mistakes caught while building the system.

## Stack
- Markdown for docs, CLAUDE.md layers and skills
- Node.js 18+ for the hook and its tests — standard library only, no dependencies
- JSON for settings examples
- Must work on Windows and macOS (paths, line endings, shells)

## Commands
- Install: none (no dependencies)
- Test: not yet — arrives with milestone 2 (expected: `node --test`)
- Lint / format: not yet — decide in milestone 2
- Build: none

## Layout (planned; folders are created when content arrives)
```
hooks/            GitHub guard hook + tests
claude-md/        example root and project CLAUDE.md layers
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
- Copy, don't move: the live setup stays untouched. Back up any file before
  overwriting it as `<name>.kurulum-yedegi` (git-ignored).
- The hook has no runtime dependencies; tests use `node:test` and `node:assert`.
- Every behaviour of the hook has a test. Tests must pass on Windows and macOS.
- README and docs are in English, plain and concrete; no hype.
- The repo stays private until milestone 6 is done and the owner flips it.
  Never run `gh repo edit --visibility public`.

## Definition of done
- Tests pass (`node --test`) once they exist; lint/format clean once chosen.
- No personal or client data: grep for known names/paths before every commit.
- README and ROADMAP reflect the change; the matching ROADMAP box is ticked.
- Small, meaningful commits.
