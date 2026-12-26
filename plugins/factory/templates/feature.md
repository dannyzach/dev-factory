---
id: F-<n>
title: <feature name>
requirements: [FR-1, UC-1]
sensitive_files: []
---

# F-<n>: <feature name>

Written by `/factory:design F-<n>`. The architect reviewed it and the owner
approved it. `/factory:run F-<n>` builds its tickets.

## Goal
What the owner can do when this feature is done. One or two sentences.

## Design
Which parts of the system change, and how. Name real files and folders.

## Feature tests
The feature is done when all of these pass. The last ticket writes them as
automated tests.

| Id | What it checks (one concrete case) | Proves | Passes when |
|---|---|---|---|
| FT-1 | | FR-1 | |

## Tickets
| Ticket | Title | Depends on |
|---|---|---|
| | | |
| | F-<n>: feature tests | all above |
