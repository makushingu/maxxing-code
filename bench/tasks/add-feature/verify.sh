cat > check.mjs <<'X'
import { slugify, truncate } from "./text.mjs";
import assert from "node:assert";
assert.equal(truncate("hello", 10), "hello");
assert.equal(truncate("hello", 5), "hello");
assert.equal(truncate("hello world", 6), "hello…");
assert.equal(slugify("  Hello, World!  "), "hello-world");
X
node check.mjs
