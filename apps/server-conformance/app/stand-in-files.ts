import type { StandInSandbox } from "./stand-in-sandbox.js"

export const storedFiles = (sandbox: Pick<StandInSandbox, "cloud" | "project">) => {
  const prefix = `/api/machine/sandboxes/${sandbox.project.sandboxId}/files/`
  const stored = new Map<string, Buffer>()
  const reads: Array<string> = []
  sandbox.cloud.answers.unshift(({ method, path, raw }) => {
    if (!path.startsWith(prefix)) return undefined
    const name = path.slice(prefix.length)
    if (method !== "GET") {
      stored.set(name, raw)
      return { status: 204, value: Buffer.alloc(0) }
    }
    reads.push(name)
    const bytes = stored.get(name)
    return bytes === undefined ? { status: 404, value: {} } : { value: bytes }
  })
  return { stored, reads }
}
