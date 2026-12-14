import { SELF } from "cloudflare:test"
import { describe, expect, it } from "vitest"

import { accountRealtime } from "../src/realtime.js"
import { BASE, authed, connectMachine, devLogin } from "./cloud-test-support.js"
import { testEnv } from "./database-test-support.js"
import { readJson, SessionUserBody } from "./json-test-support.js"

const userIdOf = async (token: string): Promise<string> => {
  const session = await SELF.fetch(`${BASE}/api/auth/get-session`, { headers: authed(token) })
  const body = await readJson(session, SessionUserBody)
  if (body === null) throw new Error("no session user")
  return body.user.id
}

describe("realtime for cloud chats", () => {
  it("queues a sealed command for the machine running a chat, and refuses unknown machines", async () => {
    const token = await devLogin()
    const runner = await connectMachine(token, "sandbox-runner")
    const account = accountRealtime(testEnv(), await userIdOf(token))
    const command = { chatId: crypto.randomUUID(), sealed: "c2VhbGVk" }

    expect(await account.queueChatCommand(runner.deviceId, command)).toEqual({ outcome: "queued" })
    expect(await account.queueChatCommand(crypto.randomUUID(), command)).toEqual({
      outcome: "unknown-device"
    })
  })

  it("tells the account's apps a chat changed", async () => {
    const account = accountRealtime(testEnv(), await userIdOf(await devLogin()))
    await expect(account.chatChanged(crypto.randomUUID(), 7)).resolves.toBeUndefined()
  })
})
