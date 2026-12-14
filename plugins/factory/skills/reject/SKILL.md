---
description: The owner rejects a factory ticket with a reason. Records what the factory should do differently in the improvement backlog.
argument-hint: "<ticket-id> <reason>"
allowed-tools: Bash(node *)
disable-model-invocation: true
---

# Reject $ARGUMENTS

## The `factory` command

In this text, `factory <command>` means: run
`node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" <command>`
from the repository root. Type the full line each time.

The first word is the ticket id. The rest is the reason.

1. Run `factory set <id> rejected "<reason>"` from the repository root.
2. Append one line to `factory/kaizen.md` under "Open": `- <date> <id>: <what
   the factory should do differently next time>`. Write a rule for a station,
   for `CLAUDE.md` or for `factory/config.json`, not the reason again.
3. Run `factory commit-ledger "factory: reject <id>"`, then `factory close`.
