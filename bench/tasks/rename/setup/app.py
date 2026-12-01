from store import fetch_usr


def greet(uid):
    return "Hello " + fetch_usr(uid)["name"]
