# Roadmap

## 1. Skeleton and principles
Acceptance: repo exists (private), README explains what this is and how to read
it, CLAUDE.md states the generalization rules.
- [x] .gitignore, .gitattributes, CLAUDE.md, ROADMAP.md, README skeleton
- [x] README: "Principles" section (why each piece exists, what it guards against)
- [ ] Decide license (deferred to milestone 6 if unsure)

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
- [ ] Update the installed copies of the hook from this repo (owner decides when)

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

## 6. Mistakes log, secret scan, publishing checklist
Acceptance: gitleaks scan of the full history is clean; checklist is complete;
owner decides on visibility.
- [ ] `docs/mistakes.md`: what broke while building this and how it was fixed
- [ ] gitleaks scan of full git history, findings resolved
- [ ] Grep for personal names, client names, hostnames, user paths
- [ ] Remove the "Private context" section from CLAUDE.md
- [ ] Choose and add a license
- [ ] Go public by opening a new public repo with clean content instead of making
  this repo public (old commits and branch refs may stay reachable on GitHub);
  owner decides
- [ ] Decide whether commits use the GitHub noreply e-mail as author (owner decides)
- [ ] Publishing checklist in `docs/` completed; owner flips visibility

## 7. Sub-agent example (optional)
Not required for applications; revisit after milestones 1–6 are done.
Acceptance: one generalized sub-agent with a short explanation of when to use
it and what it must not do.
- [ ] Pick one: independent verifier or code-review agent
- [ ] Generalize it (no private tools, ids or paths)
- [ ] README entry and a note on how it fits the architecture
