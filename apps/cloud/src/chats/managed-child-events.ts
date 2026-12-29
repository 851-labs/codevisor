import {
  DEFAULT_SUBSCRIPTION_EVENTS,
  SessionEventType,
  type SessionSubscription
} from "@codevisor/api"
import type { CloudQueries } from "@codevisor/cloud-db"
import { Schema } from "effect"
import { z } from "zod"

import type { CloudEnv } from "../env.js"
import { SandboxFailure } from "../sandboxes/errors.js"
import { sandboxServices } from "../sandboxes/services.js"
import { requireConsent } from "../sandboxes/settings-routes.js"
import { loadSession, type SessionAccess } from "./machine-session.js"
import {
  addSubscription,
  heldSubscriptions,
  removeSubscription
} from "./managed-child-subscriptions.js"
import { assertOpenAgent } from "./runner-agent-archive.js"
import { assignedChild, assignedSession, type AssignedSession } from "./runner-agent-assignment.js"

const subscribe = z.strictObject({
  action: z.literal("subscribe"),
  agentId: z.uuid(),
  events: z.array(z.custom<SessionEventType>(Schema.is(SessionEventType))).optional(),
  once: z.boolean().optional()
})
const operation = z.discriminatedUnion("action", [
  subscribe,
  z.strictObject({ action: z.literal("subscriptions") }),
  z.strictObject({ action: z.literal("unsubscribe"), subscriptionId: z.uuid() }),
  z.strictObject({ action: z.literal("detach"), agentId: z.uuid() })
])

export const managedChildEvents = async (env: CloudEnv, access: SessionAccess, raw: unknown) => {
  const parsed = operation.safeParse(raw)
  if (!parsed.success) throw new SandboxFailure(400, "Invalid child event request")
  const input = parsed.data
  const services = sandboxServices(env)
  await requireConsent(services, access.userId)

  return env.DB.transaction(async (tx) => {
    const parent = await assignedSession(tx, access)
    assertOpenAgent(parent.session)
    if (input.action === "subscriptions") {
      const held = await heldSubscriptions(tx, parent)
      return { items: held.map(subscriptionItem) }
    }
    if (input.action === "unsubscribe") return unsubscribe(tx, parent, input.subscriptionId)

    const targetSessionId = input.agentId.toUpperCase()
    const child = await loadSession(tx, { ...access, chatId: targetSessionId }, "share")
    if (!assignedChild(parent, child)) throw new SandboxFailure(404, "No such agent for this chat")
    assertOpenAgent(child.session)
    if (input.action === "detach")
      throw new SandboxFailure(
        409,
        "Managed agents cannot detach because their checkout and sign-in are tied to the parent workspace."
      )

    const subscription = newSubscription(input, parent.chat.chatId, services.runtime.clock.now())
    await addSubscription(tx, child, subscription)
    return subscriptionItem(subscription)
  })
}

const newSubscription = (
  input: z.infer<typeof subscribe>,
  subscriberSessionId: string,
  now: number
): SessionSubscription => ({
  id: crypto.randomUUID(),
  subscriberSessionId,
  targetSessionId: input.agentId.toUpperCase(),
  events: [...new Set(input.events ?? DEFAULT_SUBSCRIPTION_EVENTS)],
  once: input.once ?? false,
  createdAt: new Date(now).toISOString()
})

const unsubscribe = async (tx: CloudQueries, parent: AssignedSession, subscriptionId: string) => {
  const [held] = await heldSubscriptions(tx, parent, subscriptionId)
  const removed = held && (await removeSubscription(tx, held))
  if (!removed) throw new SandboxFailure(404, "No such subscription for this chat")
  return { subscriptionId, removed: true }
}

const subscriptionItem = (subscription: SessionSubscription) => ({
  subscriptionId: subscription.id,
  agentId: subscription.targetSessionId,
  events: subscription.events,
  once: subscription.once,
  createdAt: subscription.createdAt
})
