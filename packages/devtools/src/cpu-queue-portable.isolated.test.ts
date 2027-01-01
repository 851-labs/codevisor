import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, test, vi } from "vitest"

import { queueThisScript, runHeavy, takeCores } from "./cpu-queue.ts"

const { held, started } = vi.hoisted(() => ({
  held: new Map<number, string>(),
  started: new Map<number, string>()
}))

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>()
  return {
    ...fs,
    openSync(path: string) {
      if ([...held.values()].includes(path)) {
        throw Object.assign(new Error("Already held"), { code: "EAGAIN" })
      }
      const file = fs.openSync(path, fs.constants.O_RDWR | fs.constants.O_CREAT, 0o600)
      held.set(file, path)
      return file
    },
    closeSync(file: number) {
      held.delete(file)
      fs.closeSync(file)
    }
  }
})

vi.mock("node:child_process", async (original) => {
  const children = await original<typeof import("node:child_process")>()
  return {
    ...children,
    execFileSync(program: string, args: string[]) {
      assert.equal(program, "/bin/ps")
      const time = started.get(Number(args.at(-1)))
      if (!time) throw new Error("Process exited")
      return time
    }
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
  started.clear()
  assert.equal(held.size, 0)
})

test("a nested build respects its own limit and inherits older slot markers", async () => {
  const environment = { CODEVISOR_BUILD_CORES: "6" }
  await queueThisScript({ environment })
  const grant = await takeCores({ environment, wanted: 3 })
  assert.equal(grant.cores, 3)
  assert.equal(grant.environment.BLOOD_JOBS, "3")
  grant.usedBy(process.pid)
  grant.release()
  grant.release()
  const legacy = await takeCores({ environment: { CODEVISOR_BUILD_SLOT: "1" }, wanted: 9 })
  assert.equal(legacy.cores, 4)
  legacy.release()
})

test("CI returns the tool exit code and reports a missing program", async () => {
  const options = { environment: { CI: "true" } }
  await queueThisScript(options)
  assert.equal(await runHeavy(process.execPath, ["-e", "process.exit(17)"], options), 17)
  await assert.rejects(runHeavy(join(tmpdir(), "nonexistent-codevisor-build-tool"), [], options), {
    code: "ENOENT"
  })
})

const gigabytesOf = (pids: ReadonlyArray<number>) => pids.map(() => 0)

test("short work can run during a long wait and reused PIDs do not reserve cores", async () => {
  const folder = await mkdtemp(join(tmpdir(), "cpu-queue-"))
  try {
    vi.stubGlobal("process", Object.create(process, { platform: { value: "darwin" } }))
    const load = { usable: 4, busy: 0, isShortOfMemory: true, isTooHot: false, freeGigabytes: 0 }
    const queue = { folder, load: async () => load, gigabytesOf }
    const messages: string[] = []
    const request = { environment: {}, queue, say: (text: string) => messages.push(text) }
    started.set(101, "new start")
    await mkdir(join(folder, "running"))
    const reused = { cores: 3, startedAt: Date.now(), pid: 101, pidStarted: "old start" }
    await writeFile(join(folder, "running/0"), JSON.stringify(reused))
    const build = await takeCores(request)
    assert.equal(build.cores, 3)
    build.usedBy(101)
    const waiting = takeCores(request)
    await vi.waitFor(() => assert.equal(messages.length, 1))
    const check = await takeCores({ ...request, wanted: 2, pace: "short" })
    assert.equal(check.cores, 2)
    check.release()
    build.release()
    const next = await waiting
    assert.equal(next.cores, 3)
    next.release()
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
