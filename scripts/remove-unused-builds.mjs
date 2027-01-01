import { fileURLToPath } from "node:url"

import {
  removeUnusedBuilds,
  runningCommands,
  worktreesOf
} from "../packages/devtools/src/unused-builds.ts"

const worktrees = await worktreesOf(fileURLToPath(new URL("..", import.meta.url)))
for (const path of await removeUnusedBuilds({ worktrees, commands: await runningCommands() }))
  console.log(`Removed the unused ${path}`)
