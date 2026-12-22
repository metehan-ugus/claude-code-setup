# Publishing checklist

How this repo went public. The working repo was not made public: its history
contains drafts with private notes and the author's personal commit e-mail,
and old commits can stay reachable on GitHub after a history rewrite in
place. Instead the history was copied into a fresh clone, cleaned there, and
pushed to a new repo that takes the original name. The working repo was
renamed and stays private.

`<owner>` is the GitHub account and `<id>` its numeric user id
(`gh api user --jq .id`). Run everything from a shell where the
[GitHub guard](../README.md#github-guard) is active: it lets a push to a
private repo through, asks before a push to a public repo or one whose
visibility it cannot check, lets the rename of the private working repo
through (it checks the repo given with `--repo`, not the new name), and
denies the visibility change, which the owner makes by hand.

## Part A: content and checks (done)

- [x] Mistakes log complete ([`mistakes.md`](mistakes.md))
- [x] MIT license, `CHANGELOG.md` with an Unreleased section
- [x] CI on Ubuntu, Windows and macOS, Node 18 and 22, actions pinned to SHAs,
  `permissions: contents: read`, manual runs through `workflow_dispatch`:
  the workflow passes `actionlint`, and all six jobs passed on the first run
- [x] Private context moved from `CLAUDE.md` to the git-ignored
  `CLAUDE.local.md`
- [x] README: quick start, license section
- [x] gitleaks scan of the full history and the working tree: no findings
- [x] Word search of the working tree for personal, client and machine names,
  user paths and UUIDs: clean (the only allowed hits are the copyright line in
  `LICENSE` and the repo's own address `<owner>/claude-code-setup`)

## Part B: clean repo and release

### 1. Make the clean copy

- [x] Clone the working repo into a new folder; the working folder is not
  touched:

  ```sh
  git clone --no-local claude-code-setup claude-code-setup-clean
  cd claude-code-setup-clean
  ```

- [x] Rewrite the whole history with
  [`git filter-repo`](https://github.com/newren/git-filter-repo) (install it
  with `pip install git-filter-repo`; if `git filter-repo` is not on `PATH`,
  run it as `python -m git_filter_repo`):
  - `--file-info-callback`: in the root `CLAUDE.md` only, cut every heading
    that mentions "private context" up to the next top-level heading, or to
    the end of the file when it is the last section. Other files are left
    alone.
  - `--name-callback` and `--email-callback`: author and committer become
    `<display name> <<id>+<owner>@users.noreply.github.com>`.
    `Co-Authored-By` lines in messages are kept.
  - `--message-callback`: early subjects that predate Conventional Commits
    are rewritten with the same meaning; bodies are kept.

### 2. Check the copy before it leaves the machine

- [x] The tree of the last commit is identical to the working repo's `main`
  (`git diff <working-main> HEAD` is empty; same tree hash)
- [x] Word search (same list as part A, plus any `#`, `##` or `###` heading
  containing "private context") is clean in every commit, not just the last
  one: loop over `git rev-list HEAD` and `git grep` each commit
- [x] `git log --format='%an <%ae> | %cn <%ce>' | sort -u` shows only the
  noreply address
- [x] `gitleaks git .` and `gitleaks dir .` report no leaks
- [x] `npm test` and `npm run lint` pass
- [x] Commit count is the same before and after; no commit became empty

### 3. Prepare the release in the clean copy

- [x] Set the identity for this repo only, so the release commit and the tag
  use the noreply address too:

  ```sh
  git config user.name "<display name>"
  git config user.email "<id>+<owner>@users.noreply.github.com"
  ```

- [x] In `CHANGELOG.md` change `## [Unreleased]` to
  `## [0.1.0] - <YYYY-MM-DD>` and leave an empty `## [Unreleased]` above it;
  `package.json` says `0.1.0`; README and ROADMAP describe this repo as the
  published copy
- [x] One `chore(release): 0.1.0` commit and an annotated tag:
  `git tag -a v0.1.0 -m "v0.1.0"`; the tagger is the noreply address

### 4. Swap the repos on GitHub

- [x] Rename the working repo, keep it private:
  `gh repo rename claude-code-setup-private --repo <owner>/claude-code-setup`
- [x] Create the new repo without pushing yet. This one was public from the
  start, because the clean copy had already passed every check in step 2.
  The more careful order is private first, then step 5, then step 6:
  `gh repo create <owner>/claude-code-setup --private`
- [x] Turn Actions off in the new repo before the first push, so runs do not
  pile up while billing is not set up
- [x] Push `main` and the tag: `git push -u origin main` and
  `git push origin v0.1.0`
- [x] Local folders: the old checkout becomes `claude-code-setup-private`
  with `origin` pointing at the renamed repo; the clean copy becomes
  `claude-code-setup` with `origin` pointing at the new repo; copy
  `CLAUDE.local.md` over and check `git check-ignore CLAUDE.local.md`

### 5. Check the new repo

- [x] Default branch is `main`, commit count and tag match the local copy
- [x] README renders; relative links and Mermaid diagrams work
- [x] GitHub detects the MIT license
- [x] Repo description and topics set
- [x] Commits on GitHub show the noreply address, not a personal one
- [x] Optionally archive the old private repo (read-only, reversible)

### 6. Visibility (owner only)

- [x] The owner decides whether and when the new repo is public. No script or
  assistant makes that decision.
- [x] After the flip: open the repo logged out and check that nothing private
  is visible

### 7. After publishing

- [x] Turn Actions on and start the workflow by hand (`workflow_dispatch`);
  once all six jobs pass, add the CI badge back to the README
- [x] Optionally a GitHub release for `v0.1.0` with the changelog section as
  notes
- [x] Future work happens in this repo; the working repo stays private
