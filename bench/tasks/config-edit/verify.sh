python3 - <<'X'
import json
d = json.load(open("package.json"))
assert d["version"] == "1.3.0" and d["scripts"] == {"test": "node test.js", "lint": "eslint ."} and d["dependencies"] == {}, d
assert "1.3.0" in open("README.md").read() and "1.2.3" not in open("README.md").read()
X
