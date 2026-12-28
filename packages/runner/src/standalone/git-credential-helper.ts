import { once } from "node:events"
import { lstat, mkdir, rename, unlink, writeFile } from "node:fs/promises"
import { createServer, type IncomingMessage } from "node:http"
import { dirname, join, resolve } from "node:path"

const maxRequestBytes = 16_384
const maxSocketBytes = process.platform === "darwin" ? 103 : 107
const declined = "quit=true\n\n"

export interface GitHelper {
  readonly config: string
  readonly close: () => Promise<void>
}

type Token = (signal: AbortSignal) => Promise<string | undefined>

export const openGitHelper = async (
  dataDir: string,
  repoUrl: string,
  token: Token
): Promise<GitHelper> => {
  const repository = githubPath(repoUrl)
  const path = await privateSocket(dataDir)
  const config = await writeConfig(path, repoUrl)
  const lifetime = new AbortController()
  const server = createServer((request, response) => {
    response.setHeader("Cache-Control", "no-store")
    void credential(request, repository, token, lifetime.signal).then(
      (result) => response.end(result),
      () => response.end(declined)
    )
  })
  server.listen(path)
  await once(server, "listening")
  server.unref()

  return {
    config,
    close: async () => {
      lifetime.abort()
      const closed = once(server, "close")
      server.close()
      server.closeAllConnections()
      await closed
    }
  }
}

const githubPath = (url: string) => {
  const match = /^https:\/\/github\.com\/([a-z0-9_.-]+\/[a-z0-9_.-]+)\/?$/i.exec(url)
  const path = match?.[1]
  if (!path || path.split("/").some((part) => part === "." || part === ".."))
    throw new Error("Invalid runner repository")
  return path.toLowerCase()
}

const privateSocket = async (dataDir: string) => {
  const folder = resolve(dataDir, "git")
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const info = await lstat(folder)
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
    throw new Error("Git credentials need a private directory owned by the runner")

  const path = join(folder, "auth.sock")
  if (Buffer.byteLength(path) > maxSocketBytes) throw new Error("Git socket path is too long")
  const previous = await lstat(path).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code !== "ENOENT") throw cause
    return undefined
  })
  if (previous?.isSocket()) await unlink(path)
  return path
}

const writeConfig = async (path: string, repoUrl: string) => {
  const url = JSON.stringify(repoUrl.replace(/\/$/, ""))
  const contents = [
    "[http " + url + "]",
    "  followRedirects = false",
    "[credential " + url + "]",
    "  useHttpPath = true",
    "  helper =",
    "  helper = " + JSON.stringify(helperCommand(path)),
    ""
  ].join("\n")
  const config = join(dirname(path), "github.config")
  const temporary = config + "." + crypto.randomUUID()
  await writeFile(temporary, contents, { mode: 0o600, flag: "wx" })
  await rename(temporary, config)
  return config
}

const helperCommand = (path: string) => {
  const socket = "'" + path.replaceAll("'", "'\\''") + "'"
  const request =
    "curl -q -fs --noproxy '*' --unix-socket " + socket + " --data-binary @- http://localhost/get"
  return '!f() { if test "$1" = get; then ' + request + " || echo quit=true; fi; }; f"
}

const credential = async (
  request: IncomingMessage,
  repository: string,
  token: Token,
  signal: AbortSignal
) => {
  if (request.method !== "POST" || request.url !== "/get") return declined
  const fields = await readFields(request)
  if (!matchesRepository(fields, repository)) return declined

  const secret = await token(signal)
  if (!secret || !/^[!-~]+$/.test(secret)) return declined
  return "username=x-access-token\npassword=" + secret + "\n\n"
}

const readFields = async (request: IncomingMessage) => {
  let input = ""
  request.setEncoding("utf8")
  for await (const chunk of request) {
    input += chunk
    if (input.length > maxRequestBytes) throw new Error("Git credential request too large")
  }
  const fields = new Map<string, string>()
  for (const line of input.split("\n")) {
    if (line === "") break
    const separator = line.indexOf("=")
    const key = line.slice(0, separator)
    if (separator < 1 || fields.has(key)) throw new Error("Invalid Git credential request")
    if (!key.endsWith("[]")) fields.set(key, line.slice(separator + 1))
  }
  return fields
}

const matchesRepository = (fields: Map<string, string>, repository: string) =>
  fields.get("protocol") === "https" &&
  fields.get("host")?.toLowerCase() === "github.com" &&
  fields.get("path")?.replace(/\/$/, "").toLowerCase() === repository
