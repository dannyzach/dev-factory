---
description: Shows the factory board (each ticket by status) and the yield report.
allowed-tools: Bash(factory *)
disable-model-invocation: true
---

Run `factory board` and `factory report` from the repository root and show
both. For each ticket in NEEDS-HUMAN, add one plain line with the reason from
its run record (`factory show <id>`), and the three answers the owner can
give: `/factory:approve <id>`, `/factory:approve <id> <answer>`,
`/factory:reject <id> <reason>`.
