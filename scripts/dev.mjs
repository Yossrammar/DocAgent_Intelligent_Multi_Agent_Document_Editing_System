import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
const root = fileURLToPath(new URL("../", import.meta.url));
const children = [
  spawn(
    process.execPath,
    [resolve(root, "node_modules/tsx/dist/cli.mjs"), "watch", "src/server.ts"],
    { cwd: resolve(root, "backend"), stdio: "inherit", windowsHide: true },
  ),
  spawn(
    process.execPath,
    [
      resolve(root, "node_modules/@angular/cli/bin/ng.js"),
      "serve",
      "--host",
      "127.0.0.1",
      "--port",
      "4200",
    ],
    { cwd: resolve(root, "frontend"), stdio: "inherit", windowsHide: true },
  ),
];
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  process.exitCode = code;
}
for (const child of children) {
  child.on("error", () => {
    console.error(
      "Unable to launch a development server. Check Node and installed dependencies.",
    );
    stop(1);
  });
  child.on("exit", (code) => stop(code ?? 0));
}
process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());
