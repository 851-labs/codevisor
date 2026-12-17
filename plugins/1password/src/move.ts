import { execFile } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { z } from "zod"

import { InputError } from "./passwords.js"

const id = z
  .string()
  .trim()
  .regex(/^[a-z0-9]{26}$/)
export const moveInput = z.strictObject({
  vaultId: id.describe("Source vault ID from list_vaults."),
  itemId: id.describe("Item ID from list_items."),
  destinationVaultId: id.describe("Destination vault ID from list_vaults or create_vault."),
  confirm: z.literal(true).describe("Confirm the user requested this item and destination.")
})

export type MoveInput = z.infer<typeof moveInput>

export const moveItem = async (token: string, input: MoveInput) => {
  const { vaultId, itemId, destinationVaultId } = input
  const args = [
    "item",
    "move",
    itemId,
    "--current-vault",
    vaultId,
    "--destination-vault",
    destinationVaultId,
    "--format",
    "json"
  ]
  const stdout = await runMove(token, args)
  const moved = movedItem.safeParse(jsonOutput(stdout))
  if (!moved.success) return { moved: true, vaultId: destinationVaultId }
  return { moved: true, vaultId: destinationVaultId, itemId: moved.data.id }
}

const cliPath = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
const moveTimeoutMs = 30_000
const run = promisify(execFile)
const movedItem = z.object({ id })

const runMove = async (token: string, args: string[]) => {
  const home = await mkdtemp(join(tmpdir(), "codevisor-op-"))
  try {
    const { stdout } = await run("op", args, {
      env: { HOME: home, OP_CONFIG_DIR: home, PATH: cliPath, OP_SERVICE_ACCOUNT_TOKEN: token },
      timeout: moveTimeoutMs
    }).catch(moveFailed)
    return stdout
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

const jsonOutput = (output: string): unknown => {
  try {
    return JSON.parse(output)
  } catch {
    return undefined
  }
}

const moveFailed = (error: unknown): never => {
  if (error instanceof Error && "code" in error && error.code === "ENOENT")
    throw new InputError("Install 1Password CLI (op) on this machine to move items.")

  throw new InputError(
    "Couldn't confirm the move. Check both vaults before retrying and verify write access to both."
  )
}
