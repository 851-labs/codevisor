import { execFileSync, spawn } from "node:child_process"
import { X509Certificate } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import { createServer } from "node:https"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { onTestFinished } from "vitest"
import { WebSocketServer, type WebSocket } from "ws"

import { parsed, portOf } from "./reading.js"
import type { StandInContainers } from "./stand-in-sandboxes.js"

function tool(name: string) {
  const programs = process.env["ProgramFiles"]
  if (process.platform === "win32" && programs) {
    const bundled = join(programs, "Git/usr/bin", name + ".exe")
    if (existsSync(bundled)) return bundled
  }
  return name
}

const NAME_ON_CERTIFICATE = "orchard-controller"
const TOKEN = "orchard-token"
const REQUEST = "req -x509 -newkey rsa:2048 -nodes -days 2".split(" ")
const VMS_RESOURCE = "org.cirruslabs.tart-vms"
const VM_PATH = /^\/v1\/vms\/([^/]+)$/
const EXEC_PATH = /^\/v1\/vms\/([^/]+)\/exec$/

interface Vm {
  readonly name: string
  readonly image: string
  readonly username: string
}

interface Input {
  readonly type: string
  readonly data: string
}

export const openOrchard = async (containers: StandInContainers) => {
  const vms = new Map<string, Vm>()
  const calls: Array<string> = []
  let version = "0.51.0"
  let isPaused = false

  const answer = async (request: IncomingMessage): Promise<[number, unknown?]> => {
    const path = request.url ?? ""
    calls.push(`${request.method} ${path}`)
    if (request.headers.authorization !== authorization("codevisor", TOKEN)) {
      return [401, { message: "unknown service account" }]
    }
    if (path === "/v1/controller/info") return [200, { version }]
    if (path === "/v1/workers") return [200, [worker("mini", 2, isPaused)]]
    if (path === "/v1/vms" && request.method === "GET") return [200, [...vms.values()].map(shown)]
    if (path === "/v1/vms") return create(parsed<Vm>(await textOf(request)))

    const name = decodeURIComponent(VM_PATH.exec(path)?.[1] ?? "")
    const vm = vms.get(name)
    if (vm === undefined) return [404]
    if (request.method === "DELETE") {
      vms.delete(name)
      containers.command(["delete", "--force", name])
      return [200]
    }
    return [200, shown(vm)]
  }

  const create = (vm: Vm): [number, unknown] => {
    vms.set(vm.name, vm)
    const size = "--memory 8G --cpus 4".split(" ")
    containers.command(["run", "--name", vm.name, ...size, vm.image, "sleep", "infinity"])
    return [200, shown(vm)]
  }

  const reply = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const [status, body] = await answer(request)
    response.writeHead(status, { "content-type": "application/json" })
    response.end(body === undefined ? "" : JSON.stringify(body))
  }

  const { key, cert, fingerprint } = selfSigned()
  const server = createServer({ key, cert }, (request, response) => void reply(request, response))
  const sockets = new WebSocketServer({ server })
  sockets.on("connection", (socket, request) => {
    const url = new URL(request.url ?? "", "https://localhost")
    const name = decodeURIComponent(EXEC_PATH.exec(url.pathname)?.[1] ?? "")
    runIn(socket, containers.program, name, url.searchParams.get("command") ?? "")
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  onTestFinished(() => {
    sockets.close()
    server.close()
    server.closeAllConnections()
  })

  return {
    account: {
      controllerUrl: `https://127.0.0.1:${portOf(server)}`,
      serviceAccountName: "codevisor",
      serviceAccountToken: TOKEN,
      certificateFingerprint: fingerprint
    },
    calls,
    vms: () => [...vms.values()],
    pause: () => {
      isPaused = true
    },
    becomeVersion: (next: string) => {
      version = next
    }
  }
}

const authorization = (name: string, token: string) =>
  `Basic ${Buffer.from(`${name}:${token}`).toString("base64")}`

const worker = (name: string, slots: number, isPaused: boolean) => ({
  name,
  scheduling_paused: isPaused,
  resources: { [VMS_RESOURCE]: slots }
})

const shown = (vm: Vm) => ({
  ...vm,
  status: "running",
  worker: "mini",
  resources: { [VMS_RESOURCE]: 1 }
})

const textOf = async (request: IncomingMessage): Promise<string> => {
  const parts: Array<Buffer> = []
  for await (const part of request) parts.push(Buffer.from(part))
  return Buffer.concat(parts).toString()
}

const runIn = (socket: WebSocket, program: string, name: string, command: string): void => {
  const script = `exec "$0" exec --interactive "$1" ${command}`
  const windows = process.platform === "win32"
  const shell = windows ? tool("sh") : "/bin/sh"
  const child = spawn(shell, ["-c", script, program, name], {
    env: windows ? { ...process.env, MSYS2_ARG_CONV_EXCL: "*", STAND_IN_SHELL: shell } : process.env
  })
  const tell = (frame: object) => socket.send(JSON.stringify(frame))
  child.stdout.on("data", (data: Buffer) => tell({ type: "stdout", data: data.toString("base64") }))
  child.stderr.on("data", (data: Buffer) => tell({ type: "stderr", data: data.toString("base64") }))
  child.stdin.on("error", () => undefined)
  child.on("close", (code) => tell({ type: "exit", exit: { code: code ?? 1 } }))
  socket.on("message", (data: Buffer) => {
    const bytes = Buffer.from(parsed<Input>(data.toString()).data, "base64")
    if (bytes.length === 0) child.stdin.end()
    else child.stdin.write(bytes)
  })
  socket.on("close", () => child.kill())
}

const selfSigned = () => {
  const folder = mkdtempSync(join(tmpdir(), "cvs-orchard-"))
  const [keyFile, certFile] = [join(folder, "key.pem"), join(folder, "cert.pem")]
  const about = ["-subj", `/CN=${NAME_ON_CERTIFICATE}`]
  const reachedAs = ["-addext", `subjectAltName=DNS:${NAME_ON_CERTIFICATE}`]
  const files = ["-keyout", keyFile, "-out", certFile]
  execFileSync(tool("openssl"), [...REQUEST, ...about, ...reachedAs, ...files], { stdio: "ignore" })
  const cert = readFileSync(certFile, "utf8")
  const fingerprint = new X509Certificate(cert).fingerprint256.replaceAll(":", " ")
  const key = readFileSync(keyFile, "utf8")
  rmSync(folder, { recursive: true, force: true })
  return { key, cert, fingerprint }
}
