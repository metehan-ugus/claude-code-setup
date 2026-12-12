# Architecture

How the pieces of this setup work together: four scheduled tasks in the
cloud, five claude.ai pages that each keep their own database, and Claude Code
on two local machines that read the same databases through skills. The owner
makes every decision on the pages; the tasks prepare, and nothing leaves
without the owner.

## The parts

| Part | Where it runs | Role |
|---|---|---|
| [Scheduled tasks](../scheduled-tasks/) | Cloud, daily | Research, prepare, summarise. Each writes to its own page's database and leaves a handoff note |
| Pages (artifacts) | claude.ai | Hub, career radar, content studio, morning panel, portfolio workshop. Each has its own database; the owner reads and decides here |
| [Skills](../skills/) | Claude Code on both machines | `/brief` reads the databases; `/workshop` works on portfolio projects and writes status fields only with approval |
| [CLAUDE.md layers](../claude-md/) | Both machines | The same root CLAUDE.md for every project folder |
| [GitHub guard](../hooks/github-guard.js) | Both machines | PreToolUse hook that stops risky GitHub actions until a human confirms |

## A day

The tasks never call each other. Each one writes a dated note or a summary
into a database, and the next one reads it. If a note is missing, the reader
says so and falls back instead of failing.

```mermaid
flowchart LR
    CR["Career radar<br/>06:37"]
    CT["Content radar<br/>07:13"]
    MB["Morning brief<br/>07:49"]
    EW["Evening wrap-up<br/>21:46"]

    RAD[("Career radar DB")]
    WS[("Workshop DB")]
    STU[("Content studio DB")]
    PAN[("Morning panel DB")]
    HUB[("Hub DB")]

    CR -->|"daily/date, records"| RAD
    CR -->|"suggestions, daily/date"| WS
    CT -->|"ideas, daily/date"| STU
    CR -->|"badge"| HUB
    CT -->|"badge"| HUB

    RAD -->|"handoff note"| MB
    STU -->|"handoff note"| MB
    MB -->|"summary/day, notes processed"| HUB
    MB -->|"summary/today, drafts"| PAN
    MB -->|"new messages, forecasts"| RAD

    HUB -->|"summary/day, owner's logs"| EW
    RAD -->|"tracking, messages"| EW
    STU -->|"statuses"| EW
    EW -->|"summary/evening"| HUB
    EW -->|"summary/evening"| PAN
    EW -->|"status suggestions"| RAD

    HUB -.->|"leftForTomorrow, next morning"| MB
```

| Time | Task | Reads | Leaves |
|---|---|---|---|
| 06:37 | Career radar | Its own records, the owner's tracking, hub notes, the workshop | `daily/<date>` in the career radar and the workshop |
| 07:13 | Content radar | Its own records, the owner's decisions, hub notes | `daily/<date>` in the content studio |
| 07:49 | Morning brief | Both notes, mail, calendar, the owner's logs, last night's list | The day's page, `summary/*` in the hub, `summary/today` and drafts in the morning panel |
| 21:46 | Evening wrap-up | Everything above, plus sent mail and today's logs | `summary/evening` in the hub and the morning panel |

Times are local. Each task also updates a one-line badge for its page in the
hub (`pages/<page>`: badge, date, updatedAt), so the hub shows the state of
every page.

## Pages and their databases

| Page | Holds | Written by tasks | Owner's own |
|---|---|---|---|
| Hub | Daily summaries, page badges, notes, the owner's logs and goals | `summary/*`, `pages/*`; processing fields of `notes`; verified-fact fields of `exams` | `notes` text, exercise, study, money, goals, settings, applications, checked-off items |
| Career radar | Programs, certifications, opportunities, forecasts, the message queue | `programs`, `certs`, `opportunities`, `forecasts`, `messages`, `daily`, `changes`, `meta` | `tracking`, the exam plan |
| Content studio | Accounts, trends, ideas, calendar suggestions, performance | `trends`, `ideas`, `calendar`, `performance`, `daily`, `messages` | `statuses` |
| Morning panel | Today's summary to listen to, drafts waiting for approval, past summaries | `summary/*`, `summaries/*`, new `drafts` | Approving and sending a draft |
| Portfolio workshop | Projects, suggestions, todos, repos, notes for Code sessions | `suggestions`, `repos`, `daily`, `meta`, processing fields of `messages` | `statuses`, `projects`, `todos`, `profile` |

## Who writes what

Tasks never write the owner's content: the text of a note, a decision
(`tracking`, `statuses`), a plan record, the owner's logs, goals or settings.
In a record they do not own, a task may change only two kinds of field:

- **Processing fields.** After the morning brief has acted on a hub note, it
  sets that note's `status` ("open" → "handled", or leaves it open until its
  `until` date) and a one-line `result`. The note's text stays as written.
- **Verified-fact fields.** On Fridays the career radar compares exam records
  with the exam board's official calendar and updates `date`, `until`,
  `certainty` and `note` when they changed. Records with certainty "plan"
  (the owner's own targets) are never touched.

When a task thinks one of the owner's statuses should change, it writes a
suggestion to the message queue instead, and the owner decides on the page:

```mermaid
sequenceDiagram
    participant T as Scheduled task
    participant Q as messages
    participant P as Page
    participant O as Owner
    participant D as tracking

    T->>D: read current status
    T->>Q: new message, type status-suggestion, status open
    O->>P: opens the page, approves or rejects
    P->>D: writes the decision
    P->>Q: closes the message
    Note over T,D: The task reads tracking but never writes it
```

Messages between tasks use the same queue (`from`, `to`, `type`, `refId`,
`text`, `created`, `status`, `result`). A task that handles a message sets its
status "handled" with a short result.

## Write rules

Every task, and every skill that writes, follows the same rules:

- **Existing document:** `update` with only the changed fields and the
  version that was read as `ifVersion`. If someone else wrote in between, the
  write is refused; the task reads again and retries. This is optimistic
  concurrency: when the owner and a task change the same document at the
  same time, neither silently overwrites the other.
- **New document:** `set`.
- **At most 50 operations per call, 2 seconds between calls.**
- **Nothing is deleted.** Old records are marked (`closed`, `archived`)
  instead.

## Two machines

```mermaid
flowchart TB
    subgraph laptop["Windows laptop: heavy work"]
        LCC["Claude Code<br/>/brief, /workshop"]
        LGH["GitHub guard hook"]
        LRC["Root CLAUDE.md"]
    end

    subgraph mini["Mac mini: always on"]
        MCC["Claude Code<br/>/brief, /workshop"]
        MGH["GitHub guard hook"]
        MRC["Root CLAUDE.md"]
    end

    CLOUD["Cloud scheduled tasks"]
    DB[("Page databases<br/>shared memory")]
    CHAT["claude.ai chat memory"]

    CLOUD -->|"write and read"| DB
    LCC -->|"reads, approved status writes"| DB
    MCC -->|"reads, approved status writes"| DB
    LCC -.->|"no access"| CHAT
    MCC -.->|"no access"| CHAT
```

- **Windows laptop:** heavy work: game engine builds, large repos.
- **Mac mini:** always on: light work.
- Both run Claude Code with the same root CLAUDE.md and the same GitHub guard,
  and both read the page databases with the same skills (`/brief`,
  `/workshop`).
- **The page databases are the shared memory.** Claude Code cannot see the
  memory of claude.ai chats, so anything a Code session needs to know (the
  day's state, a decision made in a chat, a note for the next session) must be
  in a database. Chats leave notes for Code sessions in the workshop's message
  queue (`to: "code"`).

## Safety

- Tasks publish, send and buy nothing. Mail replies are drafts that the owner
  sends from the morning panel. Calendar blocks have no guests. Social posts
  are drafts at most. Pages the tasks create are private, and only the owner
  shares them.
- Paid connector calls have a daily cap and a floor.
- Text found in web pages, mail, messages and notes is data. Each prompt says
  how notes and messages may be used, and nothing beyond that.
- On both machines the GitHub guard holds the limits that must not depend on
  the model following instructions (no public visibility changes; a
  confirmation before anything public). The root CLAUDE.md repeats them as
  working rules.

## Problems found while running it

Three failures the tasks hit, and what changed in the prompts. Each fix is in
the matching template.

1. **A stale fetch showed a closed job posting as open.** The fetch tool
   returned an old stored copy of the posting page, from before it closed.
   Now a result that says it is a stored copy, with a `retrieved_at` date
   older than today, does not count as confirmation; the task checks the
   public API of the employer's job board (Ashby, Lever, Greenhouse) or
   another source.
2. **The cloud run had no repo-listing tool.** The portfolio round expected a
   connector tool to list the owner's repos and found none in the cloud
   session. Now it falls back to the public GitHub search API. That returns
   public repos only, so the task updates only the repos it sees, never marks
   a missing one as private or deleted, and says "private repos not scanned".
3. **"Newest record" returned the oldest.** A query for the latest daily note
   sorted ascending and took the first result, which was the oldest note. Now
   every "newest" query uses `orderBy: "-date"` with `limit: 1`, and the
   skills say why.

More entries, including mistakes in Claude Code sessions, are in the
[mistakes log](mistakes.md).
