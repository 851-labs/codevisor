import { homedir } from "node:os"
import { join } from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"

import { shareLargeFiles } from "../packages/devtools/src/shared-checkout.ts"

if (process.platform === "darwin") {
  const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url))
  const store = join(homedir(), ".codevisor-development", "artifacts", "checked-out-files")
  const { files, bytes } = await shareLargeFiles(root, store)
  console.log(`Shared ${files} large files (${Math.round(bytes / 1e6)} MB) with other worktrees.`)
}
