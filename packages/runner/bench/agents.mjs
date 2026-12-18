import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdirSync, writeFileSync } from "node:fs"
import { createServer, request } from "node:http"
import { join } from "node:path"
import { buffer } from "node:stream/consumers"

const models = {
  "claude-code": "claude-sonnet-4-6",
  gemini: "gemini-2.5-flash",
  "opencode-acp": "bench",
  "antigravity-acp": "gemini-3.1-pro-preview"
}
const key = "replay-only"

const openCodeEnvironment = (home, baseURL) => ({
  XDG_CONFIG_HOME: join(home, ".config"),
  XDG_DATA_HOME: join(home, ".local/share"),
  XDG_CACHE_HOME: join(home, ".cache"),
  XDG_STATE_HOME: join(home, ".local/state"),
  OPENCODE_DISABLE_MODELS_FETCH: "1",
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
  BENCH_KEY: key,
  OPENCODE_CONFIG_CONTENT: JSON.stringify({
    model: "harness-bench/bench",
    agents: { title: { disabled: true } },
    snapshots: false,
    providers: {
      "harness-bench": {
        name: "Harness Bench",
        env: ["BENCH_KEY"],
        package: "@ai-sdk/anthropic",
        settings: { apiKey: key, baseURL, encoding: "none" },
        models: { bench: { name: "Bench", limit: { context: 200000, output: 8192 } } }
      }
    }
  })
})

const agentEnvironment = (harness, home, base) => {
  const origin = new URL(base).origin
  if (harness === "opencode-acp") return openCodeEnvironment(home, base)
  if (harness === "claude-code") {
    return {
      ANTHROPIC_BASE_URL: origin,
      ANTHROPIC_API_KEY: key,
      ANTHROPIC_MODEL: models[harness],
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_AUTOUPDATER: "1",
      DISABLE_TELEMETRY: "1",
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1"
    }
  }
  if (harness === "gemini") {
    mkdirSync(join(home, ".gemini"))
    writeFileSync(
      join(home, ".gemini/settings.json"),
      JSON.stringify({
        security: { auth: { selectedType: "gemini-api-key" }, folderTrust: { enabled: false } },
        general: { enableAutoUpdate: false, enableAutoUpdateNotification: false },
        telemetry: { enabled: false },
        privacy: { usageStatisticsEnabled: false },
        model: { name: models[harness] }
      })
    )
  }
  return {
    GEMINI_CLI_HOME: home,
    GEMINI_CLI_NO_RELAUNCH: "true",
    GEMINI_CLI_DISABLE_AUTO_UPDATE: "true",
    GEMINI_TELEMETRY_ENABLED: "false",
    GOOGLE_GEMINI_BASE_URL: origin,
    GEMINI_API_KEY: key
  }
}

const budget =
  /^<system-reminder>\s*<total_tokens>\d+ tokens left<\/total_tokens>\s*<\/system-reminder>$/
const reminders = [
  "# Environment\n",
  "Attribution for git commits and pull requests",
  "The following deferred tools are now available via ToolSearch.",
  "The following skills are available for use with the Skill tool:",
  "You are powered by the model named Sonnet 4.6.",
  "Today's date is "
]

const claudeMessages = (data) => {
  const body = JSON.parse(data)
  for (const message of body.messages) {
    if (message.role !== "user" || !Array.isArray(message.content)) continue
    message.content = message.content.filter((part) => {
      if (part.type === "tool_result" && Array.isArray(part.content)) {
        const [answer, reminder] = part.content
        if (
          part.content.length === 2 &&
          answer.type === "text" &&
          /^bench-receipt-\d{4}-\d{4}\n$/.test(answer.text) &&
          reminder.type === "text" &&
          budget.test(reminder.text)
        ) {
          part.content = [{ type: "text", text: answer.text.trimEnd() }]
        }
      }
      if (part.type !== "text" || typeof part.text !== "string") return true
      const reminder = part.text.trim()
      if (!reminder.startsWith("<system-reminder>") || !reminder.endsWith("</system-reminder>"))
        return true
      if (
        !budget.test(reminder) &&
        !reminders.some((prefix) => reminder.startsWith("<system-reminder>\n" + prefix))
      )
        return true
      assert(!reminder.includes("replay:harness-bench-"))
      assert(!reminder.includes("harness-bench session="))
      return false
    })
  }
  return Buffer.from(JSON.stringify(body))
}

const relay = async (input, output, url, harness, continuation) => {
  const target = new URL(input.url, url)
  assert.equal(target.origin, new URL(url).origin)
  if (harness === "claude-code" && input.method === "GET" && target.pathname === "/v1/models") {
    output.writeHead(200, { "Content-Type": "application/json" })
    output.end(
      JSON.stringify({
        data: [
          {
            id: models[harness],
            display_name: "Sonnet 4.6",
            type: "model",
            created_at: "2026-01-01T00:00:00Z"
          }
        ],
        has_more: false
      })
    )
    return
  }
  assert.equal(input.method, "POST")
  const raw = await buffer(input)
  const bytes = harness === "claude-code" ? claudeMessages(raw) : raw
  if (continuation?.(bytes, output, models[harness])) return
  const upstream = request(target, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Content-Length": bytes.length }
  })
  const pending = once(upstream, "response")
  upstream.end(bytes)
  const [response] = await pending
  if (response.statusCode !== 200) response.resume()
  assert.equal(response.statusCode, 200, "unexpected model request during replay")
  output.writeHead(200, response.headers)
  if (!response.complete) output.once("close", () => response.destroy())
  response.pipe(output)
}

const agentProxy = async (harness, url, continuation) => {
  assert(Object.hasOwn(models, harness))
  let failure
  const server = createServer((input, output) => {
    void relay(input, output, url, harness, continuation).catch((error) => {
      failure ??= error
      output.writeHead(400)
      output.end()
    })
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return {
    base: "http://127.0.0.1:" + server.address().port + "/v1",
    result() {
      if (failure) throw failure
      return { titles: 0, model: models[harness] }
    },
    close: () => server.close()
  }
}

export { agentEnvironment, agentProxy, claudeMessages }
