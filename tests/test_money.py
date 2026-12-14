import unittest

from shop.money import add_vat, format_price


class MoneyTest(unittest.TestCase):
    def test_format_price(self):
        self.assertEqual(format_price(1250), "12.50")
        self.assertEqual(format_price(5), "0.05")

    def test_format_price_with_sign(self):
        self.assertEqual(format_price(1250, "₪"), "₪12.50")
        self.assertEqual(format_price(5, "$"), "$0.05")

    def test_add_vat(self):
        self.assertEqual(add_vat(1000), 1180)


if __name__ == "__main__":
    unittest.main()
