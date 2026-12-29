import { CHAT_KEY_HEADER } from "@codevisor/api"
import { chatAddress, chatCipher, ChatKeyRejected } from "@codevisor/cloud-crypto/chat-cipher"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"

import { requireMachine, type MachineEnv } from "../../machine-auth.js"
import { answerFailure } from "../../sandboxes/errors.js"
import { decodedKey } from "../chat-routes.js"
import { managedEvents } from "./subscriptions.js"

export const eventRoutes = new Hono<MachineEnv>()

eventRoutes.post(
  "/api/machine/sessions/:chatId/plugin-events",
  requireMachine,
  bodyLimit({ maxSize: 64_000 }),
  async (c) => {
    c.header("Cache-Control", "no-store")
    const chatId = c.req.param("chatId")
    const key = decodedKey(c.req.header(CHAT_KEY_HEADER))
    if (!key || !z.uuid().safeParse(chatId).success)
      return c.json({ error: "Invalid chat ID or key" }, 400)
    try {
      const cipher = await chatCipher(key)
      const access = { ...c.var.machine, chatId, cipher }
      const raw: unknown = await c.req.json().catch(() => undefined)
      const result = await managedEvents(c.env, access, raw, c.req.raw.signal)
      const address = chatAddress(chatId, "session", c.req.path)
      return c.json({ sealed: await cipher.seal(address, JSON.stringify(result)) })
    } catch (cause) {
      if (cause instanceof ChatKeyRejected) return c.json({ error: cause.message }, 403)
      return answerFailure(c, cause)
    }
  }
)
