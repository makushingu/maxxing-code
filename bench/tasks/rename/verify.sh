! grep -rq fetch_usr --include=*.py . && grep -q "def get_user" store.py && python3 test_app.py | grep -q ok
