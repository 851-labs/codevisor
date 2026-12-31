import { AgentRuntimeError, type RuntimeEvent } from "@codevisor/agent-runtime"
import { Effect, Fiber } from "effect"
import { describe, expect, it, vi } from "vitest"

import { run, runnerFixture, type FakeHarness, type FakeSession } from "./test-support.js"

const createSession = async (
  fixture: ReturnType<typeof runnerFixture>,
  sink: (event: RuntimeEvent) => Promise<void> | void = () => undefined,
  account?: Parameters<ReturnType<typeof runnerFixture>["runtime"]["createAgentSession"]>[3]
): Promise<string> =>
  run(fixture.runtime.createAgentSession("claude-code", "/work", fixture.routed(sink), account))

const payloads = (events: ReadonlyArray<RuntimeEvent>): ReadonlyArray<unknown> =>
  events.map((event) => event.payload)

describe("agent harnesses in the runner", () => {
  it("keeps a turn going while the server is slow, and deletes events only once saved", async () => {
    const harness: FakeHarness = {
      prompt: async ({ emit }) => {
        await emit("one")
        await emit("two")
        return "end_turn"
      }
    }
    const fixture = runnerFixture(harness)
    const received: RuntimeEvent[] = []
    const firstArrived = Promise.withResolvers<void>()
    const releaseFirst = Promise.withResolvers<void>()
    const sessionId = await createSession(fixture, (event) => {
      received.push(event)
      if (received.length > 1) return undefined

      firstArrived.resolve()
      return releaseFirst.promise
    })

    await expect(run(fixture.runtime.prompt(sessionId, "go"))).resolves.toEqual({
      stopReason: "end_turn"
    })
    await firstArrived.promise
    expect(payloads(received)).toEqual([{ title: "one" }])
    expect(
      payloads(
        fixture
          .journal()
          .read(0, 10)
          .map((record) => record.event)
      )
    ).toEqual([{ title: "one" }, { title: "two" }])

    releaseFirst.resolve()
    await vi.waitFor(() => expect(fixture.journal().confirmed()).toBe(2))
    expect(payloads(received)).toEqual([{ title: "one" }, { title: "two" }])
    expect(fixture.journal().read(0, 10)).toEqual([])
  })

  it("runs the server's account hooks and launch environment for the harness", async () => {
    const sessions: FakeSession[] = []
    const harness: FakeHarness = {
      created: (session) => sessions.push(session),
      prompt: async ({ account }) => {
        await account?.beforeTurn?.()
        const token = await account?.oauth?.token("stale")
        return token?.accessToken ?? "none"
      }
    }
    const fixture = runnerFixture(harness, (env) => ({ ...env, DISPLAY: ":7" }))
    const hooks: string[] = []
    const sessionId = await createSession(fixture, undefined, {
      id: "account-1",
      profileKind: "managed",
      env: { CODEX_HOME: "/profiles/a" },
      beforeTurn: () => {
        hooks.push("beforeTurn")
        return Promise.resolve()
      },
      oauth: {
        token: (rejected) => {
          hooks.push(`token after ${String(rejected)}`)
          return Promise.resolve({ accessToken: "fresh" })
        }
      }
    })

    await expect(run(fixture.runtime.prompt(sessionId, "go"))).resolves.toEqual({
      stopReason: "fresh"
    })
    expect(hooks).toEqual(["beforeTurn", "token after stale"])
    expect(sessions[0]?.env.DISPLAY).toBe(":7")
    expect(sessions[0]?.account).toMatchObject({
      id: "account-1",
      env: { CODEX_HOME: "/profiles/a" }
    })
  })

  it("fails the harness's account call when the server's hook fails", async () => {
    const fixture = runnerFixture({
      prompt: async ({ account }) => {
        await account?.oauth?.token()
        return "end_turn"
      }
    })
    const sessionId = await createSession(fixture, undefined, {
      id: "account-1",
      profileKind: "managed",
      oauth: { token: () => Promise.reject(new Error("Sign in to Codex again")) }
    })

    await expect(run(Effect.flip(fixture.runtime.prompt(sessionId, "go")))).resolves.toMatchObject({
      message: expect.stringContaining("Sign in to Codex again")
    })
  })

  it("keeps a prompt attachment's inline bytes", async () => {
    let inline: Buffer | undefined
    const fixture = runnerFixture({
      prompt: ({ input }) => {
        inline = input.attachments?.[0]?.inline?.data
        return Promise.resolve("end_turn")
      }
    })
    const sessionId = await createSession(fixture)
    const bytes = Buffer.from([0, 255, 16, 32])

    await run(
      fixture.runtime.prompt(sessionId, {
        text: "look",
        attachments: [
          {
            name: "a.png",
            mimeType: "image/png",
            kind: "image",
            sizeBytes: 4,
            path: "/tmp/a.png",
            inline: { mimeType: "image/png", data: bytes }
          }
        ]
      })
    )

    expect(inline?.equals(bytes)).toBe(true)
  })

  it("fails with the harness's runtime error", async () => {
    const fixture = runnerFixture({
      prompt: () =>
        Promise.reject(
          new AgentRuntimeError({ operation: "prompt", message: "Sign in", authRequired: true })
        )
    })
    const sessionId = await createSession(fixture)

    const failure = await run(Effect.flip(fixture.runtime.prompt(sessionId, "go")))

    expect(failure).toBeInstanceOf(AgentRuntimeError)
    expect(failure).toMatchObject({ operation: "prompt", message: "Sign in", authRequired: true })
  })

  it("lists the sessions the runner has loaded", async () => {
    const fixture = runnerFixture({ prompt: () => Promise.resolve("end_turn") })

    const sessionId = await createSession(fixture)
    expect(fixture.runtime.loadedAgentSessionIds()).toEqual([sessionId])

    await run(fixture.runtime.closeAgentSession(sessionId))
    expect(fixture.runtime.loadedAgentSessionIds()).toEqual([])
  })

  it("stops the runner's work when the server interrupts a request", async () => {
    const aborted = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    const fixture = runnerFixture({
      prompt: ({ signal }) => {
        signal.addEventListener("abort", () => aborted.resolve())
        started.resolve()
        return aborted.promise.then(() => "cancelled")
      }
    })
    const sessionId = await createSession(fixture)

    const turn = Effect.runFork(fixture.runtime.prompt(sessionId, "go"))
    await started.promise
    await Effect.runPromise(Fiber.interrupt(turn))

    await expect(aborted.promise).resolves.toBeUndefined()
  })

  it("fails what a stopped runner owed and starts a new runner for the next request", async () => {
    const started = Promise.withResolvers<void>()
    const fixture = runnerFixture({
      prompt: () => {
        started.resolve()
        return new Promise<string>(() => undefined)
      }
    })
    const sessionId = await createSession(fixture)
    const turn = run(Effect.flip(fixture.runtime.prompt(sessionId, "go")))
    await started.promise

    fixture.runners[0]?.stop()

    await expect(turn).resolves.toMatchObject({ message: "The runner stopped before it answered" })
    expect(fixture.runtime.loadedAgentSessionIds()).toEqual([])
    await expect(run(fixture.runtime.discoverHarnesses)).resolves.not.toHaveLength(0)
    expect(fixture.runners).toHaveLength(2)
  })

  it("stays stopped while files are moved, then starts a new runner", async () => {
    const fixture = runnerFixture({ prompt: () => Promise.resolve("done") })
    await createSession(fixture)

    const duringWork = await fixture.runner.whileStopped(() =>
      run(Effect.flip(fixture.runtime.discoverHarnesses))
    )

    expect(duringWork.message).toContain("moving your files")
    expect(fixture.runners).toHaveLength(2)
    await expect(run(fixture.runtime.discoverHarnesses)).resolves.not.toHaveLength(0)
  })
})
