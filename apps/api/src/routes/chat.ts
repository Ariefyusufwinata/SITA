import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { authenticate } from "../middleware/auth";
import { audit, clientIp, type Env } from "../lib";
import { handleChatMessage } from "../services/chatAgent";

const chatMessageSchema = z.object({
  message: z.string().trim().min(1, "Pesan tidak boleh kosong").max(1000, "Pesan maksimal 1000 karakter"),
  mode: z.enum(["auto", "rules", "ai"]).optional().default("auto"),
  history: z
    .array(
      z.object({
        sender: z.enum(["user", "agent"]),
        text: z.string().max(4000),
      })
    )
    .max(12)
    .optional()
    .default([]),
});

export const chatRoutes = new Hono<Env>()
  .use(authenticate)
  .post("/", zValidator("json", chatMessageSchema), async (c) => {
    const ip = clientIp(c);
    const u = c.get("user");
    const { message, mode, history } = c.req.valid("json");

    const response = await handleChatMessage(u, message, { mode, history });

    await audit(u.sub, "CHAT_AGENT_QUERY", "chat_agent", undefined, {
      agentName: response.agentName,
      intent: response.intent,
      engine: response.engine,
      model: response.model ?? null,
    }, ip);

    return c.json(response);
  });
