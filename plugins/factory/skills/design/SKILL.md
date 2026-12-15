---
description: Designs before anything is built, at two levels. With no argument (or a change in words) it writes or changes the system specification and its list of features. With a feature id (F-1) it plans that one feature - its design, the feature tests that say when it is done, and its tickets. The architect reviews each level, and the owner approves it.
argument-hint: "[F-n | the change in words | nothing]"
allowed-tools: Bash(node *), Bash(git *)
disable-model-invocation: true
---

# Design: $ARGUMENTS

## The `factory` command

In this text, `factory <command>` means: run
`node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" <command>`
from the repository root. Type the full line each time.

The work goes down in three levels, one feature at a time:

```
/factory:design        the system: what it does, how it is built, the features in order
/factory:design F-1    one feature: its design, its feature tests, its tickets
/factory:run F-1       builds the feature's tickets; the last one adds the feature tests
```

Plan a feature only when it is next. A plan written early reads code that
will change before it is built.

Talk to the owner in the owner's language, in plain words. Each question
names a concrete example.

## 1. Which level
Read `systemSpec` in `factory/config.json`. It is the path of the system
specification. If the key is missing, propose `docs/system-spec.md` and ask
the owner. Write the key into `factory/config.json` only after a yes.

- **The argument is a feature id (`F-1`):** go to the feature level, step 7.
  The system spec must exist and list that feature; if not, say so and stop.
- **No argument, and the file does not exist:** a first system spec. Go to 2.
- **Otherwise:** a change to the system spec (the argument says what). Go to 3.

## System level

## 2. A first system spec
1. Read `README.md`, `CLAUDE.md`, `docs/modules.md`, `factory/decisions.md`
   and the code structure (`git ls-files`). Write down what the system does
   today, with the file that shows it.
2. Interview the owner, all questions in one message: who uses the system,
   what they do with it (use cases), what must never fail, limits of speed,
   size, cost and security, and what is out of scope. Give your draft answer
   from the code for each question, so the owner corrects it instead of
   writing it.
3. Write the file from `${CLAUDE_PLUGIN_ROOT}/templates/system-spec.md`.
   What the code does today and the owner confirmed has status `built`.

## 3. A change to the system spec
Update the system spec. Add or change the requirements, the use cases, the
structure and the features that the change needs. Keep each existing id. A
removed requirement keeps its id with status `removed`. A new id takes the
next free number of its kind. New and changed rows have status `planned`.

## 4. Ids
- `FR-n`: a function. What the system does. Example: `FR-4 The dashboard shows each project's open blockers.`
- `NFR-n`: a quality. A measurable limit. Example: `NFR-2 A daily run finishes in less than 30 minutes.`
- `UC-n`: a use case. Who does what, and what they get.
- `F-n`: a feature. A piece the owner can see working, made of requirements.
  Example: `F-1 Meeting invites: FR-1, FR-2, UC-1`. The features are in the
  order they are built.
Each requirement is one line that a test or a person can check.

## 5. Architect review of the system spec
Launch one `factory:architect`. Prompt: `Design review of <path>.` If you
changed an existing spec, add: `The change is the diff of <path> from git HEAD.`

- **PASS:** go to 6.
- **BLOCK:** correct the document one time and launch a new architect. If it
  still blocks, show the owner each finding in one plain sentence. Only the
  owner can overrule a BLOCK. Record the owner's overrule with
  `factory decide "Design: <finding> overruled by the owner, because <reason>"`.

## 6. Owner approval of the system spec
Show the owner the requirements and features that are new or changed, and
the architect's notes. Ask: "May I record this design?" Nothing is committed
without a yes. On yes:
1. Change `planned` to `approved` for the rows the owner approved.
2. Commit the system spec (and `factory/config.json` if it changed) on a
   branch `design/<short-name>`, push it, and give the owner the link to open
   a pull request. The owner merges it. A system spec change never merges
   without the owner: `factory escalation-check` sends each ticket that changes
   it to the owner.
3. Record the main choices with `factory decide "Design: <choice>"`.

No ticket is filed at this level. Report: the path, the architect's verdict,
the branch link, and the next step: `/factory:design <first feature id>`.

## Feature level

## 7. The feature plan
The feature's row in the system spec must be `approved`, and the system spec
with it must be on the default branch. If not, say so and stop.

Read the feature's requirements in the system spec, the code they touch, the
open tickets, and `factory/features/` (the features before it). Write
`factory/features/<F-n>.md` from `${CLAUDE_PLUGIN_ROOT}/templates/feature.md`:
- **Design:** which parts of the system change, and how. Name real files.
- **Feature tests:** the tests that must pass for the feature to be done.
  Each one: an id (`FT-1`), what it checks as one concrete case with real
  values, the requirement ids it proves, and what passing looks like. Every
  requirement of the feature has at least one. This is the plan of the
  tests, not their code.
- **Tickets:** the work, in order. Each ticket is a part of the feature that
  can be seen working, usually two to four per feature. Each ticket pays for
  every station of the line again, so do not split work that one builder can
  do. The last ticket is always `<F-n>: feature tests`: it writes each
  feature test as an automated test and makes it pass, and it depends on all
  the other tickets of the feature.

## 8. Architect review of the feature plan
Launch one `factory:architect`. Prompt: `Feature review of factory/features/<F-n>.md.`
PASS and BLOCK work as in step 5.

## 9. Owner approval of the feature plan
Show the owner, in plain words: what the feature does, each feature test as
one sentence, the tickets, and the architect's notes. Ask: "May I file these
tickets?" Nothing is filed without a yes. On yes:
1. File each ticket of the plan in order with
   `factory add --feature <F-n> --type feature --title "<title>" --body "Implements FR-1, UC-2. <what done looks like>"`,
   and `--depends <ids>` when it needs another ticket first. The body of the
   last ticket lists every feature test, word for word.
2. Write the ticket ids into the plan's ticket table.
3. Run `factory commit-ledger "factory: plan and tickets for <F-n>"` and `factory close`.
4. Record the main choices with `factory decide "<F-n>: <choice>"`.

The spec writer copies the requirement ids into each spec's `requirements:`
list, and `factory spec-check` refuses an id that is not in the system spec.

Report: the feature tests in one sentence each, the ticket ids, and the next
step: `/factory:run <F-n>`.
