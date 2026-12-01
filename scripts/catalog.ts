// Rebuilds the embedded catalog from models.dev. Run: bun scripts/catalog.ts [local-api.json]
import { buildCatalog } from "../src/catalog/build.ts";
const source = process.argv[2] ? await Bun.file(process.argv[2]).json() : await (await fetch("https://models.dev/api.json")).json();
const catalog = buildCatalog(source);
const out = new URL("../src/catalog/catalog.json", import.meta.url).pathname;
await Bun.write(out, JSON.stringify(catalog));
console.log(`${Object.keys(catalog.providers).length} providers, ${(Bun.file(out).size / 1024).toFixed(0)} KB`);
