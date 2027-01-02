import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import { createServer as createSecureServer } from "node:https"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"

const run = promisify(execFile)
const program = resolve(process.argv[2])
const dialer = resolve(process.argv[3])
const openssl = "C:\\Program Files\\Git\\usr\\bin\\openssl.exe"
const internetSettings = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"
const FAILED = -1
const UNTRUSTED = 60
const PUBLIC_PAGE = "https://github.com/851-labs"
const work = mkdtempSync(join(tmpdir(), "https-"))

const asked = []
const answers = {
  "/ok": (response) => response.writeHead(200, { "X-Answer": "yes" }).end("fine"),
  "/no": (response) => response.writeHead(401, { "WWW-Authenticate": "NTLM" }).end("{}"),
  "/large": (response) => response.end("x".repeat(5 << 20)),
  "/moved": (response) => response.writeHead(302, { Location: "/ok" }).end(),
  "/gone": (response) => response.socket.destroy(),
  "/silent": () => {}
}
const local = createServer((request, response) => {
  let body = ""
  request.on("data", (part) => (body += part))
  request.on("end", () => {
    asked.push({ path: request.url, test: request.headers["x-test"], agent: request.headers["user-agent"], body })
    answers[request.url](response)
  })
})
const origin = await listening(local, "http")

const began = Date.now()
assert.deepEqual(await ask(Object.keys(answers).map((path) => origin + path)), [
  "0 200 4 yes",
  "0 401 2",
  "too large",
  "0 302 0",
  `${FAILED} 0 0`,
  `${FAILED} 0 0`
])
assert.ok(Date.now() - began < 20_000, "a server that says nothing holds the worker")
assert.deepEqual(asked.map(({ path }) => path), Object.keys(answers))
assert.ok(asked.every(({ test, agent, body }) => test === "sent" && agent === undefined && body === '{"one":1}\ntwo'))

execFileSync(openssl, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost", "-keyout", join(work, "key.pem"), "-out", join(work, "certificate.pem")], { stdio: "ignore", env: { ...process.env, MSYS2_ARG_CONV_EXCL: "*" } })
const unknown = createSecureServer({ key: readFileSync(join(work, "key.pem")), cert: readFileSync(join(work, "certificate.pem")) }, (_, response) => response.end("read"))
const secured = await listening(unknown, "https")
assert.deepEqual(await ask([`${secured.replace("127.0.0.1", "localhost")}/`]), [`${UNTRUSTED} 0 0`])

const isTrusted = (line) => /^0 \d{3} /.test(line)
assert.ok(isTrusted((await ask([PUBLIC_PAGE]))[0]), "Windows doesn't trust a public certificate")

assert.ok(await isReached(), "the line to a server doesn't open")

const through = []
let wantsPassword = false
const PROXIED = `${new URL(PUBLIC_PAGE).host}:443`
const proxy = createServer((_, response) => {
  through.push("script")
  response.setHeader("Content-Type", "application/x-ns-proxy-autoconfig")
  response.end(`function FindProxyForURL() { return "PROXY ${new URL(proxied).host}" }`)
})
proxy.on("connect", (request, socket, head) => {
  if (request.url === PROXIED) through.push(request.url)
  if (wantsPassword) {
    socket.end("HTTP/1.1 407 No\r\nContent-Length: 0\r\n\r\n")
    return
  }
  const [host, port] = request.url.split(":")
  const other = connect(Number(port), host, () => {
    socket.write("HTTP/1.1 200 OK\r\n\r\n")
    other.write(head)
    other.pipe(socket).pipe(other)
  })
  for (const end of [other, socket]) end.on("error", () => end.destroy())
})
const proxied = await listening(proxy, "http")
const { host } = new URL(proxied)
const settings = ["ProxyEnable", "ProxyServer", "ProxyOverride", "AutoConfigURL"].map((name) => ({ name, before: setting(name) }))
try {
  change("ProxyServer", "REG_SZ", host)
  change("ProxyEnable", "REG_DWORD", "1")
  assert.ok(isTrusted((await ask([PUBLIC_PAGE]))[0]), "nothing comes back through the proxy of Windows")
  assert.deepEqual(through.splice(0), [PROXIED])

  assert.ok(await isReached(), "the line doesn't go through the proxy")
  change("ProxyServer", "REG_SZ", `http=127.0.0.1:9;https=${host}`)
  assert.ok(await isReached(), "the line doesn't find the proxy for what is encrypted")
  assert.deepEqual(through.splice(0), [PROXIED, PROXIED])

  wantsPassword = true
  assert.ok(!(await isReached()), "the line goes around a proxy that says no")
  wantsPassword = false
  change("ProxyOverride", "REG_SZ", "*.example;github.*")
  through.length = 0
  assert.ok(await isReached(), "an exception isn't reached")
  assert.deepEqual(through, [])

  change("ProxyEnable", "REG_DWORD", "0")
  change("AutoConfigURL", "REG_SZ", `${proxied}/proxy.pac`)
  assert.ok(await isReached(), "the line doesn't follow the script")
  assert.equal(through.at(-1), PROXIED)
} finally {
  for (const { name, before } of settings) {
    if (before) change(name, before.type, before.value)
    else forget(name)
  }
}

for (const server of [local, unknown, proxy]) {
  server.close()
  server.closeAllConnections()
}
rmSync(work, { recursive: true, force: true })
console.log("HTTPS and lines work with the certificates and the proxy of Windows")

async function ask(urls) {
  const { stdout } = await run(program, urls)
  return stdout.trimEnd().split(/\r?\n/).map((line) => (line.startsWith("-1 200 ") ? "too large" : line.trim()))
}

function listening(server, scheme) {
  return new Promise((ready) => server.listen(0, "127.0.0.1", () => ready(`${scheme}://127.0.0.1:${server.address().port}`)))
}

async function isReached() {
  const page = new URL(PUBLIC_PAGE)
  const { stdout } = await run(dialer, [page.origin, page.pathname])
  return /^HTTP\/1\.1 \d{3} /.test(stdout)
}

function setting(name) {
  try {
    const shown = execFileSync("reg.exe", ["query", internetSettings, "/v", name], { stdio: ["ignore", "pipe", "ignore"] })
    const [, type, value] = /(REG_\w+) +(.*?)\r?\n/.exec(shown.toString())
    return { type, value: type === "REG_DWORD" ? String(Number(value)) : value }
  } catch {
    return undefined
  }
}

function change(name, type, value) {
  execFileSync("reg.exe", ["add", internetSettings, "/v", name, "/t", type, "/d", value, "/f"], { stdio: "ignore" })
}

function forget(name) {
  execFileSync("reg.exe", ["delete", internetSettings, "/v", name, "/f"], { stdio: "ignore" })
}
