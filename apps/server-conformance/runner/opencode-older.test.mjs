import { hasText, modes, say as says, slowly, tool, toolUpdate, until } from "./acp-scripts.mjs"
import { isEnd, scenariosFor } from "./scenarios.mjs"

const base = {
  version: "opencode version v1.99.0",
  hello: {
    agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, delete: {} } }
  },
  session: { modes },
  turns: { "": [says("Hello"), { stop: "end_turn" }] }
}
const { same, say, conversation, play } = scenariosFor("opencode", base, "session-1")

const done = { stop: "end_turn" }

const account = { id: "work", profileKind: "managed", env: { MINE: "yes" }, unsetEnv: ["HIDDEN"] }
const gateway = { name: "codevisor", url: "http://127.0.0.1:1/mcp", bearerToken: "secret" }

same("starts and loads a chat over ACP", {}, async (side) => [
  await side.ask(
    side.agents.createAgentSession("opencode", side.folder, side.sink, account, gateway)
  ),
  await say(side, "hello"),
  await side.ask(side.agents.loadAgentSession("opencode", "session-1", side.folder, side.sink)),
  await side.ask(side.agents.cancel("session-1"))
])

const skillText = (text) =>
  `<skill_content name="tidy">\n# Skill: tidy\n\n${text}\n</skill_content>`

conversation(
  "reports skills it reads",
  {
    turns: {
      "": [
        tool("s1", { title: "skill", rawInput: { name: "tidy" }, status: "pending" }),
        toolUpdate("s1", {
          title: "Loaded skill: tidy",
          status: "completed",
          rawOutput: {
            output: skillText("Tidy up.\nBase directory for this skill: /skills/tidy"),
            metadata: { name: "tidy" }
          }
        }),
        toolUpdate("s2", { rawOutput: { output: skillText("Short"), metadata: { name: "brew" } } }),
        toolUpdate("s3", {
          title: "skill",
          rawInput: { name: "lost" },
          status: "failed",
          rawOutput: { output: "Not found" }
        }),
        toolUpdate("s4", { rawOutput: { output: "<skill_content>", metadata: {} } }),
        done
      ]
    }
  },
  (side) => say(side, "go")
)

const childUpdate = (params) => ({
  notify: "opencode/session/child_update",
  params: { rootSessionId: "session-1", childSessionId: "child-1", ...params }
})
const about = { parentSessionId: "session-1", title: "Look around" }
const meta = {
  _meta: {
    "opencode/child-session": { id: "child-2", parentID: "session-1", title: "Second" },
    other: 1
  }
}

conversation(
  "follows sub-agents over ACP",
  {
    turns: {
      "": slowly([
        tool("a1", {
          title: "task",
          kind: "think",
          rawInput: { description: "Look around", prompt: "Look", subagent_type: "general" }
        }),
        tool("a2", { title: "task", kind: "think", rawInput: {} }),
        childUpdate({ ...about, type: "status", status: "created" }),
        childUpdate({
          ...about,
          type: "update",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Looking" }
          }
        }),
        childUpdate({
          ...about,
          type: "update",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "child-1:t1",
            title: "Look around: read",
            rawInput: { name: "tidy" }
          }
        }),
        childUpdate({ ...about, type: "update", update: { sessionUpdate: "plan", entries: [] } }),
        childUpdate({ ...about, type: "update" }),
        childUpdate({ ...about, type: "other" }),
        childUpdate({ childSessionId: "", type: "status", status: "created" }),
        childUpdate({ ...about, type: "status", status: "running" }),
        childUpdate({ ...about, type: "status", status: "completed" }),
        says("Second looks", meta),
        says("Nobody", { _meta: { "opencode/child-session": { id: "child-3" } } }),
        toolUpdate("a1", {
          status: "completed",
          title: "Look around",
          rawOutput: { output: "Found it", metadata: { sessionId: "child-1" } }
        }),
        done
      ])
    }
  },
  (side) => say(side, "go")
)

const failures = {
  "The usage limit has been reached": { code: -32603, message: "The usage limit has been reached" },
  "a plain error": { code: -32603, message: "Something broke" },
  "a quota error of another kind": {
    code: -32000,
    message: "Quota exceeded. Check your plan and billing details"
  }
}

for (const [name, fail] of Object.entries(failures)) {
  conversation(`ends a turn over ACP with ${name}`, { turns: { "": [{ fail }] } }, (side) =>
    say(side, "go")
  )
}

conversation(
  "stops over ACP",
  { turns: { "": [says("Working"), until("session/cancel"), { stop: "cancelled" }] } },
  async (side) => {
    const said = say(side, "go")
    await side.untilEvent("work starts", hasText("Working"))
    const stopped = await side.ask(side.agents.cancel("session-1"))
    const outcome = await said
    await side.untilEvent("both ends", isEnd, 2)
    return [stopped, outcome]
  }
)

const lists = {
  responses: {
    "session/list": {
      result: { sessions: [{ sessionId: "a", cwd: "$here", title: "One" }] }
    }
  }
}

same("inspects and lists over ACP", lists, async (side) => [
  await side.ask(side.agents.inspectHarness("opencode", side.folder)),
  await side.ask(side.agents.listAgentSessions("opencode")),
  await side.ask(side.agents.probeHarnessAuth("opencode")),
  await side.ask(side.agents.readHarnessUsageLimits("opencode", side.folder))
])

void play("OpenCode before its server")
