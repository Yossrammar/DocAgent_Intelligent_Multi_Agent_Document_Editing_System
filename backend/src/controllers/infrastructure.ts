import type { Request, Response } from "express";
import { manager, research } from "../services/container.js";
import { aiTestSchema, researchTestSchema } from "../schemas/requests.js";
export async function testAI(req: Request, res: Response) {
  const input = aiTestSchema.parse(req.body);
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) controller.abort();
  });
  const result = await manager.generate(
    input.provider,
    {
      messages: [
        {
          role: "system",
          content: input.json
            ? "Return a valid JSON object with a message field."
            : "You are a concise connection-test assistant.",
        },
        { role: "user", content: input.prompt },
      ],
      model: input.model,
      json: input.json,
      maxTokens: 256,
      signal: controller.signal,
    },
    { test: true, fallback: false },
  );
  res.json(result);
}
export async function testResearch(req: Request, res: Response) {
  const input = researchTestSchema.parse(req.body);
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) controller.abort();
  });
  res.json(await research.search(input.query, controller.signal));
}
