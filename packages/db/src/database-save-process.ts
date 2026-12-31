import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"

import { withPriority } from "@codevisor/worktrees"

import type { DatabasePlaces } from "./database-save.js"

const saveEntry = fileURLToPath(new URL("./database-save-main.js", import.meta.url))

export const runDatabaseSave = async ({ filename, savedCopy }: DatabasePlaces): Promise<void> => {
  const command = withPriority(process.execPath, [saveEntry, filename, savedCopy], "utility")
  const child = spawn(command.command, [...command.args], { stdio: ["pipe", "ignore", "pipe"] })

  let failure = ""
  child.stderr.on("data", (chunk: Buffer) => {
    failure += chunk.toString("utf8")
  })
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject)
    child.once("close", resolve)
  })
  if (code !== 0) throw new Error(failure === "" ? "Saving the database stopped early" : failure)
}
