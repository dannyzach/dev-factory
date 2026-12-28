---
description: Shows the factory board (each ticket by status) and the yield report.
allowed-tools: Bash(node *)
disable-model-invocation: true
---

## The `factory` command

In this text, `factory <command>` means: run
`node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" <command>`
from the repository root. Type the full line each time.

Run `factory board` and `factory report` from the repository root and show
both. For each ticket in NEEDS-HUMAN, add one plain line with the reason from
its run record (`factory show <id>`), and the three answers the owner can
give: `/factory:approve <id>`, `/factory:approve <id> <answer>`,
`/factory:reject <id> <reason>`. LATER holds the records of `/factory:later`,
and LATER, CLOSED what became of the closed ones. Show every one of them.
