import {
  compareFilesRequest,
  listFilesRequest,
  SandboxProviderError,
  type ExecRequest,
  type ExecResult,
  type SandboxMoving
} from "@codevisor/sandboxes/core"
import { describe, expect, it } from "vitest"

import { sandboxManager } from "../../src/sandboxes/manager.ts"
import { isMoveDue, moveSandbox } from "../../src/sandboxes/move.ts"
import { fakeSandboxWorld, readySandbox, type FakeSandboxWorld } from "./sandbox-test-support.ts"

const minute = 60_000
const hour = 60 * minute
const listed = "a".repeat(64)
const answer = (stdout: string): ExecResult => ({ exitCode: 0, stdout, stderr: "" })

interface Disk {
  readonly work: string
  readonly list?: string
}

class OldHome {
  readonly disks = new Map<string, Disk>()
  readonly calls: string[] = []
  readonly archived = new Set<string>()
  copy: string | undefined
  damages = false
  hold: ((call: string, position: number) => Promise<void> | undefined) | undefined
  private copies = 0

  constructor(
    readonly world: FakeSandboxWorld,
    readonly original: string
  ) {
    this.disks.set(original, { work: "unpushed commit" })
    const { provider } = world
    const { pausing, exec, status, destroy } = provider
    if (!pausing) throw new Error("Expected a pausable provider")
    const moving: SandboxMoving = {
      isNeeded: ({ providerMachineId }) => providerMachineId === original,
      check: () => this.noted("check", nothing),
      archive: (id) => this.noted("archive", () => this.archive(id)),
      copy: (id, { anew }) => this.noted("copy", () => this.copyOf(id, anew))
    }
    Object.assign(provider, {
      moving,
      status: (id: string) => this.noted("status", () => status(id)),
      destroy: (id: string) => this.noted("destroy", () => destroy(id)),
      exec: (id: string, request: ExecRequest) =>
        this.noted("exec", () => this.exec(id, request) ?? exec(id, request)),
      pausing: {
        ...pausing,
        pause: (id: string) => this.noted("pause", () => pausing.pause(id)),
        wake: (...args: Parameters<typeof pausing.wake>) => {
          this.archived.delete(args[0].providerMachineId)
          return this.noted("wake", () => pausing.wake(...args))
        }
      }
    })
  }

  workOn(id: string | undefined): string | undefined {
    return this.disks.get(id ?? "")?.work
  }

  import(work: string): string {
    const id = `sbx_${(this.copies += 1)}`
    const machine = this.world.provider.machines.get(this.original)
    if (!machine) throw new Error("The original is gone")
    this.world.provider.machines.set(id, { ...machine, state: "running" })
    this.disks.set(id, { work })
    this.copy = id
    return id
  }

  workHere(id: string | undefined, work: string): void {
    this.disks.set(id ?? "", { ...this.disks.get(id ?? ""), work })
  }

  reset(): void {
    this.disks.clear()
    this.disks.set(this.original, { work: "unpushed commit" })
    this.archived.clear()
    this.calls.length = 0
    this.copy = undefined
  }

  private async noted<T>(call: string, run: () => Promise<T> | T): Promise<T> {
    this.calls.push(call)
    const position = this.calls.length
    const result = await run()
    await this.hold?.(call, position)
    return result
  }

  private archive(id: string): boolean {
    if (this.archived.has(id)) return true
    expect(this.world.provider.machines.get(id)?.state).toBe("stopped")
    this.archived.add(id)
    return false
  }

  private copyOf(id: string, anew: boolean): string {
    expect(this.archived.has(id)).toBe(true)
    const isLive = this.copy !== undefined && this.world.provider.machines.has(this.copy)
    if (this.copy && isLive && !anew) return this.copy

    const copy = this.import(this.damages ? "damaged" : (this.workOn(id) ?? ""))
    this.disks.set(copy, { work: this.workOn(copy) ?? "", list: this.disks.get(id)?.list ?? "" })
    return copy
  }

  private exec(id: string, { script }: ExecRequest): ExecResult | undefined {
    const disk = this.disks.get(id)
    if (!disk) return undefined
    expect(this.world.provider.machines.get(id)?.state).toBe("running")
    if (script === listFilesRequest().script) {
      this.disks.set(id, { ...disk, list: disk.work })
      return answer(`${listed}\n`)
    }
    if (script !== compareFilesRequest(listed).script) return undefined
    if (disk.list === undefined) return answer("foreign\n")
    if (disk.list === disk.work) return answer("same\n")
    return answer("different\n./work\n")
  }
}

const pausedOnOldHome = async () => {
  const world = await fakeSandboxWorld()
  const { id, providerMachineId: original } = await readySandbox(world)
  if (!original) throw new Error("Expected a machine")
  await world.manager.stop(id)
  await world.settled()
  const home = new OldHome(world, original)
  return {
    world,
    id,
    original,
    home,
    record: () => world.deps.records.existing(id),
    tend: async () => {
      await world.manager.tend()
      await world.settled()
    },
    pass: (ms: number) => world.deps.services.runtime.clock.sleep(ms)
  }
}

const nothing = () => {}

const gate = () => {
  let open: () => void = nothing
  let arrive: () => void = nothing
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve
  })
  const wait = () => {
    arrive()
    return opened
  }
  return { open, arrived, wait }
}

describe("moving a paused sandbox to its provider’s new version", { timeout: 60_000 }, () => {
  it("moves in the background and deletes the original after the first wake", async () => {
    const { world, id, original, home, record, tend } = await pausedOnOldHome()

    await tend()

    const moved = await record()
    expect(moved).toMatchObject({ power: "paused", move: { state: "moved", original } })
    expect(moved.providerMachineId).toBe(home.copy)
    expect(world.provider.machines.get(home.copy ?? "")?.state).toBe("stopped")
    expect(home.workOn(original)).toBe("unpushed commit")
    expect(world.provider.machines.has(original)).toBe(true)

    await world.manager.start(id)
    await world.settled()

    const awake = await record()
    expect(awake.power).toBeUndefined()
    expect(awake.move).toBeUndefined()
    expect(home.workOn(awake.providerMachineId)).toBe("unpushed commit")
    expect([...world.provider.machines.keys()]).toEqual([home.copy])
  })

  it("finishes with the work intact when a server stalls after any call to the provider", async () => {
    const { world, id, original, home, record, tend, pass } = await pausedOnOldHome()
    const paused = await record()
    const machine = world.provider.machines.get(original)
    if (!machine) throw new Error("Expected the original")
    await tend()
    const calls = home.calls.length
    expect(calls).toBeGreaterThan(8)

    for (let position = 1; position <= calls; position += 1) {
      world.provider.machines.clear()
      world.provider.machines.set(original, { ...machine, state: "stopped" })
      home.reset()
      await world.deps.records.put(paused)
      const stalled = gate()
      home.hold = (_call, at) => (at === position ? stalled.wait() : undefined)
      const slowServer = moveSandbox(world.deps, id)
      await stalled.arrived
      home.hold = undefined

      await tend()
      expect((await record()).providerMachineId, `call ${position}`).toBe(original)
      await pass(minute + 1)
      await tend()
      const moved = await record()
      expect(moved, `call ${position}`).toMatchObject({
        power: "paused",
        move: { state: "moved", original }
      })
      expect(home.workOn(moved.providerMachineId)).toBe("unpushed commit")
      expect(home.workOn(original)).toBe("unpushed commit")
      expect(world.provider.machines.size, `call ${position}`).toBe(2)

      home.workHere(moved.providerMachineId, "newer work")
      stalled.open()
      await slowServer
      expect(await record(), `call ${position}`).toEqual(moved)
      expect(home.workOn(moved.providerMachineId)).toBe("newer work")
      expect(world.provider.machines.has(moved.providerMachineId ?? "")).toBe(true)
    }
  })

  it("wakes on the copy when someone opens the sandbox during the move", async () => {
    const { world, id, home, record } = await pausedOnOldHome()
    const archiving = gate()
    home.hold = (call) => (call === "archive" ? archiving.wait() : undefined)
    await world.manager.tend()
    await archiving.arrived

    expect((await world.manager.start(id)).power).toBe("waking")
    expect((await record()).power).toBe("waking")
    archiving.open()
    await world.settled()

    const awake = await record()
    expect(awake.power).toBeUndefined()
    expect(awake.providerMachineId).toBe(home.copy)
  })

  it("wakes a sandbox whose move and wake were both interrupted", async () => {
    const { world, id, home, record, tend, pass } = await pausedOnOldHome()
    const stalled = gate()
    home.hold = (call) => (call === "archive" ? stalled.wait() : undefined)
    const slowServer = moveSandbox(world.deps, id)
    await stalled.arrived
    home.hold = undefined
    await world.deps.services.store.moves.askToWake(world.deps.userId, id)

    await pass(minute + 1)
    await tend()

    const awake = await record()
    expect(awake.power).toBeUndefined()
    expect(awake.providerMachineId).toBe(home.copy)
    stalled.open()
    await slowServer
    expect(await record()).toEqual(awake)
  })

  it("deletes the original and the copy when the sandbox is destroyed", async () => {
    const { world, id, home, record } = await pausedOnOldHome()
    const archiving = gate()
    home.hold = (call) => (call === "archive" ? archiving.wait() : undefined)
    await world.manager.tend()
    await archiving.arrived

    await world.manager.destroy(id)
    archiving.open()
    await world.settled()

    expect((await record()).state).toBe("archived")
    expect((await record()).move).toBeUndefined()
    expect(world.provider.machines.size).toBe(0)
  })

  it("says why a sandbox can’t move, leaves it untouched and still wakes it", async () => {
    const { world, id, original, home, record, tend, pass } = await pausedOnOldHome()
    const reason = "Only a key for the default project can move this sandbox."
    let refuses = true
    Object.assign(world.provider.moving ?? {}, {
      check: () => {
        home.calls.push("check")
        if (refuses) return Promise.reject(new SandboxProviderError("daytona", reason))
        return Promise.resolve()
      }
    })

    await tend()
    expect(await record()).toMatchObject({
      power: "paused",
      providerMachineId: original,
      error: reason
    })
    expect(home.calls).toEqual(["check"])

    await pass(hour - minute)
    await tend()
    expect(home.calls).toEqual(["check"])

    await world.manager.start(id)
    await world.settled()
    const awake = await record()
    expect(awake.power).toBeUndefined()
    expect(awake.error).toBeUndefined()
    expect(awake.providerMachineId).toBe(original)

    refuses = false
    await world.manager.stop(id)
    await world.settled()
    await pass(hour)
    await tend()
    expect((await record()).providerMachineId).toBe(home.copy)
  })

  it("keeps the original and deletes the copy when their files differ", async () => {
    const { world, id, original, home, record, tend } = await pausedOnOldHome()
    home.damages = true

    await tend()

    expect(await record()).toMatchObject({ power: "paused", providerMachineId: original })
    expect((await record()).error).toContain("wasn’t identical")
    expect([...world.provider.machines.keys()]).toEqual([original])
    await world.manager.start(id)
    await world.settled()
    expect((await record()).power).toBeUndefined()
    expect(home.workOn((await record()).providerMachineId)).toBe("unpushed commit")
  })

  it("wakes on the original when a move fails while someone waits", async () => {
    const { world, id, original, home, record } = await pausedOnOldHome()
    home.damages = true

    await world.manager.start(id)
    await world.settled()

    const awake = await record()
    expect(awake.power).toBeUndefined()
    expect(awake.providerMachineId).toBe(original)
    expect([...world.provider.machines.keys()]).toEqual([original])
  })

  it("leaves a copy alone that someone imported by hand", async () => {
    const { world, home, record, tend } = await pausedOnOldHome()
    const theirs = home.import("an older state")

    await tend()

    const moved = await record()
    expect(moved.providerMachineId).not.toBe(theirs)
    expect(home.workOn(moved.providerMachineId)).toBe("unpushed commit")
    expect(world.provider.machines.has(theirs)).toBe(true)
  })

  it("returns to the original when the copy disappears before its first wake", async () => {
    const { world, id, original, home, record, tend } = await pausedOnOldHome()
    await tend()
    const lost = (await record()).providerMachineId ?? ""
    world.provider.machines.delete(lost)

    await world.manager.start(id)
    await world.settled()

    const awake = await record()
    expect(awake.power).toBeUndefined()
    expect(awake.providerMachineId).not.toBe(lost)
    expect(home.workOn(awake.providerMachineId)).toBe("unpushed commit")
    expect(world.provider.machines.has(original)).toBe(false)
  })

  it("moves a sandbox that never pauses once nobody uses it, and leaves it running", async () => {
    const { world, id, original, home, record, tend, pass } = await pausedOnOldHome()
    const [profile] = await world.deps.catalog.profiles()
    if (!profile) throw new Error("Expected a profile")
    await world.deps.catalog.updateProfile(profile.id, {
      ...profile,
      values: { ...profile.values, pauseAfter: "never" }
    })
    await world.deps.records.put({
      ...(await record()),
      move: { state: "listing", retryAt: Number.MAX_SAFE_INTEGER }
    })
    await world.manager.start(id)
    await world.settled()
    const { move: _waiting, ...running } = await record()
    await world.deps.records.put(running)

    await pass(29 * minute)
    await tend()
    expect(await record()).toMatchObject({ providerMachineId: original })
    await pass(2 * minute)
    await tend()
    await tend()

    const awake = await record()
    expect(awake.power).toBeUndefined()
    expect(awake.providerMachineId).toBe(home.copy)
  })

  it("leaves a sandbox alone that someone woke since it was listed", async () => {
    const { world, id, home, record } = await pausedOnOldHome()
    const paused = await record()
    const { power: _paused, ...awake } = paused
    await world.deps.records.put(awake)

    expect(await isMoveDue(world.deps, paused)).toBe(false)
    expect(await moveSandbox(world.deps, id)).toBe(false)
    expect(home.calls).toEqual([])
    expect(await record()).toEqual(awake)
  })

  it("moves one sandbox at a time for each person", async () => {
    const { world, home } = await pausedOnOldHome()
    const archiving = gate()
    home.hold = (call) => (call === "archive" ? archiving.wait() : undefined)
    await world.manager.tend()
    await archiving.arrived
    const before = home.calls.length

    await sandboxManager(world.deps).tend()

    expect(home.calls.length).toBe(before)
    archiving.open()
    await world.settled()
  })
})
