import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { makeAcpProvider, makeStdioAcpConnectorWithOptions } from "@codevisor/adapter-acp"
import { makeClaudeProvider } from "@codevisor/adapter-claude"
import { kitAcpWire, kitClaudeQuery } from "@codevisor/adapter-harness-kit"
import { makeAgentRuntime, type RuntimeEvent } from "@codevisor/agent-runtime"
import { Effect } from "effect"
import { describe, expect, it, vi } from "vitest"

const fixture = (protocol: string) =>
  fileURLToPath(new URL("../bench/fixtures/" + protocol + ".mjs", import.meta.url))
const run = Effect.runPromise

const events = () => {
  const question = Promise.withResolvers<string>()
  const chunk = Promise.withResolvers<string>()
  const history: RuntimeEvent[] = []
  const emit = async (event: RuntimeEvent) => {
    history.push(event)
    const { payload } = event
    if (!payload || typeof payload !== "object" || !("sessionUpdate" in payload)) return
    if (
      payload.sessionUpdate === "question" &&
      "questionId" in payload &&
      typeof payload.questionId === "string"
    )
      question.resolve(payload.questionId)
    if (payload.sessionUpdate !== "agent_message_chunk" || !("content" in payload)) return
    const content = payload.content
    if (
      content &&
      typeof content === "object" &&
      "text" in content &&
      typeof content.text === "string"
    )
      chunk.resolve(content.text)
  }
  return { emit, question: question.promise, chunk: chunk.promise, history }
}

describe.each(["regular", "kit"])("native controls via %s", (variant) => {
  const wire = variant === "kit" ? { wire: kitAcpWire } : {}
  const launch = {
    args: [fixture("acp")],
    command: process.execPath,
    cwd: tmpdir(),
    env: {},
    harnessId: "fixture"
  }
  it("negotiates ACP auth, MCP, configuration and permission replies", async ({
    onTestFinished
  }) => {
    const log = events()
    const connector = makeStdioAcpConnectorWithOptions({
      ...wire,
      authenticationMethod: () => "test-key"
    })
    const connection = await run(connector.connect(launch, log.emit))
    onTestFinished(() => run(connection.close))
    expect(connection.agentInfo).toMatchObject({ name: "fixture", version: "1.0.0" })
    expect(connection.canLoadSession).toBe(true)
    const metadata = await run(
      connection.createSession(
        launch.cwd,
        { url: "http://127.0.0.1:1/mcp", name: "tools", bearerToken: "fixture" },
        0
      )
    )
    expect(metadata.sessionId).toBe("primary")
    expect(metadata.configOptions).toContainEqual(
      expect.objectContaining({ id: "model", currentValue: "small" })
    )
    const updated = await run(connection.setConfigOption(metadata.sessionId, "model", "large"))
    expect(updated).toContainEqual(expect.objectContaining({ id: "model", currentValue: "large" }))
    const prompt = run(connection.prompt("primary", "ask"))
    const question = await Promise.race([
      log.question,
      prompt.then(() => {
        throw new Error("missing question")
      })
    ])
    await run(
      connection.answerQuestion!("primary", question, {
        outcome: "answered",
        answers: { permission: { answers: ["Deny"] } }
      })
    )
    expect(await prompt).toMatchObject({ stopReason: "end_turn" })
    expect(await log.chunk).toBe("selected no ✓")
  })

  it("can cancel an ACP prompt after loading an existing chat", async ({ onTestFinished }) => {
    const log = events()
    const connector = makeStdioAcpConnectorWithOptions({
      ...wire,
      authenticationMethod: () => "test-key"
    })
    const connection = await run(connector.connect(launch, log.emit))
    onTestFinished(() => run(connection.close))
    await run(connection.loadSession("primary", launch.cwd, undefined, 0))
    const prompt = run(connection.prompt("primary", "hold"))
    expect(await Promise.race([log.chunk, prompt])).toBe("before cancel")
    await run(connection.cancel("primary"))
    expect(await prompt).toMatchObject({ stopReason: "cancelled" })
  })

  it("ends the original ACP turn once when its worker exits and reopens the same chat", async ({
    onTestFinished
  }) => {
    const connector = makeStdioAcpConnectorWithOptions({ ...wire })
    const runtime = makeAgentRuntime({
      env: {},
      locateExecutable: () => process.execPath,
      providerFactories: [
        (env) =>
          makeAcpProvider(env, {
            connector: { connect: (_, emit) => connector.connect(launch, emit) }
          })
      ]
    })
    const id = "primary"
    const first = events()
    await run(runtime.loadAgentSession("gemini", id, launch.cwd, first.emit))
    onTestFinished(() => run(runtime.closeAgentSession(id)))
    const failed = await run(runtime.prompt(id, "crash"))
    expect(failed).toMatchObject({ stopKind: "harnessFailed", stopReason: "end_turn" })
    expect(await first.chunk).toBe("before exit")
    const turns = first.history.flatMap(({ payload }) =>
      payload && typeof payload === "object" && "turnState" in payload && "turnId" in payload
        ? [payload]
        : []
    )
    expect(turns).toHaveLength(2)
    expect(turns[0]).toMatchObject({ turnId: expect.any(String), turnState: "started" })
    expect(turns[1]).toMatchObject({
      turnId: turns[0]!.turnId,
      turnState: "ended",
      stopKind: "harnessFailed"
    })

    const next = events()
    await run(runtime.loadAgentSession("gemini", id, launch.cwd, next.emit))
    const prompt = run(runtime.prompt(id, "hold"))
    expect(await Promise.race([next.chunk, prompt])).toBe("before cancel")
    await run(runtime.cancel(id))
    await expect(prompt).resolves.toMatchObject({ stopReason: "cancelled" })
  })

  it("rejects an unavailable ACP auth method", async () => {
    const connector = makeStdioAcpConnectorWithOptions({
      ...wire,
      authenticationMethod: () => "other"
    })
    await expect(run(connector.connect(launch, events().emit))).rejects.toMatchObject({
      operation: "connect"
    })
  })

  it("preserves Claude permissions, queued steer withdrawal, hooks and session identity across a restart", async ({
    onTestFinished
  }) => {
    const warnings = vi.spyOn(process, "emitWarning").mockImplementation(() => {})
    onTestFinished(() => warnings.mockRestore())
    const cwd = await mkdtemp(join(tmpdir(), "claude-transport-test-"))
    const env = { HOME: cwd, CLAUDE_CONFIG_DIR: cwd, PATH: process.env.PATH }
    const runtime = makeAgentRuntime({
      env,
      locateExecutable: () => fixture("claude"),
      providerFactories: [
        (environment) =>
          makeClaudeProvider(environment, {
            checkVersion: async () => "2.1.351",
            ...(variant === "kit" ? { openQuery: kitClaudeQuery } : {}),
            getSessionInfo: async () => undefined,
            fetch: async () => Response.json({ data: [] })
          })
      ]
    })
    onTestFinished(async () => {
      for (const key of runtime.loadedAgentSessionIds()) await run(runtime.closeAgentSession(key))
      await rm(cwd, { recursive: true, force: true })
    })
    const first = events()
    const id = await run(runtime.createAgentSession("claude-code", cwd, first.emit))
    const send = async (log: ReturnType<typeof events>) => {
      if (log === first) await run(runtime.setMode(id, "default"))
      const prompt = run(runtime.prompt(id, "hello"))
      if (log === first) {
        const question = await Promise.race([
          log.question,
          prompt.then(() => {
            throw new Error("expected a permission question")
          })
        ])
        await expect(run(runtime.steer!(id, "ignore this", "s1"))).resolves.toBe(true)
        await expect(run(runtime.withdrawSteer!(id, "s1"))).resolves.toBe(true)
        await run(
          runtime.answerQuestion(id, question, {
            outcome: "answered",
            answers: { approval: { answers: ["Deny"] } }
          })
        )
      }
      const result = await prompt
      expect(result).toMatchObject({ stopReason: "end_turn" })
      const [pid, tag] = (await log.chunk).split(" ")
      expect(Number(pid)).toBeGreaterThan(0)
      await run(runtime.closeAgentSession(id))
      if (variant === "kit") expect(() => process.kill(Number(pid), 0)).toThrow(/ESRCH/)
      return { pid, tag }
    }
    const original = await send(first)
    expect(original.tag).toBe("new")
    const next = events()
    await run(runtime.loadAgentSession("claude-code", id, cwd, next.emit))
    const resumed = await send(next)
    expect(resumed.pid).not.toBe(original.pid)
    expect(resumed.tag).toBe(id)
    const permissionWarning = [
      expect.stringContaining("bypassPermissions"),
      { code: "CLAUDE_SDK_CAN_USE_TOOL_SHADOWED" }
    ]
    expect(warnings.mock.calls).toEqual([permissionWarning, permissionWarning])
  })
})
