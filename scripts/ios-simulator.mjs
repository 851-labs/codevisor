import { realpath } from "node:fs/promises"
import { fileURLToPath } from "node:url"

import { warnAboutFileWatcherBacklog } from "../packages/devtools/src/file-watcher-backlog.ts"
import {
  simulatorLauncher,
  startIOSSimulator,
  stopIOSSimulator
} from "../packages/devtools/src/ios-simulator-launcher.ts"
import { parseSimulatorArguments } from "../packages/devtools/src/ios-simulator-state.ts"
import { processIdentity } from "../packages/processes/src/index.mjs"

const args = process.argv.slice(2)
const options = parseSimulatorArguments(args)
const repoRoot = await realpath(fileURLToPath(new URL("..", import.meta.url)))
const dependencies = simulatorLauncher(repoRoot, processIdentity, args)

if (options.help) {
  console.log(
    "Usage: bun run ios-simulator [--device=\"iPhone 17 Pro\"] [--runtime=27.0] [--xcode]\n       bun run ios-simulator --stop\n\nStarts this worktree's simulator in the background and returns once the simulator is ready. bun run dev:ios does the same with the default device, so run this first only to pick a device or runtime. The simulator keeps running after this command exits. Running it again while it is up prints the running device. --xcode also opens the iOS project in Xcode, which the simulator and dev:ios don't need: an open Xcode watches the files of all worktrees and can take gigabytes. --stop deletes the simulator and closes the Xcode window it opened; an already-open window is left alone. Archiving the worktree (deleting its tmp/) also deletes the simulator. The simulator doesn't wait for the Xcode window, which needs macOS Accessibility access. The owner's log is tmp/runtime/ios-simulator.log."
  )
} else if (options.stop) {
  process.exitCode = await stopIOSSimulator(repoRoot, dependencies)
} else {
  warnAboutFileWatcherBacklog()
  process.exitCode = await startIOSSimulator(repoRoot, options, dependencies)
}
