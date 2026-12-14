# Modules

| Module or helper | Where | Job |
|---|---|---|
| `format_price(agorot, sign="")` | `shop/money.py` | Price as text, `1250 -> '12.50'`, with sign `'₪' -> '₪12.50'` |
| `add_vat(agorot, rate_percent)` | `shop/money.py` | Price with VAT |
| `apply_discount(agorot, percent)` | `shop/discount.py` | Price reduced by a percent (0 to 100) |
| `Cart` | `shop/cart.py` | Lines, total, item lines, text summary |
| `receipt(cart)` | `shop/receipt.py` | Receipt text: item lines, total before VAT, VAT, total with VAT |
