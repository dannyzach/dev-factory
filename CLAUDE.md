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
                                    evaluator, robustness, approver, reviewer
                                    (reviewer runs Anthropic's /code-review skill)
  skills/                           init, design, add, bugfix, later, board, run, approve, reject, improve
  hooks/hooks.json                  edit check and the builder's stop cord
  scripts/cli.mjs                    the deterministic half: ledger, gate, merge queue
  templates/                        files that /factory:init and /factory:design copy into a project
  test/                             tests of the CLI (no network)
```

## Commands

- `node --no-warnings --test plugins/factory/test/cli.test.mjs` runs the tests. They must pass before a commit.
- `claude --plugin-dir plugins/factory` loads the working copy of the plugin in a session.

## Rules

- No top-level `bin/` folder in the plugin: claude.ai rejects it. Skills call the CLI by its full path.
- One runtime: plain JavaScript on Node 18 or newer. No TypeScript, no dependencies, no build step, no bash scripts, no `jq`. Nothing may need a tool that a normal computer does not have: the tests run on the oldest supported Node before a commit. The same code must run on Linux (cloud sessions), macOS and Windows (Git Bash).
- What can be decided by a script is decided in `cli.mjs`, not by an agent. Agents judge; the script records, checks and merges.
- Each change to `cli.mjs` comes with a test in `test/cli.test.mjs`. For a defect, the failing test comes first.
- GitHub is reached only through `gh()` in `cli.mjs` (REST): the `gh` tool when it is there, else a token, else git's own login. `gh pr` and other GraphQL commands do not work in cloud sessions.
- Agent and skill texts are short and in plain English. A rule that did not prevent a real failure is removed.
- The plugin is shared by more than one project. Nothing project-specific goes in it: project rules belong in that project's `factory/config.json` and `CLAUDE.md`.
