import unittest

from shop.cart import Cart


class CartTest(unittest.TestCase):
    def test_total_of_single_items(self):
        cart = Cart()
        cart.add("pen", 500)
        cart.add("book", 4000)
        self.assertEqual(cart.total(), 4500)

    def test_total_multiplies_by_quantity(self):
        cart = Cart()
        cart.add("pen", 500, 3)
        self.assertEqual(cart.total(), 1500)

    def test_summary_total_uses_quantity(self):
        cart = Cart()
        cart.add("pen", 500, 3)
        self.assertEqual(cart.summary().splitlines()[-1], "Total: 15.00")


if __name__ == "__main__":
    unittest.main()
