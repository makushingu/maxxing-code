from app import greet
from store import fetch_usr

assert greet(1) == "Hello Ada"
assert fetch_usr(1)["name"] == "Ada"
print("ok")
