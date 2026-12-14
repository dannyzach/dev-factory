---
description: Creates or changes the system specification - what the system does and how it is built - before any ticket. Interviews the owner, reads the code, writes the document, has the architect review it, gets the owner's approval, then breaks the approved part into tickets.
argument-hint: "[the change or feature, or nothing for a first system spec]"
allowed-tools: Bash(node *), Bash(git *)
disable-model-invocation: true
---

# Design: $ARGUMENTS

## The `factory` command

In this text, `factory <command>` means: run
`node --no-warnings "${CLAUDE_PLUGIN_ROOT}/scripts/cli.mjs" <command>`
from the repository root. Type the full line each time.

The architect agent reviews each ticket spec and the whole system. This skill
is the step before that: it writes the system specification that the
architect and the spec writer check against. Talk to the owner in the
owner's language, in plain words. Each question names a concrete example.

## 1. Find the system spec
Read `systemSpec` in `factory/config.json`. It is the path of the system
specification. If the key is missing, propose `docs/system-spec.md` and ask
the owner. Write the key into `factory/config.json` only after a yes.

- **The file does not exist:** this is a first system spec. Go to 2.
- **The file exists:** this is a change. Go to 3.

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

## 3. A change or a big feature
Update the system spec first, before any ticket. Add or change the
requirements, the use cases and the structure that the change needs. Keep
each existing id. A removed requirement keeps its id with status `removed`.
A new id takes the next free number of its kind. New and changed rows have
status `planned`.

## 4. Requirement ids
- `FR-n`: a function. What the system does. Example: `FR-4 The dashboard shows each project's open blockers.`
- `NFR-n`: a quality. A measurable limit. Example: `NFR-2 A daily run finishes in less than 30 minutes.`
- `UC-n`: a use case. Who does what, and what they get.
Each requirement is one line that a test or a person can check.

## 5. Architect review
Launch one `factory:architect`. Prompt: `Design review of <path>.` If you
changed an existing spec, add: `The change is the diff of <path> from git HEAD.`

- **PASS:** go to 6.
- **BLOCK:** correct the document one time and launch a new architect. If it
  still blocks, show the owner each finding in one plain sentence. Only the
  owner can overrule a BLOCK. Record the owner's overrule with
  `factory decide "Design: <finding> overruled by the owner, because <reason>"`.

## 6. Owner approval
Show the owner the requirements that are new or changed, and the architect's
notes. Ask: "May I record this design and file its tickets?" Nothing is
committed and no ticket is filed without a yes.

On yes:
1. Change `planned` to `approved` for the rows the owner approved.
2. Commit the system spec (and `factory/config.json` if it changed) on a
   branch `design/<short-name>`, push it, and give the owner the link to open
   a pull request. The owner merges it. A system spec change never merges
   without the owner: `factory escalation-check` sends each ticket that changes
   it to the owner.
3. Record the main choices with `factory decide "Design: <choice>"`.

## 7. Tickets
Break each approved step into small tickets, one change each. File each with
`factory add --type feature --title "<title>" --body "Implements FR-1, UC-2. <what done looks like>"`.
Use `--depends` when a ticket needs another one first. Then run
`factory commit-ledger "factory: tickets for <design>"` and `factory close`.
The spec writer copies the ids into each spec's `requirements:` list, and
`factory spec-check` refuses an id that is not in the system spec.

Report: the path of the system spec, the architect's verdict, the branch
link, and the ticket ids with the requirement ids each one implements.
