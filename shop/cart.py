"""A shopping cart: a list of (name, unit price in agorot, quantity)."""
from shop.money import format_price


class Cart:
    def __init__(self):
        self.lines = []

    def add(self, name, unit_price, quantity=1):
        self.lines.append((name, unit_price, quantity))

    def total(self):
        """Return the cart total in agorot."""
        return sum(price * quantity for _, price, quantity in self.lines)

    def item_lines(self):
        """Return one text line per item."""
        return [f"{name} x{quantity} {format_price(price * quantity)}" for name, price, quantity in self.lines]

    def summary(self):
        """Return one text line per item, then the total."""
        rows = self.item_lines()
        rows.append("Total: " + format_price(self.total()))
        return "\n".join(rows)
