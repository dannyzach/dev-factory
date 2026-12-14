# Shop (factory sandbox)

A very small Python library used to test the factory plugin. No dependencies.

- `python3 -m unittest discover -s tests -q` runs the tests.
- All prices are integers in agorot. Text formatting of money is only in `shop/money.py`.
- `shop/money.py` is shared by all modules: it is a protected file.

## How this project is built (the factory)

- Work enters as tickets in `factory/tickets/`. `/factory:run` builds them.
- Only the factory skills write to `factory/`, through the `factory` command.
- Use what exists. Search before you write a helper. The list is in `docs/modules.md`.
- To replace is to delete. New code that replaces old code removes the old code in the same change.
- For a defect, the failing test comes first, then the correction.
