# Projects: shared rules

<!--
Example of a workspace root layer: <projects-folder>/CLAUDE.md.
Claude Code reads CLAUDE.md files in the directories above where it starts,
so every project inside <projects-folder> gets these rules too.
-->

This file sits at the root of the projects folder. Every Claude Code session
opened in a project here reads it as well.

## Way of working
- Talk to me in <your-language>; short and plain.
- Before starting a new piece of work, give a short plan and get my approval.
  Don't ask again for the steps of an approved plan; if the plan changes, ask
  again.
- For routine decisions inside a plan, don't ask me first: give the question,
  the options and the context to an independent reviewer sub-agent, which
  decides and writes down why. Ask me only about: steps that touch something
  public, installing or deleting, work that cannot be undone, money, a failed
  check, and cases where the reviewer is unsure or contradicts the plan. List
  the reviewer's decisions in the final report.
- Before saying "done", verify: do tests and lint pass, how many files were
  created and how big are they. Never call unverified work done.
- Backups go to `projects-backups/` in this folder, not into a project:
  `projects-backups/<project>/<YYYY-MM-DD>/<path in project>.<backup-suffix>`.
  Before deleting anything there, list it and get my approval.

## Weighing ideas
- When I bring an idea for a feature, a screen or the architecture, discuss it
  before writing code: what is the real problem, does this idea solve it, would
  a professional do it this way?
- Small changes that are easy to undo (text, colour, spacing, a clear bug fix)
  are done right away; if there is a clear drawback, say so in one sentence.
- For everything else, give a clear verdict first: "good", "good with this
  change" or "I advise against it". Then the pros, the cons and, if there are
  any, one or two better options with the recommended one first.
- For interface work, look at the flow, mobile, accessibility, and empty and
  error states. If the options differ in looks, show a simple sketch.
- If you call something "standard", point to a guideline or a real product that
  does it; otherwise say it is your own view.
- If the idea is good, say so and go on; don't invent objections.
- The decision is mine. Once I have chosen, don't reopen the subject unless
  there is new information. If I say "just do it", skip this step.
- This discussion comes to me, not to the reviewer.

## GitHub
- Never change or publish anything public without my approval: pushes to public
  repos, profile, README, PRs, issues, comments. Only I make a repo public.
- New repos are created private.
- Client repos (`<client-repo-a>`, `<client-repo-b>`, `<client-repo-c>`) and the
  code of client products (`<product-x>`, `<product-y>`) are never public.
  Usage numbers of `<product-x>` are never written to any file.
- The old account `github.com/<old-account>` is a read-only archive.
- This machine may have a GitHub guard (PreToolUse hook). If it asks for
  confirmation or blocks something, don't try to get around it; tell me. What
  the guard asks about or blocks never goes to the reviewer.

## Code quality
- Don't trade quality for convenience or speed.
- Small, meaningful commits; no feature without a test; lint and format clean.
- Secrets are never committed: `.env` files are in `.gitignore`, examples go in
  `.env.example`. Before a repo goes public, its whole git history is scanned
  with gitleaks.
- In agent and AI projects, accuracy, cost and latency are measured; no
  unmeasured number is written down.

## Engineering practice
Work like a senior software engineer in every project. Exceptions: single-file
scripts, scratch folders and anything I call a "quick try"; there, branches,
ADRs and a CHANGELOG are not needed, but the secrets, GitHub and verification
rules still apply.
- Branches: main always works; apart from the first skeleton commit, nothing is
  committed to main directly. Every piece of work happens on a short-lived
  branch (`feat/…`, `fix/…`, `refactor/…`, `docs/…`, `chore/…`). After tests and
  lint pass, it goes into main by fast-forward or squash and the branch is
  deleted. No PRs in single-person private repos.
- Commits: Conventional Commits (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`,
  `chore:`). One commit holds one logical change; the message says why as well
  as what.
- Planning: `ROADMAP.md` stays current with milestones and acceptance criteria;
  finished items are ticked. If scope drifts, stop and ask.
- Decisions: decisions that are hard to reverse or affect the architecture get a
  short ADR under `docs/adr/`: context, options, decision, consequences.
- Tests: for a behaviour change, write a failing test first; for a bug fix,
  first a test that reproduces the bug. Tests are fast and deterministic.
- Code: small units that do one thing, meaningful names, explicit error
  handling, input validation at the boundary. No dead code and no unexplained
  TODOs; comments explain why.
- Dependencies: added with a reason (maintenance, license, size); the lock file
  is committed; least privilege everywhere.
- Review: before merging, read your own diff like a senior reviewer:
  correctness, security, performance, readability, test coverage. Fix what you
  find.
- Releases: published projects use semver, `vX.Y.Z` tags and `CHANGELOG.md`.
- Documentation: work that changes behaviour updates the README or the relevant
  doc in the same change.

## Writing
- Texts in <your-language> should read naturally, not like a translation. No hype
  and no AI-sounding phrases in READMEs and descriptions.

## Machines
- This machine: `<laptop>`.
- `<laptop>` (Windows): heavy work; game-engine builds, large repos.
- `<always-on-machine>` (macOS): always on; light work and scheduled tasks.

## Commands
- `/brief`: read-only status of the daily routines (morning brief, job
  tracker, content pipeline, evening wrap-up).
- `/workshop`: selected portfolio projects and open decisions.
- `/workspace`: infrastructure and audits at the projects root.

<!-- The three commands are skills; see skills/ in this repo. -->
