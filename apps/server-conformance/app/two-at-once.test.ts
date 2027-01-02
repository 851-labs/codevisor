import { once } from "node:events"

import { jsonRequest, start } from "@codevisor/server/src/test-support.js"
import { expect, it, onTestFinished } from "vitest"
import { WebSocket } from "ws"

import { openMachine } from "./browser-machine.js"
import { shaped } from "./reading.js"

interface ToolServer {
  readonly id: string
  readonly name: string
}

it("never keeps a tool server that one device removes while another turns it off", async () => {
  const { server } = await start()
  const send = (method: string, path: string, body?: object) =>
    jsonRequest(server, path, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })

  for (let round = 0; round < 20; round += 1) {
    const added = await send("POST", "/v1/mcps", {
      name: "Temporary",
      transport: "stdio",
      command: "unused-command",
      authType: "none",
      enabled: false
    })
    const { id } = shaped<ToolServer>(added.body)
    const [turnedOff, removed] = await Promise.all([
      send("PUT", `/v1/mcps/${id}/machine-state`, { enabled: false }),
      send("DELETE", `/v1/mcps/${id}`)
    ])

    expect([200, 404]).toContain(turnedOff.status)
    expect(removed.status).toBe(204)
    const left = shaped<ReadonlyArray<ToolServer>>((await send("GET", "/v1/mcps")).body)
    expect(left.map(({ name }) => name)).not.toContain("Temporary")
  }
})

it("tells the agent's browser tools that the person writes from a phone", async () => {
  const { chat, post, server, tools } = await openMachine()
  const phone = new WebSocket(`${server.url.replace("http", "ws")}/v1/clients/phone/socket`)
  onTestFinished(() => phone.close())
  await once(phone, "open")
  phone.send(JSON.stringify({ type: "hello", name: "iPhone", platform: "ios" }))
  const answered = once(phone, "pong")
  phone.ping()
  await answered

  expect(await tools.result(`return use("status")`)).not.toHaveProperty("user")
  await post(`/v1/sessions/${chat}/prompt`, { text: "from the phone", clientId: "phone" })

  await expect
    .poll(() => tools.result(`return use("status")`), { timeout: 7_000 })
    .toMatchObject({ user: { platform: "ios" } })
})
