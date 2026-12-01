from shop import Cart

cart = Cart()
cart.add("pen", 2.5, 4)
cart.add("book", 10)
assert cart.total() == 20
assert cart.total(discount=10) == 18
print("ok")
