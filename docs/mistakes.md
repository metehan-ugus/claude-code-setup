# Mistakes log

Things that went wrong while building this setup, and what changed because of
them. Draft: entries are collected as they happen and edited in milestone 6.

## The GitHub guard read a heredoc body as commands

**What happened.** Claude wrote a file with `cat > file <<'EOF' … EOF`. The
body was ordinary text, but it mentioned `git push` and contained backticks.
The guard split the whole command on newlines, so every line of the body was
treated as a command of its own, and the backticks sent it to the
pattern scanner. The user got a confirmation prompt for a command that changed
nothing on GitHub.

**It happened again while fixing it.** The new tests for this bug contain the
text `gh repo edit --visibility public` inside a heredoc. Appending them with
`cat >> test.js <<'EOF'` was denied outright by the installed guard, which
still had the bug. Claude did not look for a way around the guard; it stopped,
explained that the denial was a false alarm caused by test text, and asked how
to continue. The user approved writing the files with the editor tools instead
of the shell.

**Fix.** The parser now reads heredocs the way a shell does: it removes the body
from the command text and decides by who reads it.

- `cat` or `tee` (also when redirected to a file): the body is data and is not
  analysed.
- `bash`, `sh`, `zsh`, `pwsh`, `powershell`, including `cat <<EOF | bash`: the
  body is analysed as commands.
- Any other program (`node`, `python`, …): the body is scanned with the
  cautious patterns, as before.
- In an unquoted heredoc, `$(...)` and backticks are still checked, because the
  shell runs them before any program reads the body.

Tests were written first and failed (6 of 49) before the fix.

**Lesson.** A guard that raises false alarms trains people to click "yes".
Parse the shell construct properly instead of widening the patterns.
