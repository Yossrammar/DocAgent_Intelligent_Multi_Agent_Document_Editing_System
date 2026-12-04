import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { parse } from "dotenv";
import ignore from "ignore";
const values = Object.entries(parse(readFileSync("backend/.env")))
  .filter(([k, v]) => v && /API_KEY|MONGODB_URI/.test(k))
  .map(([, v]) => v);
const rules = ignore().add(readFileSync(".gitignore", "utf8"));
for (const path of [
  "backend/.env",
  "frontend/.env",
  "backend/.env.local",
  "backend/.data/usage.json",
])
  if (!rules.ignores(path))
    throw new Error("Sensitive path is not excluded from Git: " + path);
if (rules.ignores("backend/.env.example"))
  throw new Error("Safe example should remain trackable");
let scanned = 0;
function scan(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (!["node_modules", ".angular"].includes(name)) scan(path);
    } else if (/\.(js|mjs|ts|html|css|scss|json|md|map|svg)$/.test(path)) {
      const text = readFileSync(path, "utf8");
      if (values.some((secret) => text.includes(secret)))
        throw new Error("Secret detected in artifact: " + path);
      scanned++;
    }
  }
}
for (const directory of [
  "frontend/src",
  "frontend/public",
  "frontend/dist",
  "docs",
])
  scan(directory);
for (const path of ["README.md", "backend/.env.example"]) {
  const text = readFileSync(path, "utf8");
  if (values.some((secret) => text.includes(secret)))
    throw new Error("Secret detected in " + path);
}
console.log(
  JSON.stringify({
    secretScan: "passed",
    filesScanned: scanned,
    envIgnored: true,
    exampleTrackable: true,
  }),
);
