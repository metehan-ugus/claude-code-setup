# Roadmap

## 1. Skeleton and principles
Acceptance: repo exists (private), README explains what this is and how to read
it, CLAUDE.md states the generalization rules.
- [x] .gitignore, .gitattributes, CLAUDE.md, ROADMAP.md, README skeleton
- [ ] README: "Principles" section (why each piece exists, what it guards against)
- [ ] Decide license (deferred to milestone 6 if unsure)

## 2. GitHub guard with tests
Acceptance: `hooks/github-guard.js` runs on Node 18+ with no dependencies;
`node --test` passes on Windows and macOS; every block/allow rule has a test.
- [ ] Copy hook from the live setup and strip personal data
- [ ] Port the existing test suite to `node:test`
- [ ] Add `package.json` with `test` script (no dependencies)
- [ ] Choose lint/format approach and record it in CLAUDE.md
- [ ] Example `settings.json` snippet that wires the hook
- [ ] README section: what the guard blocks and why

## 3. Layered CLAUDE.md
Acceptance: a root example and at least one project example that show how the
layers combine; no personal or client data.
- [ ] Generalized root CLAUDE.md
- [ ] Generalized project CLAUDE.md
- [ ] Short doc on how the layers are loaded and when to use each

## 4. Custom commands (skills)
Acceptance: each skill is generalized, has a one-paragraph explanation and
works without the author's private tools.
- [ ] Pick which skills to include
- [ ] Generalize each one (placeholders for ids, paths, accounts)
- [ ] Index of skills in README

## 5. Scheduled tasks and architecture
Acceptance: templates run on both machines' schedulers or are clearly marked;
one architecture diagram shows how the pieces fit.
- [ ] Scheduled-task templates with placeholders
- [ ] Architecture diagram (Mermaid or SVG) and short explanation
- [ ] Note on the two-machine split (heavy work vs. always-on)

## 6. Mistakes log, secret scan, publishing checklist
Acceptance: gitleaks scan of the full history is clean; checklist is complete;
owner decides on visibility.
- [ ] `docs/mistakes.md`: what broke while building this and how it was fixed
- [ ] gitleaks scan of full git history, findings resolved
- [ ] Grep for personal names, client names, hostnames, user paths
- [ ] Remove the "Private context" section from CLAUDE.md
- [ ] Choose and add a license
- [ ] Publishing checklist in `docs/` completed; owner flips visibility

## 7. Sub-agent example (optional)
Not required for applications; revisit after milestones 1–6 are done.
Acceptance: one generalized sub-agent with a short explanation of when to use
it and what it must not do.
- [ ] Pick one: independent verifier or code-review agent
- [ ] Generalize it (no private tools, ids or paths)
- [ ] README entry and a note on how it fits the architecture
