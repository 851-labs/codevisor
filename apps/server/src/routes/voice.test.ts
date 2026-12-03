import {
  BotConversationPage,
  decode,
  Thread,
  VoiceCall,
  VoicePreview,
  VoiceSettings
} from "@codevisor/api"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"

import { defaultServerConfig, startCodevisorServer } from "../server.js"
import { jsonRequest, makeServices, run, runningServers, waitFor } from "../test-support.js"
import { field } from "../unknown-values.js"
import { SPOKEN_REPLY_NOTE, VOICE_AGENT_NAME } from "../voice/voice-agent.js"
import { makeVoiceService, MISSING_API_KEY, SILENT_PREVIEW } from "../voice/voice-service.js"
import { MESSAGE_BOT_TOOL } from "../voice/voice-session.js"
import {
  makeFakeLiveApi,
  sounded,
  spoken,
  toolCalled,
  toolOutputs,
  type FakeLiveApi
} from "../voice/voice-test-support.js"
import { createBot, decodeBot, endedTurns, setUpWith } from "./bot-test-support.js"

const startServerWithVoice = (live: FakeLiveApi) => async () => {
  const { agents, services, spawner } = await makeServices("server-a")
  const voiced = { ...services, voice: makeVoiceService(live) }
  const auth = { allowLocalhostWithoutAuth: true, requireBearerToken: false }
  const config = defaultServerConfig({ bootId: "test-boot", auth, id: "server-a", port: 0 })
  const server = await run(startCodevisorServer(voiced, config))
  runningServers.push(server)
  return { agents, server, services: voiced, spawner }
}

const setUp = async ({ flag = true }: { readonly flag?: boolean } = {}) => {
  const live = makeFakeLiveApi()
  const running = await setUpWith(startServerWithVoice(live))
  if (flag) await put(running, "/v1/feature-flags/voice", { enabled: true })
  return { running, live }
}

type Running = Awaited<ReturnType<typeof setUp>>["running"]

const put = (running: Running, path: string, body: unknown) =>
  jsonRequest(running.server, path, { method: "PUT", body: JSON.stringify(body) })

const post = (running: Running, path: string, body: unknown) =>
  jsonRequest(running.server, path, { method: "POST", body: JSON.stringify(body) })

const changeSettings = async (running: Running, change: unknown) =>
  decode(VoiceSettings)((await put(running, "/v1/voice/settings", change)).body)

const synced = async (running: Running) => {
  const { body } = await jsonRequest(running.server, "/v1/sync/voice")
  const entries = field(body, "entries")
  if (!Array.isArray(entries)) return {}
  return Object.fromEntries(
    entries
      .filter((entry) => field(entry, "deleted") !== true)
      .map((entry) => [field(entry, "key"), field(entry, "value")])
  )
}

const call = (running: Running, sessionId: string) =>
  post(running, "/v1/voice/calls", { sessionId, sdp: "offer" })

const startBot = async (running: Running) => {
  await running.addProject("api-project", "api")
  return decodeBot((await createBot(running, { projectIds: ["api-project"] })).body)
}

const botSends = (running: Running, sessionId: string, text: string) =>
  post(running, `/v1/sessions/${sessionId}/messages`, { text })

const botReplies = (running: Running, sessionId: string, threadId: string, text: string) =>
  post(running, `/v1/sessions/${sessionId}/messages`, { text, threadId })

const threads = async (running: Running, botId: string) =>
  decode(Schema.Array(Thread))(
    (await jsonRequest(running.server, `/v1/bots/${botId}/threads`)).body
  )

const conversation = async (running: Running, sessionId: string) =>
  decode(BotConversationPage)(
    (await jsonRequest(running.server, `/v1/sessions/${sessionId}/conversation`)).body
  ).messages.map((message) => [message.sender, message.text])

const promptText = (input: string | { readonly text: string }): string =>
  typeof input === "string" ? input : input.text

describe("/v1/voice", () => {
  it("stays off until the Voice flag is turned on", async () => {
    const { running } = await setUp({ flag: false })

    const off = await jsonRequest(running.server, "/v1/voice/settings")
    expect(off.status).toBe(404)
    expect(field(off.body, "error")).toBe("Voice is off. Turn it on in Settings, under Developer")

    await put(running, "/v1/feature-flags/voice", { enabled: true })
    const on = await jsonRequest(running.server, "/v1/voice/settings")
    expect(on.body).toMatchObject({ hasApiKey: false, voice: "marin" })
  })

  it("saves the key and voice where they sync to the user's other machines, and never shows the key", async () => {
    const { running } = await setUp()

    const saved = await put(running, "/v1/voice/settings", { apiKey: " sk-test " })
    expect(saved.body).toMatchObject({ hasApiKey: true, voice: "marin" })
    expect(JSON.stringify(saved.body)).not.toContain("sk-test")
    expect(await synced(running)).toEqual({ apiKey: "sk-test" })

    expect(await changeSettings(running, { voice: "vesper" })).toMatchObject({
      hasApiKey: true,
      voice: "vesper"
    })
    expect((await put(running, "/v1/voice/settings", { voice: "robot" })).status).toBe(422)
    expect(await changeSettings(running, { apiKey: "" })).toMatchObject({
      hasApiKey: false,
      voice: "vesper"
    })
    expect(await synced(running)).toEqual({ voice: "vesper" })
  })

  it("adopts a key another machine saved", async () => {
    const { running } = await setUp()

    await put(running, "/v1/sync/voice", {
      entries: [
        {
          key: "apiKey",
          value: "sk-elsewhere",
          timestamp: { wallMs: 1, counter: 0, deviceId: "server-b" }
        }
      ]
    })

    const settings = await jsonRequest(running.server, "/v1/voice/settings")
    expect(settings.body).toMatchObject({ hasApiKey: true })
  })

  it("records a voice saying one line, and keeps the recording for the next time it is played", async () => {
    const { running, live } = await setUp()
    await changeSettings(running, { apiKey: "sk-test" })
    const preview = (voice: string) => post(running, "/v1/voice/previews", { voice })
    expect((await preview("robot")).status).toBe(422)

    const first = preview("halo")
    const session = await live.inUse(0)
    session.emit(sounded([4_000, -4_000]))
    session.close()
    const played = decode(VoicePreview)((await first).body)

    expect(live.opened[0]?.audio.output.voice).toBe("halo")
    expect(live.opened[0]?.delegation).toBeUndefined()
    expect(live.opened[0]?.input[0]?.content[0]?.text).toContain("Hi, I'm Halo.")
    const file = Buffer.from(played.audio, "base64")
    expect(file.readUInt32LE(24)).toBe(24_000)
    expect([file.readInt16LE(44), file.readInt16LE(46)]).toEqual([4_000, -4_000])

    expect(decode(VoicePreview)((await preview("halo")).body)).toEqual(played)
    expect(live.connections).toHaveLength(1)
  })

  it("says so when the voice stayed silent, and tries again the next time", async () => {
    const { running, live } = await setUp()
    await changeSettings(running, { apiKey: "sk-test" })
    const preview = () => post(running, "/v1/voice/previews", { voice: "halo" })

    const silent = preview()
    const quiet = await live.inUse(0)
    quiet.close()
    const failed = await silent

    expect(failed.status).toBe(502)
    expect(field(failed.body, "error")).toBe(SILENT_PREVIEW)

    const again = preview()
    const speaking = await live.inUse(1)
    speaking.emit(sounded([4_000]))
    speaking.close()
    expect((await again).status).toBe(201)
  })

  it("only calls a bot, and only once there is a key", async () => {
    const { running, live } = await setUp()
    const bot = await startBot(running)

    const withoutKey = await call(running, bot.sessionId)
    expect(withoutKey.status).toBe(409)
    expect(field(withoutKey.body, "error")).toBe(MISSING_API_KEY)

    await changeSettings(running, { apiKey: "sk-test" })
    const notABot = await call(running, "00000000-0000-4000-8000-000000000000")
    expect(notABot.status).toBe(404)
    expect(live.sessions).toEqual([])
  })

  it("answers the call as the user's voice assistant, which messages the bot in a thread and says the bot's replies", async () => {
    const { running, live } = await setUp()
    const bot = await startBot(running)
    await changeSettings(running, { apiKey: "sk-test", voice: "vesper" })
    await post(running, `/v1/sessions/${bot.sessionId}/prompt`, { text: "hello" })
    await waitFor(() => endedTurns(running, bot.sessionId) === 1)

    const started = await call(running, bot.sessionId)

    expect(started.status).toBe(201)
    expect(decode(VoiceCall)(started.body)).toMatchObject({
      sessionId: bot.sessionId,
      sdp: "answer-1"
    })
    const [request] = live.sessions
    expect(request).toMatchObject({
      apiKey: "sk-test",
      sdp: "offer",
      session: {
        model: "gpt-live-1.1",
        audio: { output: { voice: "vesper" } },
        delegation: { type: "responses", responses: { tools: [{ name: MESSAGE_BOT_TOOL }] } }
      }
    })
    expect(request?.session.instructions).toContain("Release Helper is one of the user's bots")
    expect(await threads(running, bot.id)).toEqual([])

    const connection = live.connections[0]!
    const carriedOn = connection.whenSent("response.create")
    connection.emit(toolCalled("call_1", { text: "Did the build pass?" }))
    await carriedOn
    await waitFor(() => running.agents.prompts.length === 2)

    expect(toolOutputs(connection)).toEqual([["call_1", { sent: true }]])
    const delivered = promptText(running.agents.prompts[1]![1])
    expect(delivered).toContain('type="thread.message"')
    expect(delivered).toContain(`name="${VOICE_AGENT_NAME}"`)
    expect(delivered).toContain(SPOKEN_REPLY_NOTE)
    expect(delivered).toContain("Did the build pass?")
    expect(await conversation(running, bot.sessionId)).toEqual([["user", "hello"]])

    const [thread] = await threads(running, bot.id)
    await botSends(running, bot.sessionId, "Somewhere else entirely")
    await botReplies(running, bot.sessionId, thread!.threadId, "Yes, it passed.")
    expect(spoken(connection)).toEqual([[null, "Release Helper replied: Yes, it passed."]])
  })

  it("moves the call when it is started again, keeps a reply that comes after it ends, and remembers the thread next time", async () => {
    const { running, live } = await setUp()
    const bot = await startBot(running)
    await changeSettings(running, { apiKey: "sk-test" })
    await call(running, bot.sessionId)
    const second = decode(VoiceCall)((await call(running, bot.sessionId)).body)
    const [first, current] = live.connections

    expect(first?.sent.at(-1)).toMatchObject({ type: "session.close" })
    first?.emit({ type: "session.closed", reason: "close_requested" })
    const carriedOn = current!.whenSent("response.create")
    current?.emit(toolCalled("call_1", { text: "Ship it" }))
    await carriedOn
    const [thread] = await threads(running, bot.id)
    await botReplies(running, bot.sessionId, thread!.threadId, "Shipping now")
    expect(spoken(first!)).toEqual([])
    expect(spoken(current!)).toEqual([[null, "Release Helper replied: Shipping now"]])

    const ended = await jsonRequest(running.server, `/v1/voice/calls/${second.id}`, {
      method: "DELETE"
    })
    expect(ended.status).toBe(204)
    expect(current?.sent.at(-1)).toMatchObject({ type: "session.close" })
    current?.emit({ type: "session.closed", reason: "close_requested" })
    const late = await botReplies(running, bot.sessionId, thread!.threadId, "Shipped")
    expect(late.status).toBe(200)
    expect(spoken(current!)).toEqual([[null, "Release Helper replied: Shipping now"]])

    await call(running, bot.sessionId)
    const remembered = live.sessions[2]?.session.input[0]?.content[0]?.text
    expect(remembered).toContain("You: Ship it")
    expect(remembered).toContain("Release Helper: Shipped")
  })
})
