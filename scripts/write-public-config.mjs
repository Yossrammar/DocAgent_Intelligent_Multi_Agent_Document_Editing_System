import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const url = process.env.PUBLIC_API_URL;
if (!url || !/^https:\/\/[^/]+$/.test(url)) throw new Error("PUBLIC_API_URL must be an HTTPS origin.");
await writeFile(resolve("frontend/dist/docpulse/browser/config.js"), `window.DOCPULSE_API_URL = "";\nwindow.DOCPULSE_SOCKET_URL = ${JSON.stringify(url)};\n`);
