import unittest

from shop.cart import Cart
from shop.receipt import receipt


class ReceiptTest(unittest.TestCase):
    def test_items_and_totals(self):
        cart = Cart()
        cart.add("pen", 500, 3)
        cart.add("book", 4000)
        self.assertEqual(
            receipt(cart),
            "pen x3 15.00\nbook x1 40.00\nTotal before VAT: 55.00\nVAT: 9.90\nTotal with VAT: 64.90",
        )

    def test_vat_is_difference_of_totals(self):
        cart = Cart()
        cart.add("x", 333)
        self.assertEqual(receipt(cart), "x x1 3.33\nTotal before VAT: 3.33\nVAT: 0.60\nTotal with VAT: 3.93")

    def test_empty_cart(self):
        self.assertEqual(receipt(Cart()), "Total before VAT: 0.00\nVAT: 0.00\nTotal with VAT: 0.00")


if __name__ == "__main__":
    unittest.main()
