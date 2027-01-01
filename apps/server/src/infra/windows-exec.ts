import type { ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { closeSync, openSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const INLINE_BYTES = 14_000

export const launchWindowsCommand = <Child extends ChildProcess>(
  command: string,
  launch: (source: string) => Child
): Child => {
  if (Buffer.byteLength(command) <= INLINE_BYTES) return launch(command)
  const path = join(tmpdir(), "codevisor-exec-" + randomUUID() + ".ps1")
  const file = openSync(path, "wx", 0o600)
  const remove = (remaining = 4): void => {
    try {
      rmSync(path, { force: true })
    } catch {
      if (remaining > 0) setTimeout(() => remove(remaining - 1), 100).unref()
    }
  }
  try {
    try {
      writeFileSync(file, command)
    } finally {
      closeSync(file)
    }
    const quoted = path.replaceAll("'", "''")
    const child = launch(`& ([ScriptBlock]::Create([IO.File]::ReadAllText('${quoted}')))`)
    child.once("close", () => remove())
    return child
  } catch (cause) {
    remove()
    throw cause
  }
}
