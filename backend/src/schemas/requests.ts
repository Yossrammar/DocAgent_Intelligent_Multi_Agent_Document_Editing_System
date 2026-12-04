import { z } from "zod";
export const aiTestSchema = z
  .object({
    provider: z.enum(["gemini", "groq", "openrouter"]),
    model: z.string().max(100).optional(),
    prompt: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .default("Reply with exactly: DocPulse connection verified."),
    json: z.boolean().default(false),
  })
  .strict();
export const researchTestSchema = z
  .object({
    query: z
      .string()
      .trim()
      .min(2)
      .max(200)
      .default("Angular official documentation standalone components"),
  })
  .strict();
