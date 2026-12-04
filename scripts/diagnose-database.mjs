import mongoose from "mongoose";
import { env } from "../backend/dist/config/env.js";
import { redact } from "../backend/dist/utils/logger.js";
import {readFileSync} from 'node:fs';
import {parse} from 'dotenv';
const file=readFileSync('backend/.env','utf8');
const latest=parse(file).MONGODB_URI;
console.log(JSON.stringify({uriEntries:file.split(/\r?\n/).filter(line=>/^MONGODB_URI\s*=/.test(line)).length,loadedUriMatchesFile:env.MONGODB_URI===latest,hasPlaceholderBrackets:/[<>]/.test(latest??'')}));
if(latest)env.MONGODB_URI=latest;
try {
  await mongoose.connect(env.MONGODB_URI, {
    serverSelectionTimeoutMS: 8000,
    connectTimeoutMS: 8000,
  });
  await mongoose.connection.db.admin().ping();
  console.log(
    JSON.stringify({ state: "online", database: mongoose.connection.name }),
  );
} catch (e) {
  console.log(
    redact(
      JSON.stringify({
        name: e.name,
        code: e.code,
        message: e.message,
        cause: e.cause?.message,
        servers: e.reason?.servers
          ? [...e.reason.servers.values()].map((s) => ({
              state: s.type,
              error: s.error?.name,
              code: s.error?.code,
              message: s.error?.message,
            }))
          : undefined,
      }),
    ),
  );
} finally {
  await mongoose.disconnect();
}
