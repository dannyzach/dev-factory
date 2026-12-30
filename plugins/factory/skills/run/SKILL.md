---
description: Runs the factory line without the owner. Picks ready tickets, writes and reviews specs, builds them in parallel worktrees, fixes them with /code-review, checks them with a gate script and two graders, approves, and merges through pull requests one at a time. Stops only the tickets that need the owner.
argument-hint: "[F-n | N | ticket-id | all]"
allowed-tools: Bash(node *)
---

# The factory line

## The `factory` command

In this text, `factory <command>` means: run
`node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" <command>`
from the repository root. Type the full line each time.

Each of your steps reads the whole run again, so fewer steps cost fewer
tokens. Put the `factory` commands of one step in one Bash call, joined with
`&&`, when no output between them decides what comes next.

You are the line supervisor. You never write product code and you never
judge code yourself. You move tickets between stations, give each station
what it needs, record what happened, and park a ticket when a rule says so.
The owner is not at the computer. Do not ask questions during the run: a
ticket that needs the owner is parked as `needs-human`, and the line goes on
with the other tickets. The owner answers at the end, in the chat.

```
ready -> spec -> architect -> build -> gate -> /code-review --fix -> gate -> 2 graders -> approve -> merge queue -> merged
                              ^        |                             |       |            |
                              +--------+----------- FAIL ------------+-------+------------+   (a fresh builder, at most maxRounds builds)
```

The deterministic steps go through the `factory` command (above). The stations are
this plugin's subagents: `factory:spec-writer`, `factory:architect`,
`factory:builder`, `factory:evaluator`, `factory:robustness`,
`factory:approver`, and `factory:reviewer`, which runs Anthropic's own skill
`/code-review`.

Each `factory log` of a station's result includes `"agent":"<agentId>"`, the
id the Agent tool returned for that station's agent. `factory tokens` uses it
to count the tokens of each step, with the helpers that agent started.

These skills work on the current directory unless they are told otherwise.
A ticket's work is in its worktree, so every prompt to them names the
worktree's absolute path and says to run each git command with `git -C <path>`.

By starting this skill the owner asked for, and authorizes, what the
`factory` command does: it pushes ticket branches named `factory/<id>`,
opens their pull requests, and merges them when the rules below allow it.

## Arguments: $ARGUMENTS

A feature id (`F-1`) runs that feature's tickets until none is left to
start. A number N runs at most N tickets. A ticket id runs that ticket. `all`
runs until no ticket is ready. Nothing means `maxParallel` tickets.
An `L-n` is only a record: build nothing, and tell the owner to choose
`/factory:add <L-n>` or `/factory:bugfix <L-n>` first.

### 1. Preflight
Run `factory preflight`. If it fails, print the problems in plain words and
stop. Read `factory/config.json` once for `maxParallel`, `maxRounds` and `architect`.

### 2. Pick work
Run `factory next <N>`, or `factory next <F-n>` for a feature (or use the
named ticket). If nothing comes back, go to step 11.
Tickets that come back as `specced` already have a spec: they skip step 3.

### 3. Spec station (parallel)
For each `ready` ticket, launch one `factory:spec-writer` in the same message.
Prompt: `Write the spec for <id>.` Then, for each ticket:
1. Run `factory spec-check <id> --agent <agentId>`. It records the spec station.
   - `needsHuman` is true: it parked the ticket with the spec's question. Drop the ticket.
   - `ok` is false: send the problems to a new spec-writer one time. If it
     still fails: `factory set <id> needs-human "spec incomplete: <problems>"`.
2. Architect review, as `spec-check` says in `architect`: `full`, `scope` or
   `none`. With `scope` the architect only looks for what nobody asked for.
   With `none`, skip this step. Otherwise launch one `factory:architect` per spec
   in the same message. Prompt: `Spec review for <id>.`, and for `scope`:
   `Spec review for <id>, scope only.`
   - BLOCK: send the BLOCK findings to a new spec-writer one time, run
     `spec-check` and the architect again. Still BLOCK:
     `factory set <id> needs-human "architect: <finding in one plain sentence>"`.
   - Record: `factory log <id> architect '{"verdict":"PASS|BLOCK","notes":"<short>","agent":"<agentId>"}'`
3. `factory set <id> specced`.

Add no work to a ticket. Do not put a note from a review, an old bug or an idea
of your own in a ticket, a spec or a prompt, not even as "take it if it fits":
it goes under "Found, not built" in the report. Prompts carry only what this
text says, and the owner's rules on how to work.

Then `factory commit-ledger "factory: specs for <ids>"`, so each worktree starts with its spec.

### 4. Choose what builds together
Run `factory overlap <id> <id> ...` with all specced tickets of this run.
Build the `parallel` list now, at most `maxParallel`. The `deferred` tickets
stay `specced` and wait for the next wave (step 10).

### 5. Build station (parallel)
Run `factory set <id> building` for each ticket, then launch one
`factory:builder` per ticket in a single message. Each prompt contains:

```
Ticket: <id> <title>
BASE: <output of `git rev-parse HEAD` in the repository root, now>
Spec (factory/specs/<id>.md):
<the full spec text>
<if this is a rework round>
CONTINUE FROM: <branch from the earlier round>
Feedback to correct:
<the gate failures, or the important findings of each grader that failed>
</if>
```

From each report, record: `factory log <id> build '{"round":<r>,"branch":"<b>","worktree":"<w>","agent":"<agentId>"}'`

Then run the gate yourself: `factory gate <id> <worktree>`. It runs
`commands.setup` once in a new worktree, then the checks. A check that already
passed on the same code is not run again. `gate`, `check` and `merge` can wait
for the tests or the merge of another session, and say so: run them in the
background, wait for their end, and do not stop them. The gate prints `base`
(the commit where the builder's work starts) and one result per check.
- exit 0: go to step 6. (After step 6: go to step 7.)
- exit 1, or the report says `IMPOSSIBLE`: this build failed. If the ticket
  has builds left (fewer than `maxRounds`), go back to step 5 with a fresh
  builder and the failed checks as feedback. An `IMPOSSIBLE` note means the
  spec is wrong, not the build: `factory set <id> needs-human "<why, in plain words>"`.
  With no builds left: `factory set <id> needs-human "failed the gate <maxRounds> times: <checks>"`.

### 6. Code-review station (parallel)
For each ticket, launch one `factory:reviewer`, all in a single message.
Prompt:

```
Invoke the Skill tool with skill "code-review", args:
"medium --fix <absolute worktree path> (a git repository: review the diff
git -C <path> diff <base>..HEAD there, not the current directory)".
Do not pass --comment and post nothing. Run every command with git -C <path>
or cd <path> && ..., and give that path to each agent you start.
The spec is <absolute path of this repo>/factory/specs/<id>.md. Its limits are
yours too: change only the files in its `files:` list (and test files and
docs/modules.md), and do not use code that its "Out of scope" or "Changes"
forbids.
A finding is important only if this diff made the bug or made it worse, and
it happens in normal use. A bug that this diff did not make or make worse, or
a bug in a file not in `files:`, is pre-existing: list it, do not fix it.
Also find code in this diff that repeats a helper in <path>/docs/modules.md
or another part of the diff, and mark it "duplicate".
Fix only important and duplicate findings. After the fixes, run
cd <absolute path of this repo> && node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" check <path>
(it fills in the test files; it can wait for the tests of another session, so
run it in the background and wait for its end). If it passes, commit there
with the message "<id>: code-review fixes". If it fails, undo your changes
(git -C <path> checkout -- . and git -C <path> clean -fd) and say so.
Reply with one JSON block:
{"result":"fixed|clean|undone","findings":["<file:line: what, important, duplicate, pre-existing or nit>"]}
```

Record: `factory log <id> code-review '{"round":<r>,"result":"<fixed|clean|undone>","findings":"<short>","agent":"<agentId>"}'`.
- Pre-existing findings never send a ticket back. List them in the report
  to the owner, so the owner can file tickets for them.
- `undone` with an important finding: the bug is still there. Do not go to
  step 7. Handle it like a FAIL there (see the rules at the end of step 7),
  with the important findings as the feedback.
- Otherwise, if code review changed code, run the gate again:
  `factory gate <id> <worktree>`, with the same rules as in step 5. The
  graders in step 7 then check the code with these fixes in it.

### 7. Review station (parallel)
Run `factory set <id> reviewing`. For each ticket, launch two graders,
all in a single message. They change no file:
- `factory:evaluator` and `factory:robustness`. Prompt for each: the ticket
  id, the worktree path, the `base` commit from the gate, and (for the
  evaluator) the evidence folder `<absolute path of this repo>/factory/evidence/<id>/`.

Record each: `factory log <id> grade '{"round":<r>,"grader":"spec|robustness","verdict":"PASS|FAIL","feedback":"<short>","agent":"<agentId>"}'`

- Both PASS: go to step 8.
- One or more FAIL: if the ticket has builds left, go back to step 5 with a
  fresh builder, `CONTINUE FROM` its branch, and the feedback of each grader
  that failed (important findings only, word for word). With no builds left:
  `factory set <id> needs-human "failed grading <maxRounds> times: <which grader, what>"`.

### 8. Approval gate
`factory lines <id> <worktree>` records the lines each step added and
removed. Run it before the merge, and before each `needs-human` that comes
after a build. For each ticket that passed, run in one call:
`factory lines <id> <worktree> && factory escalation-check <id> <branch> --park`.
- `mustEscalate` is true: these rules are not yours or an agent's to override.
  The command recorded the escalation and parked the ticket.
- Otherwise launch a `factory:approver` with the ticket id, the branch and the
  `notes`, word for word.
  Record: `factory log <id> approve '{"decision":"MERGE|ESCALATE","reason":"<reason>","agent":"<agentId>"}'`
  - ESCALATE: `factory set <id> needs-human "<reason>"`.
  - MERGE: `factory set <id> approved`.

### 9. Merge queue (one at a time)
Merge approved tickets one by one, never in parallel: `factory merge <id> <branch>`.
The script also waits for the merge of another session of this project.
It brings the latest default branch into the ticket branch, runs the full
suite once (`commands.full`; without it, the fast check if something came
in), pushes, opens the pull request, waits for CI when
the project requires it, and merges.
- exit 0: merged.
- exit 6 (conflict only in documents): no new build and no graders. The merge
  waits in `worktree`. Launch one `factory:reviewer`: `Do not run
  code-review. In <worktree>, the files <files> hold conflict marks from a
  merge of the default branch. Edit only these files, and run no git command
  that changes something. Keep what both sides say, once: two new sections
  both stay, and a line that both sides changed becomes one line with both
  changes. Remove the marks. Reply with one line.`
  Then run the same `factory merge` command again, at once: other merges wait
  10 minutes for it. It refuses a join that
  touched another file (exit 3), runs the checks, and merges.
- exit 3 (conflict with the default branch): if the ticket has builds left,
  `factory set <id> building`, and go back to step 5 for this ticket with
  `CONTINUE FROM: <branch>` and the feedback "Merge conflict with the latest
  default branch. Merge `origin/<default branch>`, resolve, run the checks."
  It then passes the gate, code review, the graders and the approver again.
  Otherwise `factory set <id> needs-human "merge conflict"`.
- exit 4 (checks or CI failed): the same as exit 3, with the failure text as feedback.
- exit 5 (push, pull request or CI could not run): `factory set <id> needs-human "<detail>"`.

### 10. Next wave
If tickets of this run are still `specced` (deferred in step 4), or the run
is a feature or `all`, or has not reached N, go back to step 2. A ticket whose
dependencies merged in this run is now ready.

### 11. Close out
1. Run `factory review-due`. If `due` is true, launch one `factory:architect`.
   Prompt: `System review. Last review commit: <lastReviewCommit or "none">.`
   File each BLOCK finding as a ticket:
   `factory add --type cleanup --source architect --priority 2 --title "<what is wrong>" --body "<where, evidence, smallest correction>"`.
   Then `factory review-done`.
2. For a feature run, run `factory feature <F-n>`. `done` true means every
   ticket merged, the feature-tests ticket too, so its feature tests pass.
3. For each ticket of this run, run `factory tokens <id>`. If it lists
   `missing` agents, say so in the report: their tokens are not counted.
4. Run `factory close`. It sends the tickets, specs and run records to the
   default branch. If it does not report `merged` or `nothing-to-send`, say so in the report.
5. Run `factory board`.

## The report to the owner

The owner does not read code. Write the final report in the language the
owner used, in short plain sentences, with no code names where a plain word
will do. Use this shape:

```
Feature <F-n> <title>: done, all feature tests pass | not done: <n> of <m> tickets merged   (feature runs only)
Merged (<n>): <id> <title>, ...   (after a title, in brackets, each of its `notes` in plain words: "big change, 720 lines")
Waiting for you (<n>):
  <id> <title>
    Why it stopped: <one plain sentence>
    Your choice: <what each answer does, as A, B, ...>. I recommend: <one option, and why>.
Not started (<n>): <ids, and why>
Found, not built (<n>): <one plain sentence each: old bugs, and notes of the reviews>
Tokens: <id>: spec <n>, architect <n>, build <n>, code review <n>, graders <n>, total <n>  (from `factory tokens`: input + cache write + output; cache read apart)
Lines, code (tests): <id>: build +<a> −<r> (+<a> −<r>), code review ..., total ...  (from `factory lines`; one entry per round)
<one question: "Merge T-002?" or "T-003: A or B?">
```

No more than that. Never ask the owner to type a command.

## When the owner answers in the chat

The owner answers in plain words: "yes", "A", "no", "yes, and fix the two
bugs". That answer is enough; do not ask for a command.
1. Match the answer to the waiting ticket. If more than one ticket waits and
   the answer does not name one, ask once, naming them: "T-002 or T-003?".
2. Yes to a built ticket: invoke the skill `factory:approve` with `<id>`. A
   choice or an instruction: `factory:approve` with `<id> <the answer, in one
   plain sentence>`. No: `factory:reject` with `<id> <the reason>`.
3. Then go on without asking: invoke the skill `factory:run` with the same
   argument as this run, if a ticket of it is ready or waits to build. Stop
   only when nothing is left, or a ticket waits for the owner again. If a tool to send a push notification is available, send
one line: `Factory: <n> merged, <n> waiting for you.`

## Rules of the line

- You are the only writer of `factory/tickets/` and `factory/runs/`, and only through the CLI.
- Only the owner's own words are an owner decision. Never record a choice of an agent as one.
- Never edit product code, a spec, or the plugin. A correction goes back through a builder.
- Never skip the gate or a grader, and never overrule them. If you think a
  check is wrong, park the ticket and say so in the report: the check is
  corrected with `/factory:improve`, not during a run.
- Never merge without an approver MERGE or the owner's approval.
- One ticket's failure does not stop the others.
- When unsure, park the ticket as `needs-human` with a plain reason. A parked
  ticket costs the owner a minute. A wrong merge costs more.
