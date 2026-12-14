---
description: Files a new factory ticket.
argument-hint: "<title> [details]"
allowed-tools: Bash(factory *)
disable-model-invocation: true
---

# Add a ticket: $ARGUMENTS

Run `factory add --title "<title>" --body "<the details given>"` from the
repository root. Useful options: `--type feature|defect|cleanup`,
`--priority 1..5` (1 is first), `--depends T-001,T-002` (builds only after
those merged). Then run `factory commit-ledger "factory: add <id>"` and
`factory close`, and print the new id.

A ticket the line can finish is small, describes behaviour that a person can
see, and says what done looks like. If the request is vague ("improve
search") or holds more than one change, say so and propose a sharper title or
a split before you file it. A large feature becomes some tickets with
`--depends` between them.
