"""Receipt text for a cart: item lines, total before VAT, VAT, total with VAT."""
from shop.money import add_vat, format_price


def receipt(cart):
    total, with_vat = cart.total(), add_vat(cart.total())
    return "\n".join(cart.item_lines() + [f"Total before VAT: {format_price(total)}", f"VAT: {format_price(with_vat - total)}", f"Total with VAT: {format_price(with_vat)}"])
