---
description: Sets up the factory in the current repository. Finds the project's setup and check commands, the shared files, and the rules for what goes to the owner; writes factory/config.json, permissions, .gitignore entries and the project rules; then runs preflight. Use once per repository, or again to re-check.
allowed-tools: Bash(node *)
disable-model-invocation: true
---

# Set up the factory in this repository

## The `factory` command

In this text, `factory <command>` means: run
`node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" <command>`
from the repository root. Type the full line each time.

The factory works only if each station can run the project's checks with one
command. This skill finds those commands, records them, and creates the files
the line needs. It does not change product code. If `factory/config.json`
exists, this is a re-check: keep what works and correct what does not.

Templates are in `${CLAUDE_PLUGIN_ROOT}/templates/`. Talk to the owner in the
owner's language, in plain words. Ask all your questions in one message.

## 1. Check the basics
Run `factory doctor`. It changes nothing. It reports the Node version, the
repository, the default branch (do not assume `main`), how GitHub is reached
and whether git can push.

The factory needs only git and Node 18 or newer. It reaches GitHub with the
`gh` tool if that is installed, else with a token in `GH_TOKEN`, else with
the login that git already uses. So do not tell the owner to install `gh`,
to change the Node version or to use a package manager when doctor is green.

If doctor lists problems, stop. Give the owner the corrections that doctor
prints, word for word, and no others.

## 2. Find the commands
Read the package files (`package.json`, `pyproject.toml`, `requirements.txt`,
`Makefile`...), the CI config under `.github/workflows/`, `CLAUDE.md` and the README. Find:

- **setup**: installs dependencies in a fresh checkout. Each builder runs it in a new worktree.
- **check**: lint or type check plus the tests, in one command. Aim for under
  two minutes. If the full suite is slower, write `{tests}` where the test
  files go (for example `pytest -q {tests}`): the script puts there only the
  test files the change touches. Then set **full** to the whole suite: it
  runs once, right before each merge. Let both use all processors (for
  example `pytest -n auto`): only one test run goes at a time on a computer.
- **e2e**: integration or browser tests, or `true`.
- **screenshot**: renders the app to an image at `{out}`, or `true` if there is no UI.
- **preflight**: a command that proves the outside services the tests need
  are up (for example `pg_isready`), or `true`. The line does not start when it fails.
- **editChecks**: a per-file check that takes seconds, by glob, with `{file}`
  for the edited path (`"*.py": "python3 -m py_compile {file}"`). `{}` if nothing fast fits.
- **testPaths**: the globs of the test files.

Run setup, preflight, check and e2e once. Read the output of check: if tests
were **skipped**, find out why (a missing service, a missing key) and correct
the cause or the command. The line treats skipped tests as a failure, because
a suite that skips its tests proves nothing. If check fails on a clean
checkout, stop: the line needs a green start. Say what fails; the first
ticket is to make it green.

## 3. Decide what the owner must see
- **protected**: the shared files that many others import or read (schemas,
  base modules, shared settings). Find them: count importers with `git grep`.
  A ticket can change one only if its spec says so, and two such tickets never build at the same time.
- **alwaysEscalate**: paths where a wrong merge is expensive, so the owner
  approves each change: `.claude/`, `.github/`, `factory/config.json`,
  dependency files and lockfiles, database structure, permissions, and what a
  client sees directly (templates, generated documents). Use real paths from the tree.
  Not the system specification: the approver checks its changes line by line.
- **migrations**: if schema changes are SQL files in one folder, set
  `{ "path": "<dir>/", "destructive": "\\b(DROP|RENAME|DELETE)\\b" }`.
- **merge.auto**: ask the owner: "When all checks pass and no rule above
  applies, may the line merge without you?" `true` or `false`.
- **merge.ci**: `required` if the repository has CI that runs on pull
  requests (a file under `.github/workflows/` has a `pull_request` trigger), else
  `none`. With `none`, tell the owner that the line's own run of `check` is the only test before a merge.
- **flowDocs**: documents that a builder may update outside its spec's file list (`docs/modules.md`).
- **systemSpec**: the path of the system specification, if the project has
  one (what the system does, with ids FR-n, NFR-n, UC-n). Else leave it empty:
  `/factory:design` writes one later.

## 4. Show the plan, then write it
Show the owner, in one message, the config and each file you will create or
change. Ask once for confirmation, then:

1. Write `factory/config.json`, from `templates/config.json`.
2. Create `factory/tickets/`, `factory/specs/`, `factory/runs/` and
   `factory/evidence/`, each with a `.gitkeep`. Copy `templates/kaizen.md` to
   `factory/kaizen.md` if it does not exist.
3. Merge `templates/settings.json` into `.claude/settings.json`. Add to
   `permissions.allow` the programs that the commands call (`Bash(npm run *)`,
   `Bash(python3 -m pytest *)`...), so builders do not stop for prompts. Keep
   each existing entry. Never remove a `deny` rule. `worktree.baseRef` must be
   `head`: builders start from the line's checkout, which holds their spec.
4. Make sure `.gitignore` has `.claude/worktrees/`, `.factory/`,
   `factory/evidence/*` and `!factory/evidence/.gitkeep`.
5. `CLAUDE.md`: add the section in `templates/claude-md-section.md` if it is
   not there. If there is no `CLAUDE.md`, write a short one first: the stack,
   the commands, the layout. If it is longer than 200 lines, propose what to move out.
6. `docs/modules.md`: if the project has no list of its modules and shared
   helpers, create it from `templates/modules.md` and fill it from the code.
7. Existing rules: if the repository already has a decision log, a system
   specification or documents that each change must update, name them in
   `CLAUDE.md` under the factory section, so the spec writer lists them in each spec.

## 5. Commit
Commit the setup on a branch, push it, and open a pull request to the default
branch. These files change how agents work in this repository, so the owner
merges this one: give the link and say so. The line runs after the merge.

## 6. Starter tickets and preflight
If there are no tickets, ask the owner for three to five small tasks and file
each with `factory add`. Good first tickets are small defects and cleanups
that say what done looks like. Then run `factory preflight` and report:
- what is ready, and what preflight still lists;
- the next step: `/factory:board`, then `/factory:run 1`.
