import mongoose from "mongoose";
import { env } from "./env.js";
import { logger } from "../utils/logger.js";
mongoose.set("bufferCommands", false);
let lastError: string | undefined;
let lastFailureState = "service_unavailable";
export async function connectDatabase() {
  if (!env.MONGODB_URI) {
    lastError = "MONGODB_URI is not configured.";
    return;
  }
  if (!/^mongodb(?:\+srv)?:\/\//.test(env.MONGODB_URI)) {
    lastError =
      "MONGODB_URI must start with mongodb:// or mongodb+srv://. Correct it in backend/.env.";
    return;
  }
  // Atlas connection strings are copied as <db_username>:<db_password>; the
  // angle brackets must be removed, otherwise Atlas answers with code 8000.
  if (/^mongodb(?:\+srv)?:\/\/[^@/]*[<>][^@/]*@/.test(env.MONGODB_URI)) {
    lastFailureState = "authentication_failed";
    lastError =
      "MONGODB_URI still contains <placeholder> angle brackets around the username or password. Remove them in backend/.env.";
    logger.warn({ event: "database_uri_placeholder" });
    return;
  }
  try {
    const explicit = env.MONGODB_URI.match(
      /^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]*)/,
    )?.[1];
    await mongoose.connect(env.MONGODB_URI, {
      ...(explicit ? {} : { dbName: "docpulse" }),
      serverSelectionTimeoutMS: 8000,
      connectTimeoutMS: 8000,
      appName: "docpulse-ai",
      maxPoolSize: 10,
    });
    lastError = undefined;
    lastFailureState = "service_unavailable";
    logger.info({
      event: "database_connected",
      database: mongoose.connection.name,
    });
  } catch (e) {
    const name = (e as Error).name;
    const error = e as { code?: number; message?: string };
    const authentication =
      error.code === 18 ||
      (error.code === 8000 && /auth/i.test(error.message ?? ""));
    const detail = `${error.message ?? ""} ${String((e as { cause?: unknown }).cause ?? "")}`;
    const tls = /tls|ssl|alert number 80|certificate/i.test(detail);
    const dns = /ENOTFOUND|querySrv|ETIMEOUT|EAI_AGAIN/i.test(detail);
    lastFailureState = authentication
      ? "authentication_failed"
      : "service_unavailable";
    lastError = authentication
      ? "Atlas rejected the database credentials. Check the database user, password encoding and authSource in backend/.env."
      : name === "MongoParseError"
        ? "Invalid MongoDB URI."
        : tls
          ? "TLS handshake with Atlas failed. Usually the current IP is not in Atlas Network Access."
          : dns
            ? "Atlas host could not be resolved. Check the cluster hostname and DNS."
            : "MongoDB connection failed. Check Atlas network access, TLS and DNS.";
    logger.warn({
      event: "database_connection_failed",
      category: name,
      cause: authentication ? "authentication" : tls ? "tls" : /IP.{0,80}(?:allow|white|access)/i.test(detail) ? "atlas_network_access_hint" : dns ? "dns_or_timeout" : "network_or_server",
    });
  }
}
export async function databaseStatus() {
  let online = mongoose.connection.readyState === 1;
  if (online) {
    try {
      await mongoose.connection.db?.admin().ping();
    } catch {
      online = false;
      lastError = "MongoDB ping failed. The database is currently unavailable.";
      lastFailureState = "service_unavailable";
    }
  }
  return {
    state: online
      ? "online"
      : env.MONGODB_URI
        ? lastFailureState
        : "not_configured",
    database: online ? mongoose.connection.name : null,
    message: online
      ? "Atlas connection verified."
      : (lastError ?? "Connecting to database."),
  };
}
export { mongoose };
