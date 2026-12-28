---
description: Records a problem that the owner may or may not want to fix one day. It gets a number L-n and is only a record - no analysis, no ticket, and no run takes it. Only when the owner asks for it.
argument-hint: "<the problem>"
allowed-tools: Bash(node *)
---

# Later: $ARGUMENTS

## The `factory` command

In this text, `factory <command>` means: run
`node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" <command>`
from the repository root. Type the full line each time.

This is a record, not work. Do not look into the problem, do not read code
and do not ask questions. With no argument, ask what to record.

1. Run `factory later --title "<the problem, short>" --body "<the owner's
   words, and an example from this chat if there is one>"`. Two problems are
   two records.
2. Run `factory commit-ledger "factory: record <id>"` and `factory close`.
3. Print one line: `<id> <title>: recorded, nobody works on it`. If
   `factory close` fails, add that the record is only on this computer.

The owner decides later, with the commands that exist: `/factory:add <id>`
when it is clear what to change, `/factory:bugfix <id>` when the cause is not
known, `/factory:reject <id>` to drop it.
