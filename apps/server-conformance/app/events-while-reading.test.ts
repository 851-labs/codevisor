import { jsonRequest, start } from "@codevisor/server/src/test-support.js"
import { expect, it, vi } from "vitest"
import { WebSocket } from "ws"

import { parsed } from "./reading.js"

interface Heard {
  readonly id?: number
  readonly previousEventId?: number
  readonly kind?: string
  readonly payload?: { readonly name?: string }
}

const OLDER = 100
const NEWER = 60
const PATIENCE = { timeout: 20_000, interval: 25 }

it("misses and repeats nothing that happens while an app still reads older events", async () => {
  const { server } = await start()
  const rename = (name: string) =>
    jsonRequest(server, "/v1/workspaces/busy", { method: "PATCH", body: JSON.stringify({ name }) })
  const { body } = await jsonRequest(server, "/v1/projects/scratch", { method: "POST", body: "{}" })
  await jsonRequest(server, "/v1/workspaces/busy", {
    method: "PUT",
    body: JSON.stringify({
      projectId: parsed<{ id: string }>(JSON.stringify(body)).id,
      name: "first",
      hasCustomName: true
    })
  })
  for (let at = 0; at < OLDER; at += 1) await rename(`name ${at}`)

  const sockets = Array.from({ length: 5 }, () => {
    const heard: Array<Heard> = []
    const socket = new WebSocket(`${server.url.replace("http", "ws")}/v1/events/socket?since=0`)
    socket.on("message", (raw: Buffer) => {
      const event = parsed<Heard>(raw.toString())
      if (event.kind !== "keepalive") heard.push(event)
    })
    return { heard, socket }
  })
  for (let at = OLDER; at < OLDER + NEWER; at += 1) await rename(`name ${at}`)

  const names = Array.from({ length: OLDER + NEWER }, (_, at) => `name ${at}`)
  for (const { heard, socket } of sockets) {
    const renamed = () =>
      heard.flatMap(({ kind, payload }) =>
        kind === "workspace.updated" && payload?.name?.startsWith("name ") ? [payload.name] : []
      )
    await vi.waitFor(() => expect(renamed().at(-1)).toBe(names.at(-1)), PATIENCE)
    socket.close()
    expect(renamed()).toEqual(names)
    const broken = heard.filter(
      ({ previousEventId }, at) => at > 0 && previousEventId !== heard[at - 1]?.id
    )
    expect(broken).toEqual([])
  }
}, 60_000)
