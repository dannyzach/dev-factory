import unittest

from shop.cart import Cart


class CartTest(unittest.TestCase):
    def test_total_of_single_items(self):
        cart = Cart()
        cart.add("pen", 500)
        cart.add("book", 4000)
        self.assertEqual(cart.total(), 4500)


if __name__ == "__main__":
    unittest.main()
