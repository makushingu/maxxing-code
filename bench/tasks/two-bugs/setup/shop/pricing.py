def total_price(items, discount=0):
    """Sum of price * quantity, minus a discount given in percent."""
    subtotal = sum(item["price"] * item["quantity"] for item in items)
    return round(subtotal * (1 - discount), 2)
