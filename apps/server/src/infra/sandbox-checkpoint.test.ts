import { describe, expect, it, vi } from "vitest"

import { workspaceDeletedTeller } from "./sandbox-checkpoint.js"

describe("a sandbox whose workspace was deleted", () => {
  it("tells Codevisor Cloud, and again when a call got lost", async () => {
    const request = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined)
    const sleep = vi.fn(async () => undefined)

    await workspaceDeletedTeller({ request }, sleep)("ws-1")

    const call = ["POST", "/api/machine/sandbox-workspace-deleted", { workspaceId: "ws-1" }]
    expect(request.mock.calls).toEqual([call, call])
    expect(sleep).toHaveBeenCalledTimes(1)
  })
})
