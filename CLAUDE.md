# dev-factory

A Claude Code plugin, `factory`, that builds software from tickets with
agents. This repository holds only the plugin. Each project that uses it
keeps its own tickets, specs and run records in its own `factory/` folder.

It started as a fork of `patchy631/ai-software-factory` (MIT). See `README.md`
for what was changed.

## Layout

```
.claude-plugin/marketplace.json     the marketplace entry, name `dev-factory`
plugins/factory/
  .claude-plugin/plugin.json        the plugin manifest. No `version` field: each commit on main is a new version
  agents/                           the stations: spec-writer, architect, builder,
                                    evaluator, robustness, simplicity, approver
  skills/                           init, add, board, run, approve, reject, improve
  hooks/hooks.json                  edit check and the builder's stop cord
  scripts/cli.ts                    the deterministic half: ledger, gate, merge queue
  templates/                        files that /factory:init copies into a project
  test/                             tests of the CLI (no network)
```

## Commands

- `node --no-warnings --test plugins/factory/test/cli.test.ts` runs the tests. They must pass before a commit.
- `claude --plugin-dir plugins/factory` loads the working copy of the plugin in a session.

## Rules

- No top-level `bin/` folder in the plugin: claude.ai rejects it. Skills call the CLI by its full path.
- One runtime: Node 22.18+ with TypeScript type stripping. No dependencies, no build step, no bash scripts, no `jq`. The same code must run on Linux (cloud sessions), macOS and Windows (Git Bash).
- What can be decided by a script is decided in `cli.ts`, not by an agent. Agents judge; the script records, checks and merges.
- Each change to `cli.ts` comes with a test in `test/cli.test.ts`. For a defect, the failing test comes first.
- GitHub is reached only with `gh api` (REST). `gh pr` and other GraphQL commands do not work in cloud sessions.
- Agent and skill texts are short and in plain English. A rule that did not prevent a real failure is removed.
- The plugin is shared by more than one project. Nothing project-specific goes in it: project rules belong in that project's `factory/config.json` and `CLAUDE.md`.
