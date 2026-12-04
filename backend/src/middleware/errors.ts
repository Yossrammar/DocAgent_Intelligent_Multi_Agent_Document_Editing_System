import type { ErrorRequestHandler } from "express";
import { ZodError } from "zod";
import { AppError, normalizeError } from "../utils/errors.js";
import { logger } from "../utils/logger.js";
export const errorHandler: ErrorRequestHandler = (error, req, res, _next) => {
  const e =
    error instanceof ZodError
      ? new AppError(
          "VALIDATION_ERROR",
          "Invalid request. Check the API schema.",
          400,
        )
      : error instanceof SyntaxError
        ? new AppError("INVALID_JSON", "Malformed JSON body.", 400)
        : (error as { type?: string }).type === "entity.too.large"
          ? new AppError("PAYLOAD_TOO_LARGE", "The request body is too large.", 413)
        : normalizeError(error);
  logger.warn({
    event: "request_failed",
    method: req.method,
    path: req.path,
    code: e.code,
  });
  res
    .status(e.status)
    .json({
      error: {
        code: e.code,
        message: e.message,
        // A health state is meaningful for service/provider failures, not for client errors.
        ...(e.status >= 500 || e.state !== "service_unavailable" ? { state: e.state } : {}),
        ...((e as { details?: object }).details ? { details: (e as { details?: object }).details } : {}),
      },
    });
};
