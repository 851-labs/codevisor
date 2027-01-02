import assert from "node:assert/strict"
import { createServer } from "node:http"
import { after } from "node:test"

import { idle, init, reply, result, state } from "./claude-scripts.mjs"
import { gateway, isEnd, scenariosFor, sleepAWhile } from "./scenarios.mjs"

const { conversation, same, open, say, play } = scenariosFor("claude-code", {
  turns: { "": [init(), ...reply()] }
})

const pick = (side, id, value) => side.ask(side.agents.setConfigOption(side.session, id, value))
const inspect = (side, options) =>
  side.ask(
    side.agents.inspectHarness("claude-code", side.folder, undefined, undefined, undefined, options)
  )

const sayAndSettle = async (side, words) => {
  const answer = await say(side, words)
  await side.untilQuiet()
  return answer
}

conversation("changes the model, effort and speed", {}, async (side) => [
  await pick(side, "effort", "max"),
  await pick(side, "speed", "fast"),
  await pick(side, "model", "claude-opus-5"),
  await pick(side, "model", "sonnet"),
  await pick(side, "effort", "default"),
  await pick(side, "effort", "low"),
  await pick(side, "speed", "standard"),
  await pick(side, "model", "haiku"),
  await pick(side, "model", "gpt"),
  await pick(side, "volume", "11"),
  await sayAndSettle(side, "Go"),
  await pick(side, "model", "opus")
])

same(
  "is refused a change",
  {
    responses: {
      set_model: { error: "Model not allowed" },
      apply_flag_settings: { error: "Not that one" },
      set_permission_mode: { error: "Not that mode" }
    }
  },
  async (side) => [
    await open(side),
    await pick(side, "model", "sonnet"),
    await pick(side, "effort", "low"),
    await side.ask(side.agents.setMode(side.session, "plan"))
  ]
)

conversation("changes the mode", {}, async (side) => [
  await side.ask(side.agents.setMode(side.session, "plan")),
  await side.ask(side.agents.setMode(side.session, "moon")),
  await side.ask(side.agents.setMode(side.session, "acceptEdits"))
])

const learned = {
  ask: {
    subtype: "hook_callback",
    callback_id: "hook_0",
    input: { hook_event_name: "PreToolUse", effort: { level: "low" } }
  }
}

conversation(
  "learns the effort Claude uses",
  {
    turns: {
      "": [
        init({ model: "claude-sonnet-5" }),
        state("running"),
        learned,
        { until: "answer" },
        result(),
        ...idle
      ]
    }
  },
  async (side) => {
    const answered = await say(side, "Go")
    const picked = await pick(side, "model", "sonnet")
    return [
      answered,
      picked,
      await open(side),
      await open(side, { configSelections: { model: "sonnet" } })
    ]
  }
)

for (const [name, selections] of Object.entries({
  everything: { model: "opus", effort: "high", speed: "fast" },
  "an older name": { model: "claude-opus-5[1m]", speed: "standard" },
  "what isn't offered": { model: "gpt", effort: "ultra", speed: "warp" },
  "the usual model": { model: "default", effort: "default" }
})) {
  same(`starts with ${name} picked`, {}, async (side) => [
    await open(side, { configSelections: selections }),
    await open(side, { configSelections: selections }),
    await say(side, "Go")
  ])
}

const anthropic = createServer((request, answer) => {
  const isAsked =
    request.url === "/v1/models?limit=1000" && request.headers.authorization === "Bearer secret"
  answer.writeHead(isAsked ? 200 : 404, { "content-type": "application/json" })
  const id = "claude-haiku-5-5"
  answer.end(JSON.stringify({ data: [{ id, display_name: "Claude Haiku 5.5", line: "haiku" }] }))
})
await new Promise((listening) => anthropic.listen(0, "127.0.0.1", listening))
after(() => anthropic.close())

same("offers the models that Anthropic lists for a signed-in account", {}, async (side) => {
  const env = {
    CLAUDE_CODE_OAUTH_TOKEN: "secret",
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${anthropic.address().port}`
  }
  const account = { id: "signed-in", profileKind: "managed", env }
  const opened = await side.ask(
    side.agents.createAgentSession("claude-code", side.folder, side.sink, account, undefined, {
      modelListTimeoutMs: 30_000
    })
  )
  side.session = opened.value
  const picked = await pick(side, "model", "haiku")
  assert.match(JSON.stringify(picked), /claude-haiku-5-5/)
  return [opened, picked]
})

same("runs a bot with a gateway", {}, async (side) => {
  const opened = await side.ask(
    side.agents.createAgentSession("claude-code", side.folder, side.sink, undefined, gateway, {
      bot: true,
      configSelections: { effort: "high" }
    })
  )
  side.session = opened.value
  return [
    opened,
    await say(side, "/review it"),
    await side.ask(side.agents.setMode(side.session, "plan"))
  ]
})

const interrupted = { modeId: "acceptEdits", notice: "Codevisor restarted.", stoppedTasks: [] }
const id = "11111111-1111-4111-8111-111111111111"
const resume = (side, resumeInterruptedTurn, toolGateway, configSelections) => {
  side.session = id
  return side.ask(
    side.agents.loadAgentSession(
      "claude-code",
      id,
      side.folder,
      side.sink,
      undefined,
      toolGateway,
      { resumeInterruptedTurn, configSelections }
    )
  )
}
const carriesOn = {
  responses: { initialize: { after: [{ wait: 400 }, init(), ...reply("Carried on")] } }
}

same("carries on with an interrupted turn", carriesOn, async (side) => {
  const loaded = await resume(side, interrupted, gateway)
  await sleepAWhile()
  await side.untilEvent("the end", ({ payload }) => payload?.turnState === "ended")
  return [loaded]
})
const carriesOnAtOnce = {
  responses: { initialize: { after: reply("Carried on") }, set_model: { silent: true } }
}
same("carries on while its chat still opens, on a renamed model", carriesOnAtOnce, async (side) => {
  const loaded = await resume(side, interrupted, undefined, { model: "claude-opus-5[1m]" })
  await side.untilEvent("the end", isEnd)
  const said = JSON.stringify(side.events)
  assert.match(said, /"turnState":"started".*Carried on/)
  return [loaded]
})
same("carries on in an unknown mode", {}, async (side) => [
  await resume(side, { ...interrupted, modeId: "moon" })
])
same("can't carry on with an older Claude", { version: "2.1.310" }, async (side) => [
  await resume(side, interrupted)
])

const commands = [
  { name: "review", description: "Reviews things (user)" },
  { name: "help", description: "Shows help", builtin: true },
  { name: "compact", description: "Compacts", builtin: true },
  { name: "deep-research", description: "Researches", builtin: true },
  { name: "__hidden", description: "" },
  { name: "prompt (MCP)", description: "" },
  { name: "team:tidy", description: "Tidies" }
]
const described = (more = {}) => ({
  responses: { initialize: { response: { commands, models: [], ...more } } }
})

for (const [name, script] of Object.entries({
  "as usual": {},
  "with skills and no models": described(),
  "that dies": { dies: "Error: bad settings file\n" },
  "that is too old": { version: "1.0.0" }
})) {
  same(`inspects a Claude ${name}`, script, async (side) => [
    await inspect(side, undefined),
    await side.ask(side.agents.probeHarnessAuth("claude-code")),
    await side.ask(side.agents.authenticateHarness("claude-code", "key")),
    await side.ask(side.agents.logoutHarness("claude-code"))
  ])
}

const place = (side, option, value) =>
  side.agents.placeConfigValue === undefined
    ? undefined
    : side.ask(side.agents.placeConfigValue("claude-code", option, value))

same("applies selections while inspecting", {}, async (side) => {
  const selections = { model: "claude-opus-5", effort: "low", speed: "fast", volume: "11" }
  const inspected = await side.ask(
    side.agents.inspectHarness("claude-code", side.folder, undefined, undefined, selections)
  )
  const model = inspected.value?.configOptions?.find((option) => option.id === "model")
  if (model === undefined) return [inspected, undefined, undefined]
  return [
    inspected,
    await place(side, model, "claude-sonnet-5-20260101"),
    await place(side, model, "gpt")
  ]
})

const usage = {
  rate_limits_available: true,
  subscription_type: "max",
  rate_limits: {
    five_hour: { utilization: 12.5, resets_at: "2030-01-01T00:00:00Z" },
    seven_day: { utilization: 140, resets_at: "nonsense" },
    seven_day_opus: { utilization: 3, resets_at: null },
    model_scoped: [{ display_name: "Opus", utilization: 7, resets_at: "2030-01-02T00:00:00Z" }],
    extra_usage: { is_enabled: true, utilization: 1 }
  }
}

for (const [name, script] of Object.entries({
  "with limits": { response: usage },
  "without limits": { response: { rate_limits_available: false, subscription_type: null } },
  "that can't say": { error: "No usage here" }
})) {
  same(
    `reads the usage of a Claude ${name}`,
    { responses: { get_usage: script } },
    async (side) => [await side.ask(side.agents.readHarnessUsageLimits("claude-code", side.folder))]
  )
}

same(
  "reads what fills its memory",
  {
    responses: {
      get_context_usage: [
        {
          response: {
            model: "claude-opus-5",
            totalTokens: 1200,
            maxTokens: 200000,
            categories: [
              { name: "System", tokens: 1000, color: "gray" },
              { name: "Tools", tokens: 200, color: "blue", isDeferred: true }
            ],
            mcpTools: [
              { name: "run", serverName: "codevisor", tokens: 50, isLoaded: true },
              { name: "stop", serverName: "codevisor", tokens: 5 }
            ],
            extra: 1
          }
        },
        { response: { model: "", totalTokens: 1, maxTokens: 2, categories: [], mcpTools: [] } },
        { error: "Unknown request" }
      ]
    }
  },
  async (side) => [
    await open(side),
    await side.ask(side.agents.readSessionContext(side.session)),
    await side.ask(side.agents.readSessionContext(side.session)),
    await side.ask(side.agents.readSessionContext(side.session))
  ]
)

const attachment = (more) => ({
  kind: "file",
  name: "a.txt",
  mimeType: "text/plain",
  sizeBytes: 3,
  path: "/tmp/a.txt",
  ...more
})

const isIdle = ({ payload }) => payload?.runtimeState === "idle"

conversation("sends attachments", {}, async (side) => {
  const image = attachment({
    kind: "image",
    name: "a.png",
    mimeType: "image/png",
    path: "/tmp/a.png",
    inline: { mimeType: "image/png", data: Buffer.from("png") }
  })
  const pdf = attachment({
    name: "a.pdf",
    mimeType: "application/pdf",
    path: "/tmp/a.pdf",
    inline: { mimeType: "application/pdf", data: Buffer.from("pdf") }
  })
  const odd = attachment({ inline: { mimeType: "image/bmp", data: Buffer.from("bmp") } })
  const sayAndRest = async (turn, text, attachments) => {
    const answer = await say(side, text, { attachments })
    await side.untilEvent(`rest ${turn}`, isIdle, turn)
    return answer
  }
  return [
    await sayAndRest(1, "Look", [image, pdf, odd]),
    await sayAndRest(2, "", [image]),
    await sayAndRest(3, "Read", [attachment({ inlineOmitted: true })])
  ]
})

const lines = (...entries) => `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`
const user = (content, more = {}) => ({
  type: "user",
  cwd: "/tmp",
  sessionId: "x",
  message: { role: "user", content },
  ...more
})
const saved = (name) => `home/.claude/projects/-tmp/${name}.jsonl`
const uuid = (digit) => `${digit}`.repeat(8) + "-1111-4111-8111-111111111111"
const byId = ({ value }) => value?.toSorted((a, b) => (a.sessionId < b.sessionId ? -1 : 1))

same(
  "lists its saved chats",
  {
    files: {
      [saved(uuid(1))]: lines(
        user("Caveat", { isMeta: true }),
        user("  First line \nSecond line"),
        { type: "ai-title", aiTitle: "A generated title" },
        { type: "custom-title", customTitle: "A chosen title" }
      ),
      [saved(uuid(2))]: lines(user([{ type: "text", text: "x".repeat(250) }]), {
        type: "ai-title",
        aiTitle: 'A "quoted" title'
      }),
      [saved(uuid(3))]: lines(user("Never mind", { cwd: "/no/such/folder" })),
      [saved(uuid(4))]: lines(
        user("<command-name>/review</command-name>"),
        user("<system-reminder>Nope</system-reminder>"),
        user("Real words\nhere")
      ),
      [saved(uuid(5))]: lines(user("Side", { isSidechain: true })),
      [saved(uuid(6))]: lines(user("<command-name>/review</command-name>")),
      [saved(uuid(7))]: lines(user("<bash-input>ls -la</bash-input>")),
      [saved(uuid(8))]: lines(
        user("Hello"),
        { type: "summary", summary: "A summary" },
        { type: "last-prompt", lastPrompt: "The last prompt" }
      ),
      [saved(uuid(9))]: lines(user("y".repeat(250)), {
        type: "ai-title",
        aiTitle: "<system-reminder>Your previous step was interrupted because"
      }),
      "home/.claude/projects/-tmp/notes.txt": "no",
      "home/.claude/projects/empty/none.jsonl": ""
    }
  },
  async (side) => [
    byId(await side.ask(side.agents.listAgentSessions("claude-code"))),
    byId(
      await side.ask(side.agents.listAgentSessions("claude-code", undefined, { titles: false }))
    ),
    byId(await side.ask(side.agents.listAgentSessions("claude-code", undefined, { limit: 0 })))
  ]
)

void play("Setting up Claude")
