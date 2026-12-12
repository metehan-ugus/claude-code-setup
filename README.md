# claude-code-setup

A working Claude Code setup, cleaned up so others can read it and borrow what
fits. It is not an installer and not a blank template: every file here comes
from a setup that is used daily, with personal details replaced by placeholders.

> Status: skeleton. Sections marked **TODO** are filled in as the
> [roadmap](ROADMAP.md) progresses.

## What's inside

| Part | What it is | Status |
|---|---|---|
| GitHub guard | A PreToolUse hook that stops risky GitHub actions (public pushes, visibility changes, …) until a human confirms, with tests | TODO |
| Layered CLAUDE.md | A root file shared by all projects plus per-project files | TODO |
| Custom commands | Skills for project setup, audits and daily routines | TODO |
| Scheduled tasks | Templates for recurring jobs | TODO |
| Architecture | How the pieces fit together across two machines | TODO |
| Mistakes log | Things that went wrong while building this, and the fixes | TODO |

## Why

**TODO:** the problem this setup solves and the principles behind it.

## How to use it

Read, don't install. Pick a piece, read its explanation, and copy what you need
into your own `~/.claude/` or project folder.

**TODO:** per-part adaptation notes.

## Requirements

- Claude Code
- Node.js 18+ (only for the hook and its tests; no dependencies)
- Windows or macOS

## Running the tests

**TODO** (milestone 2).

## License

**TODO** (milestone 6).
