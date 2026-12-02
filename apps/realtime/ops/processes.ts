import { spawn } from "node:child_process"

export interface RunOptions {
  readonly cwd?: string
  readonly input?: string
  readonly env?: Readonly<Record<string, string>>
}

export const run = (
  command: string,
  args: ReadonlyArray<string>,
  options: RunOptions = {}
): Promise<string> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"]
    })
    let output = ""
    let errors = ""
    child.stdout?.on("data", (chunk) => (output += String(chunk)))
    child.stderr?.on("data", (chunk) => (errors += String(chunk)))
    child.stdin?.on("error", () => undefined)
    child.once("error", reject)
    child.once("close", (code) => {
      if (code === 0) return resolve(output)
      reject(
        new Error(
          `${command} ${args.slice(0, 2).join(" ")} exited with ${code}: ${errors.trim().slice(-2_000)}`
        )
      )
    })
    child.stdin?.end(options.input)
  })
