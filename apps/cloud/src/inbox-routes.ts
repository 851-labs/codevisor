import { Hono, type Context } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"

import { githubInboxKeys } from "./github-inbox.js"
import { forgetLegacyInbox, legacyInbox, type InboxTarget } from "./legacy-inboxes.js"
import { requireMachine, type MachineEnv } from "./machine-auth.js"
import { forwardToRealtime } from "./realtime-forward.js"
import { accountRealtime } from "./realtime.js"

export const inboxRoutes = new Hono<MachineEnv>()

inboxRoutes.use("/api/machine/inboxes/*", requireMachine)

inboxRoutes.post("/api/machine/inboxes", bodyLimit({ maxSize: 8_192 }), async (c) => {
  await importLegacyTarget(c, targetOf(parsedJson(await c.req.text())))
  return forwardToRealtime(c, c.var.machine.userId, "/inboxes")
})

inboxRoutes.get("/api/machine/inboxes", async (c) => {
  await importLegacyTarget(c, targetOf(c.req.query()))
  return forwardToRealtime(c, c.var.machine.userId, "/inboxes", new URL(c.req.url).search)
})

inboxRoutes.put("/api/machine/inboxes/:id/devices/self", (c) =>
  forwardToRealtime(c, c.var.machine.userId, deviceSubscriptionPath(c))
)

inboxRoutes.delete("/api/machine/inboxes/:id/devices/self", (c) =>
  forwardToRealtime(c, c.var.machine.userId, deviceSubscriptionPath(c))
)

inboxRoutes.put(
  "/api/machine/inboxes/:id/routes/:route",
  bodyLimit({ maxSize: 8_192 }),
  async (c) => {
    const path = `${inboxPath(c)}/routes/${segment(c, "route")}`
    if (c.req.param("route") !== "github") return forwardToRealtime(c, c.var.machine.userId, path)
    const keys = await githubInboxKeys(parsedJson(await c.req.text()), c.env.OAUTH_CLIENT_FETCH)
    if (!keys.length) return c.json({ error: "No accessible GitHub repositories" }, 403)
    return accountRealtime(c.env, c.var.machine.userId, c.req.raw).forward(path, {
      method: "PUT",
      query: "",
      body: JSON.stringify({ keys })
    })
  }
)

inboxRoutes.delete("/api/machine/inboxes/:id", async (c) => {
  const response = await forwardToRealtime(c, c.var.machine.userId, inboxPath(c))
  if (response.ok) await forgetLegacyInbox(c.env.DB, c.var.machine.userId, c.req.param("id"))
  return response
})

type InboxContext = Context<MachineEnv>

const segment = (c: InboxContext, name: string): string => encodeURIComponent(c.req.param(name)!)

const inboxPath = (c: InboxContext): string => `/inboxes/${segment(c, "id")}`

const deviceSubscriptionPath = (c: InboxContext): string =>
  `${inboxPath(c)}/devices/${encodeURIComponent(c.var.machine.deviceId)}`

const importLegacyTarget = async (
  c: InboxContext,
  target: InboxTarget | undefined
): Promise<void> => {
  if (target === undefined) return

  const userId = c.var.machine.userId
  const legacy = await legacyInbox(c.env.DB, userId, target)
  if (legacy === undefined) return

  await accountRealtime(c.env, userId, c.req.raw).importLegacy({
    inboxes: [legacy],
    tunnelEndpoints: []
  })
}

const InboxTargetBody = z.object({
  plugin: z.string().min(1).max(200),
  accountId: z.string().max(200),
  ingress: z.string().min(1).max(200)
})

const targetOf = (value: unknown): InboxTarget | undefined => InboxTargetBody.safeParse(value).data

const parsedJson = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
