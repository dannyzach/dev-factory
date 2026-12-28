---
description: Files a new factory ticket. The owner types it, or an agent files a real problem it found, with evidence.
argument-hint: "<title> [details] | L-n"
allowed-tools: Bash(node *)
---

# Add a ticket: $ARGUMENTS

## The `factory` command

In this text, `factory <command>` means: run
`node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" <command>`
from the repository root. Type the full line each time.

Run `factory add --title "<title>" --body "<the details given>"` from the
repository root. Useful options: `--type feature|defect|cleanup`,
`--priority 1..5` (1 is first), `--depends T-001,T-002` (builds only after
those merged), `--feature F-1` (the ticket belongs to that feature's plan in
`factory/features/`). Then run `factory commit-ledger "factory: add <id>"` and
`factory close`, and print the new id.

With a record of `/factory:later` (`L-1`): read it with `factory show <L-n>`,
then run the same command with `--from <L-n>`. The ticket gets its own number
and keeps the owner's words, and the record closes. Print both numbers. The
rules below hold for it too: give it a sharper `--title` and a `--body` that
says what done looks like. If the cause of a problem is not known, propose
`/factory:bugfix <L-n>` first.

A ticket the line can finish is small, describes behaviour that a person can
see, and says what done looks like. If the request is vague ("improve
search") or holds more than one change, say so and propose a sharper title or
a split before you file it. A large feature is planned with
`/factory:design F-n`, which files its tickets and its feature tests.

## When an agent files the ticket

If the owner asked in the chat, in their own words, for this ticket, it is
the owner's ticket: use `--source owner`, and the rules below do not apply.
Otherwise the ticket must carry its own proof.

- File only a problem that you saw happen, or that a test or a command shows:
  a wrong result, a crash, a broken link, data that is lost or shown twice.
  Not style, not "could be cleaner", not a guess about what might fail.
- One problem per ticket. Use `--source agent`, and `--type defect` for a bug.
- The body has these three lines, with real values from what you saw:
  `Steps: <what was done>`, `Actual: <what happened>`,
  `Expected: <what should happen>`. Add the file and line, or the command
  and its output, when you have them. The script refuses a ticket without
  the three lines, or with the title of an open ticket.
- A defect goes to the queue. Any other ticket from an agent (a change, a
  feature, a cleanup) waits as `needs-human`: only the owner says whether
  it is wanted. The owner builds it with `/factory:approve <id> yes`.
- Tell the owner in one line which ticket you filed, why, and whether it waits.
