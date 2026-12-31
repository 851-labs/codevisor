import * as fs from "node:fs"
import { join } from "node:path"

import {
  assistant,
  began,
  idle,
  init,
  prose,
  result,
  state,
  stopped,
  stream,
  system,
  text,
  thought,
  toolResult,
  toolUse
} from "./claude-scripts.mjs"
import { scenariosFor } from "./scenarios.mjs"

const { conversation, say, play } = scenariosFor("claude-code", {})

const turn = (...moves) => ({
  turns: { "": [init(), state("running"), ...moves, result(), ...idle] }
})
const works = (name, ...moves) =>
  conversation(name, turn(...moves), async (side) => [await say(side, "Go")])

const starting = (id, name, parent = null) =>
  stream(
    {
      type: "content_block_start",
      index: 1,
      content_block: { type: "tool_use", id, name, input: {} }
    },
    parent
  )
const typing = (partial) =>
  stream({
    type: "content_block_delta",
    index: 1,
    delta: { type: "input_json_delta", partial_json: partial }
  })
const blockEnd = stream({ type: "content_block_stop", index: 1 })
const uses = (id, name, input, more = {}) =>
  assistant([toolUse(id, name, input)], { stop_reason: "tool_use", ...more })
const tool = (id, name, input, outcome, more = {}, outer = {}) => [
  began(`msg_${id}`),
  starting(id, name),
  typing(JSON.stringify(input)),
  blockEnd,
  uses(id, name, input, { id: `msg_${id}` }),
  stopped("tool_use"),
  toolResult(id, outcome, more, outer)
]
const ending = [
  began("msg_9"),
  text("Done"),
  stopped(),
  assistant([prose("Done")], { id: "msg_9" })
]

works(
  "thinks, comments and uses the shell",
  began(),
  stream({ type: "content_block_start", index: 0, content_block: { type: "thinking" } }),
  thought("Hmm"),
  text("Let me look."),
  starting("t1", "Bash"),
  typing('{"command":"ls -la",'),
  typing('"description":"List files"}'),
  blockEnd,
  uses("t1", "Bash", { command: "ls -la", description: "List files" }),
  stopped("tool_use"),
  toolResult("t1", "a\nb"),
  ...tool("t2", "Bash", { command: "false" }, "Exit code 1", { is_error: true }),
  ...ending
)

works(
  "names every kind of tool",
  ...tool("t1", "Read", { file_path: "/tmp/a/b.txt" }, "text"),
  ...tool("t2", "Grep", { pattern: "needle", path: "src" }, "text"),
  ...tool("t3", "Glob", { pattern: "*.ts" }, "text"),
  ...tool("t4", "WebFetch", { url: "https://example.com/a", prompt: "x" }, "text"),
  ...tool("t5", "WebSearch", { query: "blood lang" }, [
    {
      type: "text",
      text: 'Links: [{"title":"One","url":"https://one.example"},{"title":"Two","url":"https://two.example"}]\n\nDone'
    }
  ]),
  ...tool("t6", "mcp__linear__list_issues", { team: "x" }, [{ type: "text", text: "none" }]),
  ...tool("t7", "NotebookEdit", { notebook_path: "/tmp/n.ipynb" }, "ok"),
  ...tool("t8", "Mystery", {}, "ok"),
  ...tool("t9", "Bash", {}, "ok"),
  ...ending
)

const edits = (folder) => ({
  Edit: { file_path: join(folder, "old.txt"), old_string: "one\ntwo", new_string: "one\n2\nthree" },
  Write: { file_path: join(folder, "old.txt"), content: "all\nnew\n" },
  MultiEdit: {
    file_path: join(folder, "old.txt"),
    edits: [
      { old_string: "a", new_string: "b\nc" },
      { old_string: "d\ne", new_string: "" }
    ]
  }
})

for (const name of ["Edit", "Write", "MultiEdit"]) {
  const input = edits("/tmp/claude-conformance")[name]
  const json = JSON.stringify(input)
  conversation(
    `counts the lines of ${name}`,
    turn(
      began(),
      starting("t1", name),
      typing(json.slice(0, 60)),
      { wait: 300 },
      typing(json.slice(60)),
      blockEnd,
      uses("t1", name, input),
      {
        ask: {
          subtype: "hook_callback",
          callback_id: "hook_1",
          input: {
            hook_event_name: "PostToolUse",
            tool_name: name,
            tool_use_id: "t1",
            tool_input: input,
            tool_response: {
              filePath: input.file_path,
              structuredPatch: [
                {
                  oldStart: 1,
                  oldLines: 2,
                  newStart: 1,
                  newLines: 3,
                  lines: [" one", "-two", "+2", "+three"]
                }
              ]
            }
          }
        }
      },
      { until: "answer" },
      toolResult("t1", "The file was updated"),
      ...ending
    ),
    async (side) => {
      fs.mkdirSync("/tmp/claude-conformance", { recursive: true })
      fs.writeFileSync("/tmp/claude-conformance/old.txt", "one\ntwo\n")
      return [await say(side, "Edit")]
    }
  )
}

let hooks = 0
const hook = (id, input) => {
  hooks += 1
  return { ask: { subtype: "hook_callback", callback_id: id, input }, id: `hook-${hooks}` }
}

works(
  "keeps a plan",
  ...tool("t1", "TodoWrite", {
    todos: [
      { content: "One", status: "completed", activeForm: "Doing one" },
      { content: "Two", status: "in_progress", activeForm: "Doing two" },
      { content: "Three", status: "pending" }
    ]
  }),
  ...tool(
    "t2",
    "TaskCreate",
    { subject: "Write it", description: "All of it", activeForm: "Writing" },
    "Task #1 created successfully: Write it"
  ),
  hook("hook_3", { hook_event_name: "TaskCreated", task_id: "1", task_subject: "Write it" }),
  hook("hook_3", {
    hook_event_name: "TaskCreated",
    task_id: "2",
    task_subject: "Test it",
    task_description: "Well"
  }),
  ...tool("t3", "TaskUpdate", { taskId: "1", status: "in_progress" }, "Updated"),
  ...tool("t4", "TaskUpdate", { taskId: "9", status: "completed" }, "No such task", {
    is_error: true
  }),
  ...tool("t5", "TaskList", {}, "Tasks"),
  hook("hook_4", { hook_event_name: "TaskCompleted", task_id: "1" }),
  hook("hook_4", { hook_event_name: "TaskCompleted", task_id: "1" }),
  ...tool("t6", "TaskUpdate", { taskId: "2", status: "deleted" }, "Deleted"),
  ...ending
)

const child = "t1"

works(
  "follows a sub-agent",
  began(),
  starting("t1", "Agent"),
  uses("t1", "Agent", { description: "Look around", prompt: "Look", subagent_type: "Explore" }),
  system("task_started", {
    task_id: "agent-1",
    tool_use_id: "t1",
    description: "Look around",
    subagent_type: "Explore",
    task_type: "local_agent"
  }),
  began("msg_child", child),
  stream({ type: "content_block_start", index: 0, content_block: { type: "thinking" } }, child),
  thought("Deep", child),
  text("Looking", child),
  assistant([prose("Looking")], { id: "msg_child" }, { parent_tool_use_id: child }),
  assistant(
    [prose("Unstreamed"), toolUse("t2", "Read", { file_path: "/tmp/x" })],
    { id: "msg_child_2" },
    { parent_tool_use_id: child }
  ),
  toolResult("t2", "x", {}, { parent_tool_use_id: child }),
  toolResult(
    "t1",
    [{ type: "text", text: "Report" }],
    {},
    {
      tool_use_result: {
        status: "completed",
        agentId: "agent-1",
        content: [{ type: "text", text: "Report" }]
      }
    }
  ),
  system("task_notification", { task_id: "agent-1", status: "completed", summary: "Looked" }),
  ...ending
)

works(
  "uses skills",
  ...tool("t1", "Skill", { skill: "review", args: "x" }, "Launching skill: review"),
  {
    say: {
      type: "user",
      isSynthetic: true,
      parent_tool_use_id: null,
      message: {
        role: "user",
        content: [
          {
            type: "text",
            text: "Base directory for this skill: /tmp/skills/review\n\nReview it.\n"
          }
        ]
      }
    }
  },
  ...tool("t2", "Skill", { skill: "missing" }, "No such skill", { is_error: true }),
  ...tool("t3", "Skill", { skill: "team:tidy" }, "Launching skill: team:tidy"),
  ...ending
)

works(
  "squeezes its memory",
  system("status", { status: "compacting" }),
  system("status", { status: null, compact_result: "success" }),
  system("status", { status: "compacting" }),
  system("status", { status: null, compact_result: "failed" }),
  system("status", { status: null }),
  system("status", { status: null, compact_result: "success" }),
  ...ending
)

works(
  "answers without streaming",
  assistant([prose("One"), prose("Two")], { id: "msg_1", stop_reason: "tool_use" }),
  assistant([prose("Three")], { id: "msg_2", stop_reason: null }),
  assistant([prose("Four")], { id: "msg_3" })
)

works(
  "leaves tools open",
  began(),
  starting("t1", "Bash"),
  uses("t1", "Bash", { command: "sleep 5" }),
  starting("t2", "Read"),
  starting("t3", "TodoWrite")
)

works(
  "reports limits and retries",
  {
    say: {
      type: "rate_limit_event",
      rate_limit_info: {
        status: "allowed",
        rateLimitType: "five_hour",
        utilization: 0.42,
        resetsAt: 1900000000
      }
    }
  },
  {
    say: {
      type: "rate_limit_event",
      rate_limit_info: { status: "allowed", rateLimitType: "moon" }
    }
  },
  system("api_retry", { attempt: 1, max_retries: 10, error_status: 529, error: "overloaded" }),
  system("api_retry", { attempt: 2, max_retries: 10, error_status: 429, error: "rate_limit" }),
  system("api_retry", { attempt: 0, max_retries: 0, error_status: 503, error: "server_error" }),
  system("api_retry", { attempt: 3, max_retries: 10, error_status: null, error: "unknown" }),
  ...ending
)

works(
  "adopts another model and effort",
  init({ model: "claude-sonnet-5", fast_mode_state: "on" }),
  hook("hook_0", { hook_event_name: "PreToolUse", effort: { level: "low" } }),
  hook("hook_2", { hook_event_name: "Stop", effort: { level: "high" }, agent_id: "x" }),
  system("model_refusal_fallback", {
    original_model: "claude-sonnet-5",
    fallback_model: "claude-opus-5",
    api_refusal_category: "cyber"
  }),
  system("commands_changed", {
    commands: [
      { name: "review", description: "Reviews (project)" },
      { name: "tidy", description: "Tidies (user)" },
      { name: "help", description: "Help" },
      { name: "team:x", description: "Team" }
    ]
  }),
  ...ending
)

void play("Claude at work")
