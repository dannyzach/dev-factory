---
description: Analyses one bug and files a ticket with the proven root cause and a tested solution. Asks why five times, finds the root cause, proposes a solution, checks it on a sample of live data, then files the ticket for /factory:run. Builds nothing. Only when the owner asks for it.
argument-hint: "<what goes wrong | ticket-id | L-n>"
allowed-tools: Bash(node *), Bash(git *)
---

# Analyse a bug: $ARGUMENTS

## The `factory` command

In this text, `factory <command>` means: run
`node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" <command>`
from the repository root. Type the full line each time.

The result is a ticket. Do not change the project's code, do not write a
spec and do not start a run. Try things out in a copy, in a temporary
folder. Talk to the owner in the owner's language, in plain words.

With a ticket id or a record of `/factory:later` (`L-1`), run `factory show
<id>` first: that is the bug. If a ticket has a build, or is merged or
rejected, or a record is closed, say so and stop.

## 1. Five whys
First see the bug happen, with real values: the command, the input, the
wrong result. If you cannot, tell the owner what you tried and the one thing
you need (a file, a screenshot, a time to look for in a log), and stop.

Then ask why, five times. Each answer is a fact that you saw in the code, in
the data, in `git log` or in a command's output, with where it is. Each next
why asks about the answer before it. If you reach the cause early, use the
whys that are left to ask why nothing caught it (a missing test, a missing
check). If the project cannot answer a why, write that. Go past five if the
cause is not reached.

## 2. Root cause
The root cause is the answer that, when corrected, makes the bug impossible,
and not only hidden here. Prove it: change only that, in the copy, and see
the bug go away. Search for the other places that the same cause breaks.
If `factory/decisions.md` or the system specification asks for this
behaviour, it is not a bug: tell the owner and stop.

## 3. Proposed solution
The smallest change that removes the root cause, and what it replaces. Not a
special case for this one example. If there are two real choices that the
owner would see differently, ask the owner once, with the example.

## 4. Validate on a sample of live data
Run the solution, in the copy, on real data of the project: the case that
failed, other cases of the same kind, and cases that are right today. Only
read the live data. Never send, write or delete anything in a live system.
Compare before and after:
- the failing cases are now right;
- the right cases did not change (if none is right today, say so). A change that you cannot explain means the
  solution or the cause is wrong: go back to step 1 or 3.

If there is no live data that you can read, say so in the ticket and to the
owner. Do not call made-up data live.

## 5. File the ticket
Write the body to a temporary file:

```
Steps: <what was done>
Actual: <what happened>
Expected: <what should happen>

## Five whys
1. Why <...>? <answer> (<file:line, or the command>)
...

## Root cause
<one or two sentences, how it was proved, and the other places it breaks>

## Solution
<what changes, in which files, what is removed, and which cases the tests must cover>

## Validated on
<which live data, how many cases, before and after; or "no live data: <why>">
```

One bug per ticket. Another problem that you found on the way is not in it:
tell the owner in one line. No secrets and no personal details that the fix does not need.

- **New bug:** `factory add --type defect --source owner --title "<what goes
  wrong>" --body-file <file>`.
- **A record `L-n` was given:** the same command with `--from <L-n>`. The
  ticket gets its own number, and the record closes.
- **A ticket id was given:** add the body to the end of
  `factory/tickets/<id>.md`, and leave the lines above it as they are. If
  its status is not `ready`, run `factory set <id> ready`.

Then `factory commit-ledger "factory: <id> analysed"` and `factory close`.
If `factory close` fails, say so to the owner: the ticket is only on this
computer. Tell the owner, in at most eight short lines: the ticket id, what went
wrong, the root cause, the solution, and what the check on live data showed.
Last line: `/factory:run <id>` builds it.
