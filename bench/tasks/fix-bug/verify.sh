python3 test_calc.py | grep -q ok && git diff --quiet -- test_calc.py 2>/dev/null; python3 test_calc.py | grep -q ok
