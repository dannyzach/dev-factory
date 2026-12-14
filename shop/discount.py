"""Discount helpers. Prices are integers in agorot."""


def apply_discount(agorot, percent):
    if percent < 0 or percent > 100:
        raise ValueError(f"percent must be 0 to 100, got {percent}")
    return round(agorot * (100 - percent) / 100)
