import { developmentAppProcessIDs } from "./dev-app.ts"

const appProcessPollMs = 250
const appProcessWaitMs = 15_000

export async function describeAppDebugging(executable: string): Promise<string> {
  const processID = await waitForAppProcess(executable)
  const attach = processID === undefined ? "lldb -p <pid of the app>" : `lldb -p ${processID}`
  return `Debug the macOS app with: ${attach} (file:line breakpoints resolve to this worktree's sources)`
}

async function waitForAppProcess(executable: string): Promise<number | undefined> {
  const deadline = Date.now() + appProcessWaitMs
  while (Date.now() < deadline) {
    const [processID] = developmentAppProcessIDs(executable)
    if (processID !== undefined) return processID
    await new Promise((resolve) => setTimeout(resolve, appProcessPollMs))
  }
  return undefined
}
