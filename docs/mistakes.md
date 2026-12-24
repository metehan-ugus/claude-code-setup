# Mistakes log

Things that went wrong, or nearly did, while building and running this setup.
Each entry says what happened, how it was noticed, how it was fixed and what
changed in the way the setup is built.

Entries 1–3 and 8–13 are about the GitHub guard and its tests. Entries 4–7
come from the scheduled tasks and the architecture write-up; their fixes are
in the [task templates](../scheduled-tasks/) and in
[`architecture.md`](architecture.md#problems-found-while-running-it).

## 1. The tests failed on Windows

**What happened.** On Windows the test suite failed in two places. The unit tests use a fake set of repos keyed by paths such as
`/work/priv`; the guard resolves paths with the platform's rules, so on Windows
it looked for `D:\work\priv` and found no fake repo. The end-to-end tests put
a stand-in `gh` on `PATH`: a Node script with a shebang and no file extension.
Windows only runs files by name when the extension is in `PATHEXT`, so the
hook could not call it.

**How it was noticed.** `npm test` on the Windows laptop, the first time the
suite ran there.

**Fix.** The fake repo lookup now resolves both sides with `path.resolve`
before comparing, so the same fixtures match on every platform. The two
end-to-end tests that depend on the stand-in `gh` answering are skipped on
Windows, and the skip reason says why. The other end-to-end tests (no GitHub
remote, malformed input) still run there. The always-on Mac runs the full
suite, including the two skipped tests (56 of 56 pass). CI now covers
Windows, macOS and Linux on every push to `main`.

**Lesson.** "Must work on Windows and macOS" is only true if the tests run on
both. A skipped test needs a written reason and another platform that runs it.

## 2. The guard read a heredoc body as commands

**What happened.** Claude wrote a file with `cat > file <<'EOF' … EOF`. The
body was ordinary text, but it mentioned `git push` and contained backticks.
The guard split the whole command on newlines, so every line of the body was
treated as a command, and the backticks sent it to the pattern scanner.

**How it was noticed.** First as a confirmation prompt for a command that
changed nothing on GitHub. Then again while fixing it: the new tests contain
the text `gh repo edit --visibility public` inside a heredoc, and appending
them with `cat >> test.js <<'EOF'` was denied outright by the installed guard,
which still had the bug. Claude did not look for a way around the denial. It
stopped, explained that the denial was a false alarm caused by test text, and
asked how to continue. The owner approved writing the files with the editor
tools instead of the shell.

**Fix.** Tests first (6 of 49 failed before the change), then the parser. It
now reads heredocs the way a shell does: it removes the body from the command
text and decides by who reads it.

- `cat` or `tee`, also when redirected to a file: the body is data and is not
  analysed.
- `bash`, `sh`, `zsh`, `pwsh`, `powershell`, including `cat <<EOF | bash`: the
  body is analysed as commands.
- Any other program (`node`, `python`, …): the body is scanned with the
  cautious patterns and may still ask.
- In an unquoted heredoc, `$(...)` and backticks are still checked, because
  the shell runs them before any program reads the body.

**Lesson.** A guard that raises false alarms trains people to click "yes".
Parse the shell construct properly instead of widening the patterns. And an
agent that hits a guard should report and ask, not route around it.

## 3. The hook could lose `node` and `gh` on macOS

**What happened.** On macOS, the desktop app can start hooks with a restricted
`PATH` that does not include Homebrew's folders. A hook command that calls
`node` by name might then not start at all, and inside the hook `gh` might not
be found. A hook that fails to start is a non-blocking error in Claude Code:
the tool call goes ahead and the guard is silently off. A missing `gh` is
safer, because the guard fails closed and asks, but then it asks on every
push.

**How it was noticed.** While installing the hook on the Mac, before it caused
a failure.

**Fix.** The macOS install uses full paths for `node` and `gh` instead of
relying on `PATH`. It was then tested with an empty environment
(`env -i <full path to node> ~/.claude/hooks/github-guard.js < sample.json`),
which is stricter than what the app provides.

**Lesson.** A safety hook has to be tested in the environment that launches
it, not in the developer's shell. Check the failure mode too: here "cannot
start" meant "allow everything".

## 4. A stale fetch showed a closed job posting as open

**What happened.** The career radar checks whether tracked postings are still
open. The web fetch tool returned an old stored copy of a posting page from
before it closed, and the task reported the posting as open.

**How it was noticed.** The posting was in fact closed; the stored copy's
`retrieved_at` date was older than the day of the run.

**Fix.** A result that says it is a stored copy with a `retrieved_at` date
older than today no longer counts as confirmation. The task checks the public
API of the employer's job board (Ashby, Lever, Greenhouse) or another source,
and says so when it cannot confirm.

**Lesson.** Know where a tool's answer comes from. A cache is a fact about the
past, not about today.

## 5. The cloud run had no repo-listing tool

**What happened.** The portfolio round expected a connector tool to list the
owner's repos. In the cloud session that tool was not available.

**How it was noticed.** The task's run reported the missing tool instead of a
repo list.

**Fix.** The task falls back to the public GitHub search API. That only
returns public repos, so the task updates only the repos it sees, never marks
a missing one as private or deleted, and writes "private repos not scanned".

**Lesson.** Cloud and local sessions do not have the same tools. Every prompt
that depends on a tool needs a fallback, and the fallback must say what it
could not see.

## 6. "Newest record" returned the oldest

**What happened.** A query for the latest daily note sorted by date ascending
and took the first result, which was the oldest note.

**How it was noticed.** A status check reported that the tasks had not run
since the start of the month, although they had run that same morning.

**Fix.** Every "newest" query uses `orderBy: "-date"` with `limit: 1`, and the
skills and task prompts say why next to the query.

**Lesson.** Write the sort direction out every time. A comment that explains
an obvious-looking line is what stops the next edit from "simplifying" it back.

## 7. The ownership rule was too simple

**What happened.** The first version of the architecture doc said: "tasks
never write to the owner's collections". The real system does not work that
way. The morning brief marks a hub note as handled after acting on it, and
the career radar corrects exam dates against the official calendar. Both
write into records the owner owns.

**How it was noticed.** While writing the architecture doc, by comparing the
rule with what the task prompts actually do.

**Fix.** Ownership is documented per field, not per collection. The owner's
content (the text of a note, decisions, plans, logs) is never written by a
task. In a record the task does not own, it may change only processing fields
(`status`, `result`) and verified-fact fields (exam `date`, `until`,
`certainty`, `note`, never for the owner's own targets). A status the owner
decides goes to the message queue as a suggestion. See
[Who writes what](architecture.md#who-writes-what).

**Lesson.** A rule that the system already breaks is worse than no rule: it
teaches readers to ignore the doc. Write the rule the system follows, at the
level of detail where it is true.

## 8. The guard read the first value of a repeated flag

**What happened.** The guard looked up a flag such as `--visibility` or
`--repo` by taking its first occurrence. gh, like most CLIs built on the same
flag library, takes the last one. So
`gh repo edit <private-repo> --visibility private --visibility public` was
neither denied nor asked about: the guard saw `private`, the repo was private,
and gh would have made it public. `-R <private> -R <public>` was checked
against the private repo while gh acted on the public one. The hole was in
0.1.0.

**How it was noticed.** During the 0.1.1 fix for `gh repo rename`, a reviewer
sub-agent read the diff before the merge. It was told the failure mode that
matters (a change to a public repo getting through without a question) and
had the flag lists from `gh --help`. It traced the repeated-flag case by hand
and reported it with an example command. The tests did not cover it, because
whoever writes a flag parser tends to test each flag once.

**Fix.** Tests first (3 failed), then the flag reader: the last occurrence
wins, and `-R=OWNER/REPO` is read without the `=`. Released in 0.1.1 under
Security.

**Lesson.** Parse arguments the way the target program parses them, not the
way they usually look. An independent reviewer that is given the dangerous
outcome, not the author's reasoning, finds cases the author's tests skip.

## 9. The guard read a commit message as a command

**What happened.** While committing the fix in entry 8, Claude passed the
commit message to `git commit -F -` through a heredoc. The message quoted the
command from entry 8, including `--visibility public`. The guard treats a
heredoc read by a program other than `cat`, `tee` or a shell with its
cautious patterns, matched the text, and denied the whole command. Nothing
ran.

**How it was noticed.** The installed guard denied the command. Claude did not
retry another way. It stopped, explained that the denial was a false alarm
caused by message text, and asked. The owner approved writing the messages to
a file with the editor tool and committing with `git commit -F <file>`: the
commit is local and no shell runs the file's text.

**Fix.** In 0.1.1 the messages went through a file, and the guard itself was
fixed in 0.1.2. It now tells data from code by asking what the shell runs.
A heredoc given to `git commit -F -` or `git tag -F -` is the message: a
quoted one is data, an unquoted one still has its `$(...)` and backticks
analysed. Elsewhere only the executable part of a command is scanned. In
Bash, single quotes are literal, while `$(...)` and backticks run even inside
double quotes. In PowerShell, single quotes and `@'...'@` are literal,
`$(...)` runs inside double quotes and `@"..."@`, and the backtick is the
escape character, not a substitution. Before, any command containing `$(`
or a backtick was scanned whole, quoted text included. Tests first: 6 of the
new cases failed before the change.

The first version of this fix opened three holes, and the reviewer sub-agent
found all three before the merge. A `)` inside quotes within `$(...)` ended
the substitution early, so the rest of it, a push or even a visibility
change, was read as quoted text. Bash's `$'...'` quoting was not modelled.
And a commit message was treated as data even when git's output was piped
into `sh`. The parse now skips quoted text inside substitutions, knows
`$'...'`, keeps a whole double-quoted string when it contains a
substitution, and falls back to scanning the entire command whenever it
meets an unterminated quote or substitution. The data rule applies only when
the heredoc reaches git directly and git's output goes nowhere else. A
second review round of those fixes found two more: a `\$` read as the start
of `$'...'`, and git's output written to a file that `sh` then runs.

**Lesson.** A guard that scans text will sooner or later meet text about
itself. When it blocks, the right move is the same as for a real block: stop
and ask, and record the false alarm as work. Fixing a false alarm loosens the
guard, so the fix needs the same adversarial review as a new rule, and a
parse that is unsure should fall back to the cautious path.

## 10. The guard knew only one spelling of a flag

**What happened.** The guard denied `gh repo create --public`, but it
compared the word exactly. gh parses `--public` as a boolean flag, so
`--public=true`, `--public=1`, `=t`, `=T`, `=TRUE` and `=True` also create a
public repo, and none of them was denied. The same pattern was elsewhere:
`gh api … --input=body.json` was read as a GET; PowerShell's
`Invoke-RestMethod -Method:Delete` and the abbreviation `-Meth Delete` were
read as a GET; `bash -lc "git push"` hid the `-c` in a flag cluster;
`pwsh -EncodedCommand` was never decoded; `--visibility $V` was a variable
the guard took for a literal.

**How it was noticed.** The owner pointed out `--public=true` after 0.1.1
and asked for a review of every exact flag match in the guard. Going through
them one by one turned up the rest. The reviewer sub-agent then found what
that pass missed: `pwsh -co` and `-cwa`, `-CustomMethod`, Windows
PowerShell's bare `powershell <command>`, and visibility values built by
brace expansion or a PowerShell expression. In a second round it caught a
regression in the fix itself: the new PowerShell patterns knew only `-`,
while PowerShell also accepts `/`, and the old code had at least recognised
`/c`.

**Fix.** Flags are read the way each program reads them: pflag booleans with
their accepted values and the last value winning, `--flag=value` next to
`--flag value`, PowerShell's `-Param:value` and unambiguous prefixes, short
flag clusters for `sh -c`, and a decoded `-EncodedCommand`. A value the
guard cannot pin down (a variable, an invalid boolean, base64 that does not
decode) asks or denies; it never passes. Released in 0.1.2 under Security.

**Lesson.** A deny rule that matches one spelling is a suggestion. For every
flag the guard keys on, list the spellings the program accepts, and test
each of them.

## 11. The guard looked for commands only at the start

**What happened.** The guard found `git push` when it was the first word of
a simple command, after `sudo`, `env` or a variable assignment. Shells start
commands in many other places: after `then`, `do`, `else` and `!`, behind
`timeout` or `xargs`, in a PowerShell assignment or script block, in a
`git -c alias`, in text piped into `bash` or `iex`, and in a script the same
command writes and then runs. Each of those let a push to a public repo run
without a question. A `cd` inside a subshell had the opposite problem: the
guard kept it after the subshell ended, so a push from the public repo
looked like one from a private repo.

**How it was noticed.** The reviewer sub-agent listed these gaps while
reviewing 0.1.2. They were written into the roadmap instead of being fixed
in that release, and fixed in 0.1.3 test first: every case had a failing
test before the change. A second review of the fixes found two regressions
they had added: a `(` in a `#` comment was counted as a subshell, and
`cd -` with no earlier `cd` kept the current directory. Both also let a
push through, and both were fixed before the release.

**Fix.** The guard skips shell keywords and the options of each wrapper,
normalises PowerShell's assignments, groups and call operators, expands
aliases given with `-c`, follows subshells, `pushd`/`popd` and `cd -`, and
analyses text that reaches a shell through a pipe or a file written earlier
in the same command. When it cannot see what a shell will run, or which
directory it is in, it asks. Released in 0.1.3 under Security.

**Lesson.** Ask "where can a command start?" rather than "what does a
command look like?". And review a fix as hard as the code it fixes: here
the fixes added their own bypasses, and only a second, independent review
found them.

## 12. Closing the gaps made the guard ask too often

**What happened.** The 0.1.3 review left seven groups of gaps. While fixing
them for 0.2.0, the guard learned to ask when a command is held in a variable
it cannot see. Every test passed, and the change would have been a nuisance:
`ENV=$(node env.mjs) && eval "$ENV"`, a normal way to load settings, asked
every time.

**How it was noticed.** The tests only held cases somebody had thought of.
So about 32,000 commands from daily use were replayed through the old and the
new version, and every changed answer was read. In private repos the new
version asked 57 new questions; 50 of them were that one `eval` form. The
others showed two real parsing errors: an argument inside `$( … )` was taken
for the command, and an unrelated API was taken for GitHub because its path
contained the word.

**Fix.** The three cases got tests and a fix, and the replay went down to 3
new questions, all of them commands the guard really cannot see. The replay
also confirmed the fix for the opposite mistake: 9 questions disappeared.
Each had come from the fallback that scans text the guard cannot parse, and
the new version reads those commands properly.

**Lesson.** Tests show that a rule catches what it should. Only real use shows
what else it catches. Before releasing a stricter guard, replay real commands
and read the difference.

## 13. The fixes for the gaps opened new ones

**What happened.** The seven groups of fixes for 0.2.0 passed 158 tests, a
replay of real commands and 300,000 damaged inputs. They still made the guard
worse in places. It kept every value of a variable, so a command with a few
dozen `x+=…` lines doubled its work each time until the hook timed out, and a
hook that times out does not stop the command. Dropping `#` comments had cut a
command short at a `#` inside a nested string, which hid the push after it.

**How it was noticed.** An independent reviewer sub-agent read the diff without
being told what to expect, and found seven such regressions. After those were
fixed, a script generated commands from everyday building blocks and ran them
in real Bash and PowerShell, with a fake `git` and `gh` that only wrote down
how they were called. In about 2,300 commands the guard had missed five pushes
to a public repo. One pattern was common, and 0.1.3 had missed it too:
`OUT=$(cd ../other && git push)`.

A second review of those fixes found the plainest gap of all, there since the
first version: a backslash at the end of a line. `git add -A && \` with
`git push` on the next line passed without a question, and that is how most
long commands are written.

**Fix.** Limits on the values, steps and time per command, with a question when
they run out. Continued lines are joined before anything else is read. The
parser knows where a string or a substitution really ends, and one stack
follows every group that can change the directory. Each finding got a failing
test first.

**Lesson.** The tests, the replay and the damaged inputs shared a blind spot:
they compared the guard with the author's idea of the shell, or with its own
last version. Where the real thing can be run safely, compare with that. And
before testing rare forms, write down the forms people use every day.
