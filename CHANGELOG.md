# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
