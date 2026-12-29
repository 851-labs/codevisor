import { MissingAttachment } from "./upload-rules.mjs"

export async function read(
  port,
  route,
  limit = 16 * 1024 * 1024,
  signal = AbortSignal.timeout(5000)
) {
  const response = await fetch("http://127.0.0.1:" + port + "/v1/" + route, {
    redirect: "error",
    signal
  })
  const setup = /^projects\/[a-z0-9_-]+\/worktree-setups\/[a-z0-9_-]+$/i.test(route)
  if (!response.ok || (setup && response.status !== 200)) {
    await response.body?.cancel()
    const error = new Error("Worktree request failed")
    if (setup) error.status = response.status
    throw error
  }
  return readJson(response, limit)
}

export async function readJson(response, limit) {
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > limit) throw new Error("Worktree response too large")
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"))
}

export class UnsentPrompt extends Error {}

export function worktreeWriter(record, live, stop, checkMachine) {
  return async function write(method, path, body, validate) {
    if (!live) throw new Error("Read-only worktree")
    stop.signal.throwIfAborted()
    const prompt = method === "POST" && /^sessions\/[a-z0-9_-]+\/prompt$/i.test(path)
    const answer =
      method === "POST" && /^(sessions\/[a-z0-9_-]+)\/questions\/[^/?#]+\/answer$/i.exec(path)
    try {
      if (answer && !validate) throw new Error("Question check required")
      await checkMachine()
      if (validate) {
        if (!prompt && !answer) throw new Error("Invalid chat action")
        const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(7000)])
        const current = (target) => read(record.port, target, undefined, signal)
        if (answer) validate(await current(answer[1]))
        else {
          const session = path.slice(0, -"/prompt".length)
          const [navigation, queue, page] = await Promise.all([
            current("navigation"),
            current(session + "/queue"),
            current(session)
          ])
          validate(page, { navigation, queue })
        }
        signal.throwIfAborted()
      }
    } catch (error) {
      if (prompt) throw new UnsentPrompt("Chat changed before sending", { cause: error })
      throw error
    }
    const request = {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(30000)]),
      redirect: "error"
    }
    const response = await fetch("http://127.0.0.1:" + record.port + "/v1/" + path, request)
    let allowed = method === "POST" && path === "projects" ? [201] : [200, 201]
    if (
      method === "PATCH" ||
      path === "sessions/wait" ||
      path.endsWith("/archive") ||
      /^sessions\/[a-z0-9_-]+\/(?:read|unread)$/i.test(path)
    )
      allowed = [200]
    else if (answer || prompt || /^projects\/[a-z0-9_-]+\/worktree-setups$/i.test(path))
      allowed = [202]
    if (prompt && response.status === 422 && body.attachments?.length) {
      const result = await readJson(response, 64 * 1024)
      await checkMachine()
      stop.signal.throwIfAborted()
      const missing = body.attachments.find(
        ({ fileId }) => result?.error === "Unknown attachment file: " + fileId
      )
      if (missing) throw new MissingAttachment(missing.fileId)
      throw new Error("No worktree confirmation")
    }
    if (!allowed.includes(response.status)) {
      await response.body?.cancel()
      throw Object.assign(new Error("No worktree confirmation"), { status: response.status })
    }
    const data = await readJson(response, prompt || answer ? 64 * 1024 : 1024 * 1024)
    await checkMachine()
    stop.signal.throwIfAborted()
    return data
  }
}
