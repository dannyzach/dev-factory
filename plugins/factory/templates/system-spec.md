# System specification: <system name>

Written by `/factory:design`. The owner approves each change. A ticket names
the ids below that it implements. Status: `planned`, `approved`, `built` or `removed`.

## 1. Purpose
What the system is for, and who uses it. Two or three sentences.

## 2. Out of scope
- <what the system does not do>

## 3. Use cases
| Id | Who | Does what | Gets what | Status |
|---|---|---|---|---|
| UC-1 | | | | |

## 4. Functional requirements
| Id | Requirement | Use case | Status |
|---|---|---|---|
| FR-1 | | UC-1 | |

## 5. Quality requirements
Each one is measurable: a number, a limit or a rule.
| Id | Requirement | How it is checked | Status |
|---|---|---|---|
| NFR-1 | | | |

## 6. How it is built
The parts of the system, what each one does, and how data moves between them.
Name real folders and files. The module list is in `docs/modules.md`.

| Part | Does | Where |
|---|---|---|

## 7. Features
Pieces the owner can see working, in the order they are built. Each one is
planned with `/factory:design F-n` when it is next. Status: `planned`,
`approved`, `built`.
| Id | Feature | Requirements | Status |
|---|---|---|---|
| F-1 | | FR-1, UC-1 | |

## 8. Decisions
The main design choices, with the reason. The full log is `factory/decisions.md`.
