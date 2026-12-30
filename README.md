# dev-factory

A Claude Code plugin that builds software from tickets with agents. You file
tickets. The line writes a spec for each, builds them in parallel, checks
each build with a script, fixes it with Anthropic's `/code-review`, checks
it with two independent graders, and merges what passes through pull
requests. You get a short report, and only the tickets
that need a decision wait for you.

It works the same on a computer and in a Claude Code cloud session.

It started as a fork of
[patchy631/ai-software-factory](https://github.com/patchy631/ai-software-factory)
(MIT). The section "What changed from the original" lists the differences.

## The line

```
ticket -> spec -> architect -> build -> gate -> /code-review --fix -> gate -> 2 graders -> approve -> merge queue -> merged
                               ^        |                                     |            |
                               +--------+--------------- FAIL ----------------+------------+   at most 2 builds, then it waits for you
```

| Station | Who | What it does |
|---|---|---|
| Spec | `spec-writer` agent | A short spec: files to change, existing code to use, code to delete, a line budget, acceptance criteria with a check for each |
| Architect | `architect` agent, read-only | Is this the right design for the whole system? PASS or BLOCK. Also reviews the whole system every few merges |
| Build | `builder` agent, in its own git worktree | Builds one ticket. Many builders run at the same time |
| Gate | the `factory` script | Scope (only the files in the spec), protected files, line budget (5% over is allowed), tests added, checks pass, no skipped tests |
| Code review | `reviewer` agent runs Anthropic's `/code-review --fix`, in the ticket's worktree | Finds bugs in the change and code that repeats an existing helper, and fixes them, inside the spec's file list. If the checks then fail, it undoes its fixes and the ticket goes back to a builder. Then the gate runs again |
| Review | two graders in parallel, read-only | `evaluator`: does it meet the spec? `robustness`: how does it fail in real use? They also check the code-review fixes |
| Approve | `approver` agent + rules in the script | Merge alone, or send to the owner |
| Merge queue | the `factory` script | One at a time: bring in the default branch, run checks again, push, pull request, CI, merge |

What decides is a script wherever a script can decide. Agents judge only what
needs judgment.

## What waits for you

A ticket stops and waits (`needs-human`) when:

- its request is unclear, or needs a product decision;
- two written rules conflict and no later decision settles it, or the change could do damage and nothing written says what to do;
- the architect blocks its spec twice;
- it fails the gate or the reviewers twice;
- it changes a protected (shared) file or a path in `alwaysEscalate` that you did not approve with the feature's plan (`sensitive_files`);
- it changes the factory's own settings (`.claude/`, `.github/`, `factory/config.json`), when they are in `alwaysEscalate`: a plan cannot approve these;
- it deletes a file its spec does not list, or has a destructive database migration;
- it changes a line of the system specification (`systemSpec`) that has no source in the ticket, the plan or your decisions;
- the approver sees a change to stored data, permissions, dependencies, or
  something the ticket did not ask for;
- `merge.auto` is `false` (then each ticket waits for you).

All other tickets merge without you.

## Install

**On a computer** (needs git and Node 18 or newer. The GitHub tool `gh` is not needed: without it the line uses a token in `GH_TOKEN`, or the login that git already uses. `/factory:init` checks this and says what is missing):

```
claude plugin marketplace add dannyzach/dev-factory
claude plugin install factory@dev-factory
```

**In Claude Code cloud sessions:** add the plugin at
<https://claude.ai/customize/plugins>. Cloud sessions do not install plugins
that are only named in a repository's settings.

**Then, once in each project:** open the project and run `/factory:init`. It
finds the project's commands, asks what must always go to you, and writes
`factory/config.json`.

## Use

| Command | What it does |
|---|---|
| `/factory:design [change]` | Write the system specification (what the system does, with ids FR-n, NFR-n, UC-n) and its list of features (F-n) in build order, or change it. The architect reviews it, you approve it, and the session merges it itself (`factory merge-docs`: documents only, no tests, no wait for CI). No tickets yet |
| `/factory:design <your spec files or links>` | Use your own specification as it is: copy it word for word into `docs/spec/` and only split it into features (F-n). Contradictions become questions to you, never decisions. The architect checks the copies and the split, you approve it |
| `/factory:design F-n` | Plan one feature when it is next: its design, the feature tests that say when it is done, and two to four tickets. The architect reviews the plan, you approve it, then it files the tickets. The last ticket writes the feature tests |
| `/factory:add <title> [details]` | File a ticket. An agent can file one too, with steps, actual and expected; if it is not a defect, it waits for the owner's yes |
| `/factory:bugfix <what goes wrong, or id>` | Analyse one bug and file a ticket: five whys, the root cause, a proposed solution, a check of it on a sample of live data. It builds nothing: `/factory:run <id>` does |
| `/factory:later <problem>` | Record a problem that you may or may not fix one day. It gets a number of its own (`L-1`), nobody looks into it, and no run takes it. To act on it: `/factory:add L-1`, `/factory:bugfix L-1` (each opens a ticket with a T number) or `/factory:reject L-1` |
| `/factory:run [F-n \| N \| id \| all]` | Run the line. `F-1` builds that feature's tickets and says when the feature is done. It does not ask questions during the run |
| `/factory:board` | All tickets by status, all records of `/factory:later`, and the numbers |
| `/factory:approve <id>` | Accept a built ticket that waits for you. It merges. After a run you can also just answer its question in the chat ("yes", "A"): the run approves and goes on by itself |
| `/factory:approve <id> <answer>` | Answer a ticket's question. It goes back to the queue, and the answer becomes a numbered decision. When the session worked out the ticket's design with you, it also writes the spec and has the architect review it, so the run starts with the build |
| `/factory:reject <id> <reason>` | Reject a ticket and record what the line should do differently |
| `/factory:improve` | The process engineer: reads the run records, proposes changes to the line, makes those you approve |

## What a project holds

```
factory/config.json     the commands and the rules (table below)
factory/tickets/        one file per ticket
factory/later/          one file per record of /factory:later
factory/specs/          one spec per ticket
factory/runs/           one record per ticket: each station's result and time
factory/decisions.md    numbered decisions (D-001...)
factory/kaizen.md       the improvement backlog
```

| Key in `config.json` | Meaning |
|---|---|
| `defaultBranch` | The branch that receives the merges |
| `maxParallel`, `maxRounds` | Builders at the same time (3). Builds per ticket before it waits for you (2) |
| `commands.setup/check/e2e/screenshot/preflight` | The project's own commands. `preflight` proves that outside services are up |
| `commands.check` with `{tests}`, `commands.full` | For a slow suite: `check` runs only the test files the change touches (`{tests}` is filled by the script) when the builder finishes, at the gate and after code review; `full` runs the whole suite once, right before each merge. A `check` that passed is not run again on the same code |
| `testQueue` | The commands that wait for each other on one computer, over all projects and sessions (`["check", "full"]`): one test run at a time, with all processors. `[]` turns the queue off |
| `editChecks` | A fast check after each file edit, by file type |
| `testPaths` | Where tests are. Test files are always in scope |
| `protected` | Shared files. A ticket changes one only if its spec says so, and two such tickets do not build together |
| `escalateProtected` | `true`: a change to a protected file goes to you, unless you approved the file with the feature's plan |
| `alwaysEscalate` | Paths that go to you, unless you approved the file with the feature's plan. `.claude/`, `.github/`, `factory/config.json`, `CLAUDE.md` and `AGENTS.md` cannot be approved in a plan |
| `flowDocs` | Documents a builder may update outside its spec's file list. These, and `.md` files at the top level, in `docs/` or among the tests, can be shared by tickets that build at the same time. A merge conflict only in such documents is joined and checked, with no new build. Not for `CLAUDE.md`, `AGENTS.md`, the system specification, or a file in `protected` or `alwaysEscalate` |
| `systemSpec` | Path of the system specification that `/factory:design` writes. Each requirement id in a ticket spec must be in it. With your own specification, it lists the copies in `docs/spec/` and the features. The approver checks that each changed line has a source. To see each change yourself, add the file to `alwaysEscalate` |
| `maxDiffLines` | A change with more code lines is marked as big in the report; test files do not count (400) |
| `maxSkippedTests`, `skippedPattern` | Skipped tests fail the check (0) |
| `merge.auto` | `false`: nothing merges without you |
| `merge.ci` | `required`: wait for GitHub CI on the pull request. `none`: the line's own checks decide |
| `architect.specReview`, `architect.systemReviewEvery` | `features` / `always` / `never`. Each spec is checked for work that nobody asked for. With `features`, only a feature ticket without an approved plan also gets the full design review; with `always`, each spec does. System review every N merges (3) |

## What changed from the original

| Area | Original | Here |
|---|---|---|
| Where it runs | A computer that stays on | A computer or a cloud session |
| Merge | Local merge into `main`; `git push` is denied | Push, pull request, CI when required, merge. One route in both places |
| Scripts | TypeScript + bash hooks + `jq` | One plain JavaScript file, Node 18+, no other tools |
| Spec | Goal and 3 to 6 criteria | The same, plus the file list, existing code to use, code to delete, line budget |
| Gate | Checks pass, work committed | Also scope, protected files, line budget, tests added, no skipped tests |
| Grading | One evaluator, against the spec | `/code-review --fix`, then two graders: spec, robustness |
| Design | None | `/factory:design` writes the system specification, then a plan with feature tests for each feature. An architect reviews both, each ticket spec, and the whole system every few merges |
| Parallel safety | Conflicts found at merge | Tickets that share a file do not build together |
| Improvement | A text file | Run records with each station's result, and `/factory:improve` |
| Demo application | Included | Removed. This repository is only the plugin |

## Develop the plugin

```
node --no-warnings --test plugins/factory/test/cli.test.mjs    # the tests, no network
claude --plugin-dir plugins/factory                           # try the working copy
```

## Licence

MIT. Original work © patchy631; see `LICENSE`.
