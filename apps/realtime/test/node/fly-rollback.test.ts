import { describe, expect, it } from "vitest"

import { appMachines, flyRollback, releaseImage } from "../../ops/fly-rollback.js"

const OLD = "registry.fly.io/app:deployment-6"
const NEW = "registry.fly.io/app:deployment-7"

const releases = JSON.stringify([
  { Version: 7, Status: "complete", ImageRef: NEW },
  { Version: 6, Status: "complete", ImageRef: OLD },
  { Version: 5, Status: "complete", ImageRef: "" }
])

interface FakeMachine {
  id: string
  state: string
  image: string
  cordoned: boolean
  healthy: boolean
  group?: string
}

const fakeFly = (
  machines: Array<FakeMachine>,
  unhealthyAfterUpdate: ReadonlyArray<string> = []
) => {
  const calls: Array<string> = []
  const out = (machine: FakeMachine) => machine.state !== "started" || machine.cordoned
  const listed = () =>
    JSON.stringify(
      machines.map((machine) => ({
        id: machine.id,
        state: machine.state,
        config: {
          image: machine.image,
          metadata: { fly_process_group: machine.group ?? "app" }
        },
        checks: [
          { status: machine.state === "started" && machine.healthy ? "passing" : "critical" }
        ]
      }))
    )
  const flyctl = async (args: ReadonlyArray<string>): Promise<string> => {
    const [command, sub, id] = args
    if (command === "releases") return releases
    if (command === "machines" && sub === "list") return listed()
    const machine = machines.find((entry) => entry.id === id)
    if (machine === undefined) throw new Error(`unexpected ${args.join(" ")}`)
    calls.push(`${sub} ${machine.id}`)
    if (sub === "cordon") machine.cordoned = true
    if (sub === "uncordon") machine.cordoned = false
    if (sub === "start") machine.state = "started"
    if (sub === "update") {
      machine.image = args[args.indexOf("--image") + 1] ?? ""
      machine.healthy = !unhealthyAfterUpdate.includes(machine.id)
    }
    expect(machines.filter(out).length).toBeLessThanOrEqual(1)
    return ""
  }
  return { flyctl, calls }
}

const machine = (id: string, overrides: Partial<FakeMachine> = {}): FakeMachine => ({
  id,
  state: "started",
  image: NEW,
  cordoned: false,
  healthy: true,
  ...overrides
})

const rollBack = (flyctl: (args: ReadonlyArray<string>) => Promise<string>) =>
  flyRollback({
    app: "app",
    version: "6",
    log: () => undefined,
    flyctl,
    sleep: async () => undefined,
    healthTimeoutMs: 10_000
  })

describe("rolling a Fly app back", () => {
  it("finds the image of the release to redeploy", () => {
    expect(releaseImage(releases, "6")).toBe(OLD)
    expect(() => releaseImage(releases, "9")).toThrow("Fly has no release 9")
    expect(() => releaseImage(releases, "5")).toThrow("has no image to redeploy")
  })

  it("moves one machine at a time, each healthy again before the next leaves", async () => {
    const machines = [machine("m-2"), machine("m-1")]
    const { flyctl, calls } = fakeFly(machines)

    await rollBack(flyctl)

    expect(calls).toEqual([
      "cordon m-1",
      "update m-1",
      "uncordon m-1",
      "cordon m-2",
      "update m-2",
      "uncordon m-2"
    ])
    expect(machines.map((entry) => entry.image)).toEqual([OLD, OLD])
  })

  it("skips a machine already on the release and starts one a failed deploy left stopped", async () => {
    const { flyctl, calls } = fakeFly([
      machine("m-1", { image: OLD }),
      machine("m-2", { state: "stopped" })
    ])

    await rollBack(flyctl)

    expect(calls).toEqual(["cordon m-2", "update m-2", "start m-2", "uncordon m-2"])
  })

  it("stops at a machine that doesn't get healthy, keeping it out of traffic and the rest untouched", async () => {
    const machines = [machine("m-1"), machine("m-2")]
    const { flyctl, calls } = fakeFly(machines, ["m-1"])

    await expect(rollBack(flyctl)).rejects.toThrow(
      "m-1 didn't pass its health checks on release 6; it stays cordoned"
    )
    expect(calls).toEqual(["cordon m-1", "update m-1"])
    expect(machines[1]?.image).toBe(NEW)
  })

  it("rolls only the app's own machines", () => {
    const listed = JSON.stringify([
      { id: "b", state: "started", config: { metadata: { fly_process_group: "app" } } },
      { id: "a", state: "started", config: { metadata: { fly_process_group: "app" } } },
      { id: "c", state: "destroyed" },
      { id: "d", state: "started", config: { metadata: { fly_process_group: "release" } } }
    ])
    expect(appMachines(listed).map((entry) => entry.id)).toEqual(["a", "b"])
  })
})
