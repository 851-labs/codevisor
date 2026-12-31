import { base, call, tool, turn } from "./antigravity-scripts.mjs"
import { scenariosFor } from "./scenarios.mjs"

const { say, conversation, play } = scenariosFor("antigravity", base, "agy-1")

const long = "Find every single place where the settings are read and list them all in a table"

const work = {
  commands: [
    ...call("run_command", { CommandLine: "ls" }, { output: "a\nb\n" }),
    ...call(
      "run_command",
      { command: "false" },
      { error: { message: "exit 1" }, output: "no" },
      "ERROR"
    ),
    ...call("send_command_input", { Command: "", commandLine: "q" }, { output: "" }, "CANCELED"),
    ...call("command_status", { CommandLine: 3, Command: "top" })
  ],
  files: [
    ...call("view_file", { AbsolutePath: "/a.txt" }, { output: "one" }),
    ...call("view_file", { AbsolutePath: "/x/antigravity-cli/mcp/tool.json" }),
    ...call("list_dir", { DirectoryPath: "/src" }),
    ...call("write_to_file", { TargetFile: "/b.txt", CodeContent: "one\ntwo\n" }),
    ...call("write_to_file", { TargetFile: "/b.txt", CodeContent: "x" }, {}, "ERROR"),
    ...call("write_to_file", { CodeContent: "nowhere" }),
    ...call("write_to_file", { TargetFile: "/b.txt" }),
    ...call("replace_file_content", {
      targetFile: "/a.txt",
      targetContent: "one",
      replacementContent: "1\n2"
    }),
    ...call("multi_replace_file_content", {
      TargetFile: "/a.txt",
      ReplacementChunks: [
        { TargetContent: "a", ReplacementContent: "b" },
        { ReplacementContent: "new\n" },
        { TargetContent: "lost" },
        "odd"
      ]
    })
  ],
  others: [
    ...call("grep_search", { Query: "x", SearchPath: "/src" }),
    ...call("find_by_name", { Pattern: "*.ts" }),
    ...call("search_web", { query: "blood" }),
    ...call("read_url_content", { Url: "https://example.com" }),
    ...call("mystery", { toolSummary: "Do it" }),
    ...call("mystery", { toolAction: "Act" }),
    ...call("mystery", {}),
    ...call("mystery", { CommandLine: null, Command: "never" }),
    { step: { step_index: 50, step_type: "tool_call", state: "DONE", tool_name: "browser" } },
    { step: { step_index: 51, step_type: "tool", state: "ACTIVE" } },
    { step: { step_index: 51, step_type: "tool", state: "ACTIVE", tool_info: { name: "named" } } },
    { step: { step_index: 51, step_type: "tool", state: "DONE", tool_info: { name: "named" } } },
    { step: { step_index: 51, step_type: "tool", state: "DONE", tool_info: { name: "named" } } },
    tool(52, "", "stateless")
  ],
  "Codevisor's tools": [
    ...call("call_mcp_tool", { ServerName: "codevisor", ToolName: "execute", Arguments: { a: 1 } }),
    ...call("call_mcp_tool", { ServerName: "codevisor", ToolName: "execute", Arguments: "odd" }),
    ...call("call_mcp_tool", { ServerName: "codevisor" })
  ],
  "sub-agents": [
    ...call("invoke_subagent", { Prompt: "Look around" }, { output: "Found" }),
    ...call("invoke_subagent", { Subagents: [{ Task: long }, { prompt: "Second" }, {}] }),
    ...call("invoke_subagent", { Subagents: [{ Prompt: "x".repeat(80) }] }),
    ...call("invoke_subagent", { Subagents: "odd", Task: "\n First line\nSecond" }),
    ...call("invoke_subagent", {})
  ]
}

for (const [name, moves] of Object.entries(work))
  conversation(`reports ${name}`, { turns: { "": turn(...moves) } }, (side) => say(side, "go"))

void play("Antigravity at work")
