import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"

import type {
  CodeExecutionResult,
  CodeExecutor,
  CodeExecutorOptions,
  CodeToolInvoker,
  CodeToolTarget,
  ExecuteCodeOptions
} from "@codevisor/automation/code-execution"
import { CodeExecutionToolError } from "@codevisor/automation/src/code-executor.js"

import { parsed, shaped } from "../app/reading.js"

export * from "@codevisor/automation/src/code-executor.js"

const program =
  process.env.CODEVISOR_BLOOD_SERVER ??
  fileURLToPath(new URL("../../../tmp/blood-server/bin/codevisor-server-dev", import.meta.url))
const cancelled = "QuickJS execution was cancelled"
const defaultBudgetMs = 30_000

interface Message {
  readonly id?: number
  readonly method?: string
  readonly params: Record<string, unknown>
}

type Listener = (message: Message | "exited") => void

class BloodSandbox {
  private readonly child: ChildProcessWithoutNullStreams = spawn(program, ["run-code"], {
    env:
      process.platform === "win32"
        ? { SystemRoot: process.env["SystemRoot"], LOCALAPPDATA: process.env["LOCALAPPDATA"] }
        : {}
  })
  private listener: Listener = () => undefined

  constructor() {
    createInterface({ input: this.child.stdout }).on("line", (line) =>
      this.listener(parsed<Message>(line))
    )
    this.child.on("exit", () => this.listener("exited"))
  }

  send(message: unknown): void {
    this.child.stdin.write(`${JSON.stringify(message)}\n`)
  }

  listen(listener: Listener): void {
    this.listener = listener
  }

  stop(): void {
    if (process.platform === "win32") {
      this.child.stdin.end()
      const force = setTimeout(() => this.child.kill("SIGKILL"), 2000)
      force.unref()
      this.child.once("exit", () => clearTimeout(force))
      return
    }
    this.child.kill("SIGKILL")
  }
}

const refusal = (cause: unknown): Record<string, unknown> => {
  if (!(cause instanceof CodeExecutionToolError)) return { message: "Internal tool error" }
  const { message, code, details } = cause
  return { message, code, details: details === undefined ? undefined : JSON.stringify(details) }
}

const serve = async (
  sandbox: BloodSandbox,
  invoker: CodeToolInvoker,
  id: number,
  { path, args, target }: Record<string, unknown>
): Promise<void> => {
  const call = {
    path: String(path),
    args,
    ...(target ? { target: shaped<CodeToolTarget>(target) } : {})
  }
  try {
    const value = await invoker.invoke(call)
    sandbox.send({ id, result: { json: JSON.stringify(value) } })
  } catch (cause) {
    sandbox.send({ id, error: refusal(cause) })
  }
}

const quietly = (act: () => void): void => {
  try {
    act()
  } catch {}
}

const execution = (
  sandbox: BloodSandbox,
  kind: string,
  budgetMs: number,
  code: string,
  invoker: CodeToolInvoker,
  options: ExecuteCodeOptions
): Promise<CodeExecutionResult & { isSpent?: boolean }> =>
  new Promise((resolve) => {
    const logs: Array<string> = []
    const cancel = () => resolve({ result: null, error: cancelled, logs, isSpent: true })
    if (options.signal?.aborted) return cancel()
    options.signal?.addEventListener("abort", cancel, { once: true })

    const heard: Record<string, (params: Record<string, unknown>, id: number) => void> = {
      call: (params, id) => void serve(sandbox, invoker, id, params),
      log: ({ line }) => {
        logs.push(String(line))
        quietly(() => options.onLog?.(String(line)))
      },
      status: ({ text }) => quietly(() => options.onStatus?.(String(text))),
      done: ({ value, output, error, isSpent }) =>
        resolve({
          result: error === undefined ? value : null,
          ...(output ? { output: shaped<ReadonlyArray<unknown>>(output) } : {}),
          ...(typeof error === "string" ? { error } : {}),
          logs,
          isSpent: isSpent === true
        })
    }
    sandbox.listen((message) => {
      if (message === "exited") {
        resolve({
          result: null,
          error: "The code sandbox stopped unexpectedly",
          logs,
          isSpent: true
        })
      } else heard[message.method ?? ""]?.(message.params, message.id ?? 0)
    })
    sandbox.send({ method: "run", params: { kind, code, context: options.context, budgetMs } })
  })

const withoutState = (
  finished: CodeExecutionResult & { isSpent?: boolean }
): CodeExecutionResult => {
  const { isSpent, ...result } = finished
  return isSpent === undefined ? finished : result
}

export const makeCodeExecutor = (options: CodeExecutorOptions = {}): CodeExecutor => ({
  execute: async (code, invoker, executeOptions = {}) => {
    const sandbox = new BloodSandbox()
    const budgetMs = options.activeTimeoutMs ?? defaultBudgetMs
    try {
      return withoutState(
        await execution(sandbox, "execute", budgetMs, code, invoker, executeOptions)
      )
    } finally {
      sandbox.stop()
    }
  }
})

export const makePersistentCodeExecutor = (
  sourceBuilder: (code: string) => string,
  options: CodeExecutorOptions = {}
): CodeExecutor & { close: () => Promise<void> } => {
  const kind = sourceBuilder.name === "buildBrowserReplSource" ? "browser" : "computer"
  let sandbox: BloodSandbox | undefined
  let tail: Promise<unknown> = Promise.resolve()
  const stop = () => {
    sandbox?.stop()
    sandbox = undefined
  }
  const run = async (
    code: string,
    invoker: CodeToolInvoker,
    executeOptions: ExecuteCodeOptions
  ): Promise<CodeExecutionResult> => {
    sandbox ??= new BloodSandbox()
    const budgetMs = options.activeTimeoutMs ?? defaultBudgetMs
    const result = await execution(sandbox, kind, budgetMs, code, invoker, executeOptions)
    if (result.isSpent !== true) return withoutState(result)
    stop()
    return { ...withoutState(result), error: `${result.error}. Computer Use bindings were reset.` }
  }
  return {
    execute: (code, invoker, executeOptions = {}) => {
      const cell = tail.then(() => run(code, invoker, executeOptions))
      tail = cell.catch(() => undefined)
      return cell
    },
    close: async () => {
      await tail
      stop()
    }
  }
}
