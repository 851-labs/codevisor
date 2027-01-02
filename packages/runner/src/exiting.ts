const terminalThreadsWaitForThisThreadToReadTheirLastOutput = process.platform === "win32"

export const exitWithoutWaitingForTerminalThreads = (code: number): void => {
  if (terminalThreadsWaitForThisThreadToReadTheirLastOutput) process.kill(process.pid, "SIGKILL")
  process.exit(code)
}
