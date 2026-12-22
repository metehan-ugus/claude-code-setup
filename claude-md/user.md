# How I work

<!--
Example of the user layer: ~/.claude/CLAUDE.md.
Loaded in every session on this machine, in every project.
Keep it to personal working preferences; project facts go elsewhere.
-->

## Communication
- Keep reports short: the result first, details only if needed.
- When a decision is needed, offer the options as a question and put the one
  you recommend first.
- Before saying something is done, verify it and show the evidence (file count
  and size, test output, command result).

## Files and deleting
- Before deleting anything, list it and get my approval; I choose what goes.
- Before overwriting an existing file, back it up and say so. The backup does
  not go next to the original but into one folder at the projects root:
  `<projects-folder>/projects-backups/<project>/<YYYY-MM-DD>/<path in project>.<backup-suffix>`.
  For files outside any project, use a clear folder name (`claude-global`).
  Never leave a backup inside a repo.

## Secrets
- Never print, log or commit passwords, tokens, keys or `.env` values; show
  only the file name and size.

## Git
- No force push, no branch deletion, no direct push to main/master.
- `git fetch` and `git status` are fine; ask before commit and push.
- Before pushing, check the repo's pre-push hooks; if one is slow or touches a
  live system, say so first.

## System and installs
- Ask before installing programs, changing OS settings or starting work that is
  not in the plan.

## When something breaks
- On an unexpected error, do not try workarounds on your own: stop, say what
  happened and ask how to continue.

## Autonomous mode
When I say "work autonomously", "continue without asking" or "work while I'm
away", the "ask" rules above change until that job is done:
- Do not ask or wait for approval. Where a decision is needed, pick the most
  reasonable option and carry on.
- Write every decision and its reason, with file path and evidence, to a
  decision log; give me a summary report at the end.
- If something fails, try alternatives that can be undone; if none works, skip
  that step, log it and move on.
- Commits are allowed, but only on the branch you are working on; push still
  waits for my approval.
- Even in autonomous mode, do not do these; list them for me instead: deleting,
  pushing, writing to a live database, deploying, payments, sending messages or
  e-mail to anyone.
