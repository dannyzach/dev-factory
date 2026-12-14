## How this project is built (the factory)

- Work enters as tickets in `factory/tickets/`. `/factory:add` files one, `/factory:run` builds them.
- Only the factory skills write to `factory/`, through the `factory` command.
- Use what exists. Search before you write a helper. The list is in `docs/modules.md`.
- To replace is to delete. New code that replaces old code removes the old code in the same change.
- For a defect, the failing test comes first, then the correction.
- A decision that is not in `factory/decisions.md` does not exist.
- Builders work in git worktrees under `.claude/worktrees/` and never touch the main checkout.
