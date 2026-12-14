import unittest

from shop.discount import apply_discount


class DiscountTest(unittest.TestCase):
    def test_apply_discount(self):
        self.assertEqual(apply_discount(1000, 10), 900)
        self.assertEqual(apply_discount(1000, 0), 1000)
        self.assertEqual(apply_discount(1000, 100), 0)

    def test_rounds_to_nearest_agora_as_int(self):
        self.assertEqual(apply_discount(999, 33), 669)
        self.assertEqual(apply_discount(999, 50), 500)
        self.assertIsInstance(apply_discount(999, 33), int)

    def test_percent_out_of_range_raises(self):
        with self.assertRaises(ValueError):
            apply_discount(1000, -1)
        with self.assertRaises(ValueError):
            apply_discount(1000, 101)


if __name__ == "__main__":
    unittest.main()
