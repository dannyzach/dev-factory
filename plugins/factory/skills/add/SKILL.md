---
description: Files a new factory ticket.
argument-hint: "<title> [details]"
allowed-tools: Bash(node *)
disable-model-invocation: true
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

A ticket the line can finish is small, describes behaviour that a person can
see, and says what done looks like. If the request is vague ("improve
search") or holds more than one change, say so and propose a sharper title or
a split before you file it. A large feature is planned with
`/factory:design F-n`, which files its tickets and its feature tests.
