import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, onTestFinished, test, vi } from "vitest"

import { chipDegreesIn, coresIn, freeGigabytesAt, gigabytesIn } from "./cpu-queue-load.ts"
import { type CoreGrant, type Pace, paceOf, runHeavy, takeCores, type Work } from "./cpu-queue.ts"

const queueSource = new URL("./cpu-queue.ts", import.meta.url).href

async function queueOf(
  usable = 10,
  { busy = 0, isShortOfMemory = false, isTooHot = false, freeGigabytes = 100 } = {}
) {
  const folder = await mkdtemp(join(tmpdir(), "codevisor-cpu-queue-"))
  onTestFinished(() => rm(folder, { recursive: true, force: true }))
  const load = { usable, busy, isShortOfMemory, isTooHot, freeGigabytes }
  const queue = { folder, load: async () => load }
  const take = (wanted: number, environment = {}, pace: Pace = "long") =>
    takeCores({ wanted, environment, pace, queue, say: () => undefined })
  const takeWork = (work: Work) =>
    takeCores({ wanted: 4, work, environment: {}, queue, say: () => undefined })
  return { folder, load, queue, take, takeWork }
}

const afterWarmUp = () => later(11_000)

const later = (milliseconds: number) => {
  const now = Date.now()
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now + milliseconds)
  onTestFinished(() => clock.mockRestore())
}

function spawnTaker(folder: string, busy = 0) {
  const load = { usable: 10, busy, isShortOfMemory: false, isTooHot: false, freeGigabytes: 100 }
  const script = `
    import { takeCores } from ${JSON.stringify(queueSource)}
    const queue = { folder: ${JSON.stringify(folder)}, load: async () => (${JSON.stringify(load)}) }
    await takeCores({ environment: {}, queue })
    console.log("taken")
    setInterval(() => {}, 1000)`
  return spawn(process.execPath, ["--input-type=module", "-e", script])
}

const stillWaiting = async (grant: Promise<CoreGrant>): Promise<boolean> =>
  Promise.race([
    grant.then(() => false),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 600))
  ])

describe.runIf(process.platform === "darwin")("the Mac's build queue", () => {
  test("hands out no more than 80% of the cores that macOS lets us use", async () => {
    const { take } = await queueOf(10)

    const first = await take(4)
    const second = await take(4)
    const third = take(4)

    assert.deepEqual([first.cores, second.cores], [4, 4])
    assert.equal(await stillWaiting(third), true)
    first.release()
    assert.equal((await third).cores, 4)
  })

  test("cores that running builds leave idle go to the next one", async () => {
    const { load, take } = await queueOf(10)
    await take(4)
    await take(4)
    afterWarmUp()
    load.busy = 1

    assert.equal((await take(8)).cores, 7)
  })

  test("builds start in the order they came", async () => {
    const { folder, take } = await queueOf()
    const running = [await take(4), await take(4)]
    const order: Array<number> = []
    const waiting = []
    for (const place of [1, 2, 3]) {
      waiting.push(take(2).then(() => order.push(place)))
      await vi.waitFor(async () =>
        assert.equal((await readdir(join(folder, "waiting"))).length, place)
      )
    }

    for (const grant of running) grant.release()
    await Promise.all(waiting)

    assert.deepEqual(order, [1, 2, 3])
  })

  test("a simulator that starts and a Swift build wait for each other", async () => {
    const { take, takeWork } = await queueOf()
    const swift = await takeWork("swift")
    const simulator = takeWork("simulator")
    assert.equal(await stillWaiting(simulator), true)
    const nextSwift = takeWork("swift")
    assert.equal((await take(2, {}, "short")).cores, 2)

    swift.release()
    const started = await simulator
    assert.equal(await stillWaiting(nextSwift), true)

    started.release()
    assert.equal((await nextSwift).cores, 4)
  })

  test("only one simulator starts at a time, beside a build of another kind", async () => {
    const { take, takeWork } = await queueOf()
    await take(4)
    const first = await takeWork("simulator")
    const second = takeWork("simulator")
    assert.equal(await stillWaiting(second), true)

    first.release()

    assert.equal((await second).cores, 4)
  })

  test("a waiting simulator goes before other builds, unless a Swift build holds it up", async () => {
    const { take, takeWork } = await queueOf()
    const running = [await take(4), await take(4)]
    const build = take(4)
    const simulator = takeWork("simulator")
    assert.equal(await stillWaiting(simulator), true)
    running[0]?.release()
    const started = await simulator
    assert.equal(await stillWaiting(build), true)
    running[1]?.release()
    await build
    started.release()

    const swift = await queueOf()
    await swift.takeWork("swift")
    const heldUp = swift.takeWork("simulator")
    assert.equal(await stillWaiting(heldUp), true)
    assert.equal((await swift.take(4)).cores, 4)
  })

  test("a simulator doesn't wait longer than ten minutes for a Swift build", async () => {
    const { takeWork } = await queueOf()
    await takeWork("swift")
    later(11 * 60_000)

    assert.equal((await takeWork("simulator")).cores, 4)
  })

  test("a start that is stopped leaves the line", async () => {
    const { folder, queue, takeWork } = await queueOf()
    await takeWork("swift")
    const stop = new AbortController()
    const simulator = takeCores({
      work: "simulator",
      environment: {},
      queue,
      signal: stop.signal,
      say: () => undefined
    })
    assert.equal(await stillWaiting(simulator), true)

    stop.abort()

    await assert.rejects(simulator, { name: "AbortError" })
    assert.deepEqual(await readdir(join(folder, "waiting-simulator")), [])
  })

  test("a build killed while it waits doesn't hold up the others", async () => {
    const { folder, take } = await queueOf()
    const running = [await take(4), await take(4)]
    const waiter = spawnTaker(folder, 14)
    await vi.waitFor(async () => assert.equal((await readdir(join(folder, "waiting"))).length, 1), {
      timeout: 4000
    })
    const next = take(4)
    waiter.kill("SIGKILL")
    await once(waiter, "exit")

    for (const grant of running) grant.release()

    assert.equal((await next).cores, 4)
  })

  test("tells the tools how many cores they got", async () => {
    const { take } = await queueOf(4)

    const { environment } = await take(4)

    assert.equal(environment.BLOOD_JOBS, "3")
    assert.equal(environment.TURBO_CONCURRENCY, "3")
  })

  test("a command inside a queued command uses its parent's cores", async () => {
    const { take } = await queueOf(5)
    const outer = await take(4)

    const inner = await take(8, outer.environment)

    assert.equal(inner.cores, 4)
  })

  test("a holder killed with SIGKILL gives its cores back", async () => {
    const { folder, take } = await queueOf()
    const holder = spawnTaker(folder)
    await once(holder.stdout, "data")
    await take(4)
    const next = take(4)
    assert.equal(await stillWaiting(next), true)

    holder.kill("SIGKILL")

    assert.equal((await next).cores, 4)
  })

  test("cores stay taken while a killed holder's compiler still runs", async () => {
    const { folder, take } = await queueOf()
    await take(4)
    const compiler = spawn("/bin/sleep", ["30"])
    onTestFinished(() => void compiler.kill("SIGKILL"))
    const grant = await take(4)
    grant.usedBy(compiler.pid ?? 0)
    const slot = join(folder, "running/1")
    const left = await readFile(slot, "utf8")
    grant.release()
    await writeFile(slot, left)
    const next = take(4)
    assert.equal(await stillWaiting(next), true)

    compiler.kill("SIGKILL")

    assert.equal((await next).cores, 4)
  })

  test("short commands don't wait for builds, and get fewer cores while the Mac is busy", async () => {
    const { load, take } = await queueOf()
    await take(4)
    await take(4)
    const waiting = take(4)
    assert.equal(await stillWaiting(waiting), true)
    const whileQuiet = await take(4, {}, "short")
    load.busy = 14

    const whileBusy = await Promise.all([1, 2, 3, 4].map(() => take(4, {}, "short")))

    assert.equal(whileQuiet.cores, 4)
    assert.deepEqual(
      whileBusy.map(({ cores }) => cores),
      [2, 2, 2, 2]
    )
  })

  test("short commands wait for each other once they would fill the Mac", async () => {
    const { take } = await queueOf(6)
    const running = await Promise.all([1, 2, 3].map(() => take(4, {}, "short")))
    const next = take(4, {}, "short")
    assert.equal(await stillWaiting(next), true)

    running[0]?.release()

    assert.equal((await next).cores, 4)
  })

  test("only two short commands run while the Mac is short of memory", async () => {
    const { load, take } = await queueOf(10, { isShortOfMemory: true })
    await take(4, {}, "short")
    await take(4, {}, "short")
    const next = take(4, {}, "short")
    assert.equal(await stillWaiting(next), true)

    load.isShortOfMemory = false

    assert.equal((await next).cores, 4)
  })

  test("a busy Mac holds back the next build until it has room", async () => {
    const { load, take } = await queueOf(10)
    await take(4)
    await take(4)
    afterWarmUp()
    load.busy = 7
    const next = take(4)
    assert.equal(await stillWaiting(next), true)

    load.busy = 5

    assert.equal((await next).cores, 3)
  })

  test("two builds always run, however busy the Mac is", async () => {
    const { take } = await queueOf(10, { busy: 14 })

    assert.deepEqual([(await take(4)).cores, (await take(4)).cores], [2, 2])
    assert.equal(await stillWaiting(take(4)), true)
  })

  test("a build that takes very long doesn't keep the others waiting on a busy Mac", async () => {
    const { take } = await queueOf(10, { busy: 14 })
    await take(4)
    await take(4)
    later(11 * 60_000)

    assert.equal((await take(4)).cores, 2)
  })

  test("only one build runs while the Mac is short of memory", async () => {
    const { take } = await queueOf(10, { isShortOfMemory: true })
    const first = await take(4)
    const second = take(4)
    later(11 * 60_000)
    assert.equal(await stillWaiting(second), true)

    first.release()

    assert.equal((await second).cores, 4)
  })

  test("a build waits until the memory that the running ones still need is there too", async () => {
    const { queue } = await queueOf(10, { freeGigabytes: 9 })
    const ask = (gigabytes: number) =>
      takeCores({ gigabytes, wanted: 2, environment: {}, queue, say: () => undefined })
    const first = await ask(5)
    const second = ask(5)
    assert.equal(await stillWaiting(second), true)

    first.release()

    assert.equal((await second).cores, 2)
  })

  test("large tests wait for memory while small checks go ahead of them", async () => {
    const { queue } = await queueOf(10, { freeGigabytes: 4 })
    const ask = (gigabytes: number) =>
      takeCores({
        gigabytes,
        pace: "short",
        wanted: 2,
        environment: {},
        queue,
        say: () => undefined
      })
    await ask(3)
    const secondTest = ask(3)
    assert.equal(await stillWaiting(secondTest), true)

    assert.equal((await ask(1)).cores, 2)
  })

  test("a large test starts while only small checks run, however little memory is left", async () => {
    const { queue } = await queueOf(10, { freeGigabytes: 0, isShortOfMemory: true })
    const ask = (gigabytes: number) =>
      takeCores({ gigabytes, pace: "short", wanted: 2, environment: {}, queue })
    await ask(1)
    await ask(1)

    assert.equal((await ask(3)).cores, 2)
  })

  test("no build starts while the chip is too hot, but short commands do", async () => {
    const { load, take } = await queueOf(10, { isTooHot: true })
    const build = take(4)
    assert.equal(await stillWaiting(build), true)
    assert.equal((await take(4, {}, "short")).cores, 4)

    load.isTooHot = false

    assert.equal((await build).cores, 4)
  })

  test("a Mac with few cores left runs fewer builds, even when they sleep", async () => {
    const { take } = await queueOf(6)
    afterWarmUp()
    for (let build = 0; build < 3; build += 1) await take(1)

    assert.equal(await stillWaiting(take(1)), true)
  })

  test("a command's exit code comes back and its cores are free again", async () => {
    const { queue, take } = await queueOf(5)
    const words = ["-c", 'exit "$BLOOD_JOBS"']

    assert.equal(await runHeavy("/bin/sh", words, { environment: {}, queue }), 4)

    assert.equal((await take(4)).cores, 4)
  })
})

test.each([
  ["short", "blood --frozen check ."],
  ["short", "/store/blood test server.journal"],
  ["short", "blood test packages/blood/ui/list_tests.blood -k ui."],
  ["long", "blood test packages/blood/ui -k ui."],
  ["long", "/store/blood test /work/packages/blood/ui"],
  ["long", "blood test"],
  ["long", "blood build server.app.main"],
  ["short", "turbo run typecheck --filter=@codevisor/cloud"],
  ["short", "bunx turbo run typecheck -F @codevisor/cloud"],
  ["long", "turbo run typecheck"],
  ["long", "turbo run build --filter=@codevisor/cloud"],
  ["short", "node_modules/.bin/vitest run src/ship.test.ts"],
  ["long", "vitest run"],
  ["long", "swift test"]
])("%s: %s", (pace, line) => {
  const [command = "", ...args] = line.split(" ")
  assert.equal(paceOf(command, args), pace)
})

test("CI doesn't queue", async () => {
  const { take } = await queueOf(1)
  assert.equal((await take(8, { CI: "true" })).cores, 8)
})

test("the cores that macOS lets us use are the ones in its mask", () => {
  assert.equal(coresIn("16383"), 14)
  assert.equal(coresIn("543"), 6)
  assert.equal(coresIn(""), 0)
})

test("the chip's temperature is read from the sensors, and a Mac without them isn't hot", () => {
  assert.equal(chipDegreesIn("PSTR flt  15.2\nTPDX flt  49.4\n"), 49.4)
  assert.equal(chipDegreesIn(""), 0)
})

test("memory counts for a build with all the processes it started", () => {
  const processes = "  10   1 1048576\n  11  10 2097152\n  12  11 1048576\n  13   1 4194304\n"

  assert.deepEqual(gigabytesIn(processes, [10, 13, 99]), [4, 4, 0])
})

test("a part of the memory stays free for everything else on the Mac", () => {
  assert.equal(freeGigabytesAt(50, 40 * 1024 ** 3), 8)
})
