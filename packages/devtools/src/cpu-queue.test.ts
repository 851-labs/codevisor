import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, onTestFinished, test } from "vitest"

import { bloodPace, type CoreGrant, type Pace, runHeavy, takeCores } from "./cpu-queue.ts"

const queueSource = new URL("./cpu-queue.ts", import.meta.url).href

async function queueOf(cores: number, { keptForShort = 0, busy = 0 } = {}) {
  const folder = await mkdtemp(join(tmpdir(), "codevisor-cpu-queue-"))
  onTestFinished(() => rm(folder, { recursive: true, force: true }))
  const load = { busy }
  const queue = { folder, cores, keptForShort, busyCores: async () => load.busy }
  const take = (wanted: number, environment = {}, pace: Pace = "long") =>
    takeCores({ wanted, environment, pace, queue, say: () => undefined })
  return { folder, load, queue, take }
}

const stillWaiting = async (grant: Promise<CoreGrant>): Promise<boolean> =>
  Promise.race([
    grant.then(() => false),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 600))
  ])

describe.runIf(process.platform === "darwin")("the Mac's build queue", () => {
  test("hands out no more cores than the Mac may use", async () => {
    const { take } = await queueOf(6)

    const first = await take(4)
    const second = await take(4)
    const third = take(4)

    assert.deepEqual([first.cores, second.cores], [4, 2])
    assert.equal(await stillWaiting(third), true)
    first.release()
    assert.equal((await third).cores, 4)
  })

  test("the cores kept for short commands don't lower the load that builds may reach", async () => {
    const { load, take } = await queueOf(11, { keptForShort: 3, busy: 5 })
    const first = await take(4)
    load.busy = 9

    const second = await take(4)

    assert.deepEqual([first.cores, second.cores], [4, 2])
  })

  test("tells the tools how many cores they got", async () => {
    const { take } = await queueOf(3)

    const { environment } = await take(4)

    assert.equal(environment.BLOOD_JOBS, "3")
    assert.equal(environment.TURBO_CONCURRENCY, "3")
  })

  test("a command inside a queued command uses its parent's cores", async () => {
    const { take } = await queueOf(4)
    const outer = await take(4)

    const inner = await take(8, outer.environment)

    assert.equal(inner.cores, 4)
  })

  test("a holder killed with SIGKILL gives its cores back", async () => {
    const { folder, take } = await queueOf(4)
    const script = `
      import { takeCores } from ${JSON.stringify(queueSource)}
      const queue = { ...${JSON.stringify({ folder, cores: 4, keptForShort: 0 })}, busyCores: async () => 0 }
      await takeCores({ environment: {}, queue })
      console.log("taken")
      setInterval(() => {}, 1000)`
    const holder = spawn(process.execPath, ["--input-type=module", "-e", script])
    await once(holder.stdout, "data")
    const next = take(4)
    assert.equal(await stillWaiting(next), true)

    holder.kill("SIGKILL")

    assert.equal((await next).cores, 4)
  })

  test("cores stay taken while a killed holder's compiler still runs", async () => {
    const { folder, take } = await queueOf(2)
    const compiler = spawn("/bin/sleep", ["30"])
    onTestFinished(() => void compiler.kill("SIGKILL"))
    const grant = await take(2)
    grant.usedBy(compiler.pid ?? 0)
    const left = await readFile(join(folder, "core-0"), "utf8")
    grant.release()
    await writeFile(join(folder, "core-0"), left)
    await writeFile(join(folder, "core-1"), left)
    const next = take(2)
    assert.equal(await stillWaiting(next), true)

    compiler.kill("SIGKILL")

    assert.equal((await next).cores, 2)
  })

  test("a short command doesn't wait behind long builds", async () => {
    const { take } = await queueOf(6, { keptForShort: 2 })
    const build = await take(4)
    const nextBuild = take(4)
    assert.equal(await stillWaiting(nextBuild), true)

    const check = await take(2, {}, "short")

    assert.equal(check.cores, 2)
    build.release()
    check.release()
    assert.equal((await nextBuild).cores, 4)
  })

  test("work outside the queue leaves fewer cores for the next build", async () => {
    const { load, take } = await queueOf(8)
    await take(4)
    load.busy = 7
    const next = take(4)
    assert.equal(await stillWaiting(next), true)

    load.busy = 5

    assert.equal((await next).cores, 3)
  })

  test("one build always runs, however busy the Mac is", async () => {
    const { take } = await queueOf(8, { busy: 14 })

    assert.equal((await take(4)).cores, 2)
  })

  test("a command's exit code comes back and its cores are free again", async () => {
    const { queue, take } = await queueOf(2)
    const words = ["-c", 'exit "$BLOOD_JOBS"']

    assert.equal(await runHeavy("/bin/sh", words, { environment: {}, queue }), 2)

    assert.equal((await take(2)).cores, 2)
  })
})

test("a check and a picked test are short, a build and a whole suite aren't", () => {
  assert.equal(bloodPace(["--frozen", "check", "."]), "short")
  assert.equal(bloodPace(["test", "server.journal"]), "short")
  assert.equal(bloodPace(["test"]), "long")
  assert.equal(bloodPace(["build", "server.app.main"]), "long")
})

test("CI doesn't queue", async () => {
  const { take } = await queueOf(1)
  assert.equal((await take(8, { CI: "true" })).cores, 8)
})
