import { createBot, decodeBot, setUpWith } from "@codevisor/server/src/routes/bot-test-support.js"
import { jsonRequest, start } from "@codevisor/server/src/test-support.js"
import { describe, expect, it, vi } from "vitest"

import { shaped } from "./reading.js"
import { setForTest } from "./stand-in-server.js"
import { openVoice, type StandInLine } from "./stand-in-voice.js"
import { PATIENCE } from "./tool-machine.js"

const openDesk = async () => {
  const voice = await openVoice()
  setForTest("BLOOD_SERVER_LIVE_API", voice.address)
  const running = await setUpWith(() => start())
  const send = (method: string) => async (path: string, body: unknown) => {
    const { status, body: answer } = await jsonRequest(running.server, path, {
      method,
      body: JSON.stringify(body)
    })
    return { status, body: shaped<Record<string, unknown>>(answer) }
  }
  const desk = { voice, running, put: send("PUT"), post: send("POST") }
  await desk.put("/v1/feature-flags/voice", { enabled: true })
  return desk
}

type Desk = Awaited<ReturnType<typeof openDesk>>

const withKey = async (more: object = {}) => {
  const desk = await openDesk()
  await desk.put("/v1/voice/settings", { apiKey: " sk-test ", ...more })
  return desk
}

const withBot = async (more: object = {}) => {
  const desk = await withKey(more)
  await desk.running.addProject("api-project", "api")
  const bot = decodeBot((await createBot(desk.running, { projectIds: ["api-project"] })).body)
  const call = () => desk.post("/v1/voice/calls", { sessionId: bot.sessionId, sdp: "offer" })
  return { ...desk, bot, call }
}

const asksTo = (id: string, input: unknown, name = "message_bot") => ({
  type: "response.event",
  event: {
    type: "response.output_item.done",
    item: { type: "function_call", call_id: id, name, arguments: JSON.stringify(input) }
  }
})

const outputs = (line: StandInLine) =>
  line.heard
    .filter(({ type }) => type === "response.item.create")
    .map(({ item }) => shaped<{ call_id: string; output: string }>(item))
    .map((item) => [item.call_id, JSON.parse(item.output)])

const spoken = (line: StandInLine) =>
  line.heard
    .filter(({ type }) => type === "session.commentary.append")
    .map((event) => [event["delegation_id"], event["content"]])

const samples = (...levels: Array<number>) => ({
  type: "session.output_audio.delta",
  delta: Buffer.from(Int16Array.from(levels).buffer).toString("base64")
})

const threadWith = async ({ running, bot }: Desk & { bot: { id: string } }) => {
  const { body } = await jsonRequest(running.server, `/v1/bots/${bot.id}/threads`)
  return shaped<Array<{ threadId: string }>>(body)[0]?.threadId
}

describe("voice settings", () => {
  it("stays off until the Voice flag is on, and never shows the key", async () => {
    const desk = await withKey({ voice: "vesper" })
    const shown = await jsonRequest(desk.running.server, "/v1/voice/settings")
    expect(shown.body).toMatchObject({
      hasApiKey: true,
      voice: "vesper",
      voices: expect.arrayContaining([
        { id: "marin", title: "Marin", detail: "OpenAI's default voice" }
      ])
    })
    expect(JSON.stringify(shown.body)).not.toContain("sk-test")
    const shared = shaped<{
      entries: Array<unknown>
    }>((await jsonRequest(desk.running.server, "/v1/sync/voice")).body)
    expect(shared.entries).toEqual([
      expect.objectContaining({ key: "apiKey", value: "sk-test" }),
      expect.objectContaining({ key: "voice", value: "vesper" })
    ])
    expect((await desk.put("/v1/voice/settings", { voice: "robot" })).status).toBe(422)
    expect((await desk.put("/v1/voice/settings", { apiKey: "" })).body).toMatchObject({
      hasApiKey: false,
      voice: "vesper"
    })
    await desk.put("/v1/feature-flags/voice", { enabled: false })
    expect((await desk.put("/v1/voice/settings", {})).status).toBe(404)
  })
})

describe("voice previews", () => {
  it("records one spoken line and keeps it for the next time", async () => {
    const desk = await withKey()
    const first = desk.post("/v1/voice/previews", { voice: "halo" })
    const line = await desk.voice.line(0)
    expect(line).toMatchObject({ path: "/v1/live/sessions", key: "Bearer sk-test" })
    const { session } = await line.until("session.start")
    expect(session).toMatchObject({ model: "gpt-live-1.1", audio: { output: { voice: "halo" } } })
    expect(JSON.stringify(session)).toContain("Hi, I'm Halo.")
    line.say({ type: "session.started" })
    expect(
      Buffer.from(
        shaped<string>((await line.until("session.input_audio.append"))["audio"]),
        "base64"
      )
    ).toEqual(Buffer.alloc(4_800))
    line.say(samples(0, 4_000, -4_000, 0))
    line.say({ type: "session.output_transcript.delta", delta: "Hi" })
    const played = shaped<{ status: number; body: { audio: string } }>(await first)
    const file = Buffer.from(played.body.audio, "base64")
    expect(played.status).toBe(201)
    expect(file.subarray(0, 44)).toEqual(
      Buffer.concat([
        Buffer.from("RIFF"),
        Buffer.from([44, 0, 0, 0]),
        Buffer.from("WAVEfmt "),
        Buffer.from([16, 0, 0, 0, 1, 0, 1, 0, 0xc0, 0x5d, 0, 0, 0x80, 0xbb, 0, 0, 2, 0, 16, 0]),
        Buffer.from("data"),
        Buffer.from([8, 0, 0, 0])
      ])
    )
    expect([file.readInt16LE(46), file.readInt16LE(48)]).toEqual([4_000, -4_000])
    await line.until("session.close")
    line.say({ type: "session.closed" })
    await vi.waitFor(() => expect(line.isOpen()).toBe(false), PATIENCE)
    expect((await desk.post("/v1/voice/previews", { voice: "halo" })).body).toEqual(played.body)
  })

  it("says why when the voice stays silent or can't start, and tries again", async () => {
    const desk = await withKey()
    const preview = () => desk.post("/v1/voice/previews", { voice: "halo" })
    const refused = preview()
    ;(await desk.voice.line(0)).say({ type: "error", error: { message: "no such model" } })
    expect(await refused).toMatchObject({
      status: 502,
      body: { error: "OpenAI couldn't start the session: no such model" }
    })
    const silent = preview()
    const quiet = await desk.voice.line(1)
    quiet.say({ type: "session.started" })
    quiet.say({ type: "session.closed" })
    expect(await silent).toMatchObject({
      status: 502,
      body: { error: "OpenAI didn't play the voice. Try again." }
    })
  })
})

describe("voice calls", () => {
  it("only calls a bot, once there is a key OpenAI accepts", async () => {
    const desk = await withBot()
    expect(
      await desk.post("/v1/voice/calls", {
        sessionId: "00000000-0000-4000-8000-000000000000",
        sdp: "offer"
      })
    ).toMatchObject({ status: 404 })
    desk.voice.refuse(401, "bad key")
    expect(await desk.call()).toMatchObject({
      status: 409,
      body: { error: "OpenAI didn't accept the API key: bad key" }
    })
    await desk.put("/v1/voice/settings", { apiKey: "" })
    expect(await desk.call()).toMatchObject({
      status: 409,
      body: { error: "Add an OpenAI API key in Settings, under Voice, to call a bot" }
    })
  })

  it("passes what the user said to the bot and says its replies", async () => {
    const desk = await withBot({ voice: "vesper" })
    const started = await desk.call()
    expect(started).toMatchObject({
      status: 201,
      body: { sessionId: desk.bot.sessionId, sdp: "answer-1" }
    })
    expect(desk.voice.calls[0]).toMatchObject({
      key: "Bearer sk-test",
      body: {
        transport: { type: "webrtc", sdp: "offer" },
        session: {
          audio: { output: { voice: "vesper" } },
          delegation: { responses: { tools: [{ name: "message_bot" }] } }
        }
      }
    })
    const line = await desk.voice.line(0)
    expect(line.path).toBe("/v1/live/sessions/live%201/attach")
    line.say(asksTo("1", { text: " " }))
    line.say(asksTo("2", { text: "hi" }, "search"))
    line.say(asksTo("3", { text: "Did the build pass?" }))
    await vi.waitFor(() => expect(outputs(line)).toHaveLength(3), PATIENCE)
    expect(outputs(line)).toEqual([
      [
        "1",
        { sent: false, error: "The message was empty. Send it again with the text to pass on." }
      ],
      ["2", { sent: false, error: "There is no tool called search. Use message_bot." }],
      ["3", { sent: true }]
    ])
    await vi.waitFor(
      () => expect(JSON.stringify(desk.running.agents.prompts)).toContain("Did the build pass?"),
      PATIENCE
    )
    const threadId = await threadWith(desk)
    const long = `${"word ".repeat(200)}end. ${"more ".repeat(100)}`.trim()
    await desk.post(`/v1/sessions/${desk.bot.sessionId}/messages`, {
      text: "Somewhere else entirely"
    })
    await desk.post(`/v1/sessions/${desk.bot.sessionId}/messages`, { text: long, threadId })
    await vi.waitFor(() => expect(spoken(line)).toHaveLength(2), PATIENCE)
    expect(spoken(line)).toEqual([
      [null, `${"word ".repeat(200)}end.`],
      [null, "more ".repeat(100).trim()]
    ])
  })

  it("moves the call when it starts again, and remembers what was said", async () => {
    const desk = await withBot()
    await desk.call()
    const first = await desk.voice.line(0)
    first.say(asksTo("1", { text: "Ship it" }))
    await vi.waitFor(() => expect(outputs(first)).toHaveLength(1), PATIENCE)
    const second = await desk.call()
    await first.until("session.close")
    first.say({ type: "session.closed" })
    await vi.waitFor(() => expect(first.isOpen()).toBe(false), PATIENCE)
    expect(JSON.stringify(desk.voice.calls[1]?.body)).toContain("User: Ship it")
    const line = await desk.voice.line(1)
    const ended = await fetch(
      `${desk.running.server.url}/v1/voice/calls/${String(second.body["id"])}`,
      { method: "DELETE" }
    )
    expect(ended.status).toBe(204)
    await line.until("session.close")
  })
})
