# Publishing checklist

How this repo goes public. The working repo is not made public: its history
contains drafts with private notes and the author's personal commit e-mail,
and old commits can stay reachable on GitHub after a history rewrite. Instead
a fresh repo with one clean history takes its name, and the old one stays
private as an archive.

`<owner>` is the GitHub account. Run everything from a shell where the
[GitHub guard](../README.md#github-guard) is active: it asks before the
rename and the push, and it denies the visibility change, which the owner
makes by hand.

## Part A: content and checks (done)

- [x] Mistakes log complete ([`mistakes.md`](mistakes.md))
- [x] MIT license, `CHANGELOG.md` with an Unreleased section
- [ ] CI on Ubuntu, Windows and macOS, Node 18 and 22, actions pinned to SHAs,
  `permissions: contents: read`: the workflow is added and passes
  `actionlint`, but it has not run yet
- [x] Private context moved from `CLAUDE.md` to the git-ignored
  `CLAUDE.local.md`
- [x] README: CI badge, quick start, license section
- [x] gitleaks scan of the full history and the working tree: no findings
- [x] Word search of the working tree for personal, client and machine names,
  user paths and UUIDs: clean (the only allowed hits are the copyright line in
  `LICENSE` and the repo's own address `<owner>/claude-code-setup`)

## Part B: clean repo and release

### 1. Prepare the release in the working repo

- [ ] On a `docs/release-0.1.0` branch: change `## [Unreleased]` in
  `CHANGELOG.md` to `## [0.1.0] - <YYYY-MM-DD>`, leave an empty
  `## [Unreleased]` above it, check `package.json` says `0.1.0`
- [ ] `npm test` and `npm run lint` pass; merge to `main` (fast-forward)
- [ ] CI is green on all six jobs for that commit

### 2. Make the clean copy

- [ ] Export the tracked files only (nothing git-ignored, no `CLAUDE.local.md`):

  ```sh
  mkdir ../claude-code-setup-clean
  git archive main | tar -x -C ../claude-code-setup-clean
  cd ../claude-code-setup-clean
  git init -b main
  ```

- [ ] Set the commit identity for this repo only, with the GitHub noreply
  address (Settings → Emails shows it):

  ```sh
  git config user.name "<display name>"
  git config user.email "<id>+<owner>@users.noreply.github.com"
  ```

- [ ] One commit: `git add -A && git commit -m "chore: first public release"`

### 3. Check the copy before it leaves the machine

- [ ] `git log --format='%an <%ae> | %cn <%ce>'` shows only the noreply address
- [ ] `npm test` and `npm run lint` pass
- [ ] `gitleaks git .` and `gitleaks dir .` report no leaks
- [ ] Word search (same list as part A) is clean
- [ ] `git ls-files` matches the working repo's `git ls-files`, and
  `CLAUDE.local.md` is not in it

### 4. Swap the repos on GitHub

- [ ] Rename the working repo, keep it private:
  `gh repo rename claude-code-setup-archive --repo <owner>/claude-code-setup`
- [ ] In the old checkout, point `origin` at the new name
  (`git remote set-url origin https://github.com/<owner>/claude-code-setup-archive.git`)
- [ ] Create the new repo, private, and push the clean copy:
  `gh repo create <owner>/claude-code-setup --private --source . --push`

### 5. Check the new repo

- [ ] CI runs and is green on all six jobs
- [ ] README renders; relative links and Mermaid diagrams work
- [ ] GitHub detects the MIT license
- [ ] Repo description and topics set; no wiki or projects tabs needed
- [ ] Commits on GitHub show the noreply address, not a personal one

### 6. Tag the release

- [ ] `git tag -a v0.1.0 -m "v0.1.0"` and `git push origin v0.1.0`
- [ ] Optionally a GitHub release for `v0.1.0` with the changelog section as
  notes

### 7. Visibility (owner only)

- [ ] The owner decides whether and when the new repo becomes public, and
  flips it in the repo settings. No script or assistant does this step.
- [ ] After the flip: open the repo logged out and check that nothing private
  is visible

### 8. After publishing

- [ ] CI has passed at least once on all six jobs, and the CI badge is added
  back to the README
- [ ] Future work happens in the new repo; the archive stays private
