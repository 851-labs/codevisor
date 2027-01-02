import {
  base,
  begun,
  completes,
  ends,
  says,
  starts,
  tell,
  turn,
  updates,
  untilSaid
} from "./muse-scripts.mjs"
import { scenariosFor } from "./scenarios.mjs"

const { say, conversation, play } = scenariosFor("muse-code", base, "muse-1")

const call = (id, tool, args, more = {}) => {
  const about = { tool, args: typeof args === "string" ? args : JSON.stringify(args) }
  return [starts("toolCall", id, about), completes("toolCall", id, { ...about, ...more })]
}

const tools = {
  commands: [
    starts("toolCall", "t1", { tool: "bash", args: '{"command":"ls"}' }),
    tell("item/delta", { itemId: "t1", field: "output", delta: "a\n" }),
    tell("item/delta", { itemId: "t1", field: "output", delta: "b\n" }),
    updates("toolCall", "t1", { tool: "bash", args: '{"command":"ls"}' }),
    completes("toolCall", "t1", {
      tool: "bash",
      args: '{"command":"ls"}',
      visibleOutput: '{"output":"a\\nb\\n","exit_code":0}'
    }),
    ...call(
      "t2",
      "bash",
      { description: "Fail", command: "false" },
      {
        status: "failed",
        visibleOutput: '{"output":"no","exit_code":1}'
      }
    ),
    ...call("t3", "monitor", {}, { visibleOutput: "{broken" }),
    ...call("t4", "bash_input", {}, { visibleOutput: "plain" }),
    ...call("t5", "bash", {}, { status: "cancelled", failureReason: "Denied" })
  ],
  files: [
    ...call("t1", "read_file", { path: "/a.txt" }, { visibleOutput: "one" }),
    ...call("t2", "write_file", { path: "/b.txt", content: "one\ntwo\n" }),
    ...call("t3", "edit_file", { path: "/a.txt", find: "one", replace: "1\n2" }),
    ...call(
      "t4",
      "edit_file",
      { path: "/a.txt", find: "one", replace: "one" },
      {
        patchSummary: { files: 1, added: 3, removed: 2 }
      }
    ),
    ...call("t5", "edit_file", { path: "/a.txt" }, { patchSummary: { added: 1 } }),
    ...call("t6", "write_file", { content: "nowhere" }),
    ...call("t7", "write_file", { path: "/c.txt", content: "x" }, { status: "failed" }),
    ...call("t8", "add_memory", { path: "/m" }, { patchSummary: { added: 1, removed: 0 } }),
    starts("toolCall", "t9", { tool: "write_file", args: '{"path":"/d.txt","content":"x"}' }),
    updates("toolCall", "t9", { tool: "write_file", args: '{"path":"/d.txt","content":"x\\ny"}' }),
    completes("toolCall", "t9", { tool: "write_file", args: '{"path":"/d.txt","content":"x\\ny"}' })
  ],
  others: [
    ...call("t1", "search", { pattern: "x" }),
    ...call("t2", "web_fetch", { url: "https://example.com" }),
    ...call("t3", "web_search", { query: "blood" }),
    ...call("t4", "mcp__codevisor__browser", { description: "Browse" }),
    ...call("t5", "mystery", "not json"),
    ...call("t6", "read_skill", "[1]"),
    ...call("t7", "write_todos", {}),
    ...call("t8", "request_user_input", {}),
    ...call("t9", "subagent_wait", {}),
    tell("item/delta", { itemId: "t9", field: "output", delta: "hidden" }),
    completes("toolCall", "t10"),
    starts("webSearch", "w1", { query: "blood" }),
    updates("webSearch", "w1", { query: "blood" }),
    completes("webSearch", "w1", { url: "https://example.com" }),
    completes("webSearch", "w2"),
    completes("skillRead", "s1", { selector: "tidy" }),
    completes("skillRead", "s2", { status: "failed" }),
    starts("compaction", "c1"),
    updates("compaction", "c1"),
    completes("compaction", "c1"),
    completes("compaction", "c2", { status: "failed" })
  ]
}

for (const [name, moves] of Object.entries(tools)) {
  conversation(`reports ${name}`, { turns: { "": turn(...moves) } }, (side) => say(side, "go"))
}

const agent = (more = {}) => ({
  subagentId: "a",
  agentPath: "/root/1/explorer",
  objective: "Look around",
  turnId: "$command",
  ...more
})
const long = "Find every single place where the settings are read and list them all in a table"

conversation(
  "reports sub-agents",
  {
    turns: {
      "": turn(
        starts("subagent", "a1", agent()),
        updates("subagent", "a1", agent()),
        updates(
          "subagent",
          "a1",
          agent({ controlStatus: "resultReady", result: { text: "Found" } })
        ),
        updates("subagent", "a1", agent({ controlStatus: "closed" })),
        updates("subagent", "a1", agent()),
        completes("subagent", "a1", agent({ result: { summary: "Done" } })),
        completes("subagent", "a2", {
          objective: long,
          role: "scout",
          failureReason: "Lost",
          status: "failed"
        }),
        completes("subagent", "a3", { subagentId: "c", role: "scout" }),
        completes("subagent", "a4", { objective: "x".repeat(80) }),
        completes("subagent", "a5", { agentPath: "/root", objective: "  \n" }),
        ...call(
          "m1",
          "subagent_send_message",
          { subagent_id: "a", message: "Hurry" },
          {
            turnId: "$command"
          }
        ),
        ...call(
          "m2",
          "subagent_followup_task",
          { agent_path: "/other/explorer", task: "More" },
          {
            visibleOutput: '{"status":"rejected","reason":"busy"}'
          }
        ),
        ...call(
          "m3",
          "subagent_send_message",
          { agent_path: "/root/1/explorer" },
          {
            visibleOutput: '{"status":"rejected"}'
          }
        ),
        ...call("m4", "subagent_send_message", { subagent_id: "nobody" }),
        tell("item/delta", { itemId: "m1", field: "output", delta: "sent" })
      )
    }
  },
  (side) => say(side, "go")
)

conversation(
  "reopens a sub-agent the user came back to",
  {
    turns: {
      first: turn(
        starts("subagent", "a1", agent({ turnId: "one" })),
        completes("subagent", "a1", agent({ turnId: "one", result: { text: "Found" } }))
      ),
      second: turn(
        starts("toolCall", "m1", {
          tool: "subagent_send_message",
          args: '{"subagent_id":"a","objective":"Again"}',
          turnId: "two"
        }),
        updates("subagent", "a1", agent({ turnId: "one" })),
        completes("subagent", "a1", agent({ turnId: "one", result: { text: "Found more" } })),
        updates("subagent", "a1", agent({ turnId: "one" }))
      )
    }
  },
  async (side) => [await say(side, "first"), await say(side, "second")]
)

const entry = (move, viewCursor) => ({
  method: move.notify,
  params: { ...move.params, ...(viewCursor === undefined ? {} : { viewCursor }) }
})
const page = (moves, nextCursor) => ({
  result: { events: moves.map((move, at) => entry(move, `v${at + 1}`)), nextCursor }
})
const looksAt = (id) => ({ until: `view/page ${id}` })
const following = (id, more = {}) => agent({ childSessionId: id, ...more })

const later = { before: [{ wait: 200 }] }

const pages = {
  "view/page child-1": [
    {
      ...later,
      ...page(
        [
          says("Looking", "c1"),
          starts("toolCall", "ct1", { tool: "bash", args: '{"command":"ls"}' }),
          completes("compaction", "cc1")
        ],
        "next"
      )
    },
    page([
      completes("toolCall", "ct1", { tool: "bash", args: '{"command":"ls"}', visibleOutput: "a" }),
      completes("subagent", "deep", {
        subagentId: "d",
        objective: "Dig",
        childSessionId: "child-2"
      }),
      tell("odd/event"),
      tell("item/completed", { item: 3 })
    ]),
    page([])
  ],
  "view/page child-2": page([says("Digging", "d1")])
}

conversation(
  "shows what a finished sub-agent did",
  {
    responses: pages,
    turns: {
      "": [
        begun,
        starts("subagent", "a1", following("child-1")),
        looksAt("child-1"),
        completes("subagent", "a1", following("child-1", { result: { text: "Found" } })),
        looksAt("child-2"),
        { wait: 100 },
        ends()
      ]
    }
  },
  async (side) => {
    const said = await say(side, "go")
    await untilSaid(side, "Digging")
    return said
  }
)

conversation(
  "waits for sub-agents before it ends",
  {
    responses: {
      "view/page child-1": [
        { ...later, ...page([says("Almost", "c1")], "next") },
        page([says("There", "c2")])
      ]
    },
    turns: { "": [begun, starts("subagent", "a1", following("child-1")), { wait: 30 }, ends()] }
  },
  (side) => say(side, "go")
)

conversation(
  "keeps looking at a working sub-agent",
  {
    responses: {
      "view/page child-1": [page([says("First", "c1")]), page([says("Second", "c1")]), page([])]
    },
    turns: {
      "": [
        begun,
        starts("subagent", "a1", following("child-1")),
        looksAt("child-1"),
        looksAt("child-1"),
        looksAt("child-1"),
        completes("subagent", "a1", following("child-1")),
        { wait: 100 },
        ends()
      ]
    }
  },
  (side) => say(side, "go")
)

conversation(
  "gives up on a sub-agent it can't look at",
  {
    responses: { "view/page child-1": { error: { code: 1, message: "Gone" } } },
    turns: { "": [begun, starts("subagent", "a1", following("child-1")), { wait: 30 }, ends()] }
  },
  async (side) => [await say(side, "go"), await say(side, "again")]
)

void play("Muse at work")
