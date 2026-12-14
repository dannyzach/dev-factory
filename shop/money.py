"""Money helpers. All prices are integers in agorot (1 shekel = 100 agorot)."""


def format_price(agorot, sign=""):
    """Return a price as text, for example 1250 -> '12.50', with sign '₪' -> '₪12.50'."""
    return f"{sign}{agorot // 100}.{agorot % 100:02d}"


def add_vat(agorot, rate_percent=18):
    """Return the price with VAT added, rounded to the nearest agora."""
    return round(agorot * (100 + rate_percent) / 100)
