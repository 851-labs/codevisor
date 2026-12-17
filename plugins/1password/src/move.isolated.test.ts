import { afterEach, expect, it, vi } from "vitest"

import { moveItem } from "./move.js"

const run = vi.hoisted(() => vi.fn())

vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:child_process")>()
  const { promisify } = await import("node:util")
  return { ...original, execFile: Object.assign(vi.fn(), { [promisify.custom]: run }) }
})

afterEach(() => {
  run.mockReset()
  vi.unstubAllEnvs()
})

const input = {
  itemId: "a".repeat(26),
  vaultId: "b".repeat(26),
  destinationVaultId: "c".repeat(26),
  confirm: true
} as const

it("runs the native move as only the selected service account and discards returned secrets", async () => {
  vi.stubEnv("OP_CONNECT_TOKEN", "ambient")
  const id = "d".repeat(26)
  run.mockResolvedValue({ stdout: JSON.stringify({ id, fields: [{ value: "private" }] }) })
  await expect(moveItem("ops_test", input)).resolves.toEqual({
    vaultId: input.destinationVaultId,
    itemId: id,
    moved: true
  })
  expect(run).toHaveBeenCalledWith(
    "op",
    [
      "item",
      "move",
      input.itemId,
      "--current-vault",
      input.vaultId,
      "--destination-vault",
      input.destinationVaultId,
      "--format",
      "json"
    ],
    expect.objectContaining({
      env: {
        HOME: expect.any(String),
        OP_CONFIG_DIR: expect.any(String),
        PATH: expect.any(String),
        OP_SERVICE_ACCOUNT_TOKEN: "ops_test"
      }
    })
  )
})

it("reports a completed move even if the CLI prints no ID", async () => {
  run.mockResolvedValue({ stdout: "" })
  await expect(moveItem("ops_test", input)).resolves.toEqual({
    vaultId: input.destinationVaultId,
    moved: true
  })
})

it.each([
  ["ENOENT", "Install 1Password CLI"],
  ["ETIMEDOUT", "Check both vaults before retrying"]
])("handles %s without leaking command errors or retrying", async (code, reason) => {
  run.mockRejectedValue(Object.assign(new Error("ops_test"), { code }))
  const failed = moveItem("ops_test", input)
  await expect(failed).rejects.toThrow(reason)
  await expect(failed).rejects.not.toThrow("ops_test")
  expect(run).toHaveBeenCalledTimes(1)
})
