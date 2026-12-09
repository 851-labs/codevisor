import { describe, expect, it } from "vitest"

import { flyAffinity, rendezvousOwner } from "./affinity.js"

const instances = ["m-1", "m-2", "m-3"]

describe("instance affinity", () => {
  it("keeps an account on its instance when another instance joins or leaves", () => {
    const keys = Array.from({ length: 200 }, (_, index) => `user-${index}`)
    const before = keys.map((key) => rendezvousOwner(key, instances))
    const after = keys.map((key) => rendezvousOwner(key, [...instances, "m-4"]))

    const moved = keys.filter((_key, index) => before[index] !== after[index])
    expect(moved.every((_key, index) => after[keys.indexOf(moved[index]!)] === "m-4")).toBe(true)
    expect(new Set(before)).toEqual(new Set(instances))
  })

  it("replays to the owning instance and serves its own accounts", async () => {
    const lookups: Array<string> = []
    const affinity = flyAffinity({
      app: "codevisor-mcp",
      machineId: "m-1",
      resolve: async (hostname) => {
        lookups.push(hostname)
        return [["m-1 iad,m-2 ", "iad,m-3 ord"]]
      }
    })
    const owned = ["a", "b", "c", "d", "e", "f"].map((key) => ({
      key,
      owner: rendezvousOwner(key, instances)
    }))

    for (const { key, owner } of owned) {
      expect(await affinity.owner(key)).toBe(owner === "m-1" ? undefined : owner)
    }
    expect(lookups).toEqual(["vms.codevisor-mcp.internal"])
  })

  it("serves everything itself when it can't list the other instances", async () => {
    const affinity = flyAffinity({
      app: "codevisor-mcp",
      machineId: "m-1",
      resolve: () => Promise.reject(new Error("no dns"))
    })
    expect(await affinity.owner("anyone")).toBeUndefined()
  })
})
