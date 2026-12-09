import { describe, expect, it } from "vitest"

import { releaseImage, stoppedMachines } from "../../ops/fly-rollback.js"

const releases = JSON.stringify([
  { Version: 7, Status: "complete", ImageRef: "registry.fly.io/app:deployment-7" },
  { Version: 6, Status: "complete", ImageRef: "registry.fly.io/app:deployment-6" },
  { Version: 5, Status: "complete", ImageRef: "" }
])

describe("rolling a Fly app back", () => {
  it("finds the image of the release to redeploy", () => {
    expect(releaseImage(releases, "6")).toBe("registry.fly.io/app:deployment-6")
  })

  it("refuses a release that doesn't exist or has no image", () => {
    expect(() => releaseImage(releases, "9")).toThrow("Fly has no release 9")
    expect(() => releaseImage(releases, "5")).toThrow("has no image to redeploy")
  })

  it("names the machines a failed deploy left stopped, so the rollback can start them", () => {
    const machines = JSON.stringify([
      { id: "m-1", state: "started" },
      { id: "m-2", state: "stopped" }
    ])
    expect(stoppedMachines(machines)).toEqual(["m-2"])
  })
})
