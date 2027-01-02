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

const through = []
const proxy = createServer()
proxy.on("connect", (request, socket, head) => {
  through.push(request.url)
  const [host, port] = request.url.split(":")
  const other = connect(Number(port), host, () => {
    socket.write("HTTP/1.1 200 OK\r\n\r\n")
    other.write(head)
    other.pipe(socket).pipe(other)
  })
  for (const end of [other, socket]) end.on("error", () => end.destroy())
})
const proxied = await listening(proxy, "http")
setProxy(1, new URL(proxied).host)
try {
  assert.ok(isTrusted((await ask([PUBLIC_PAGE]))[0]), "nothing comes back through the proxy of Windows")
} finally {
  setProxy(0, "")
}
assert.deepEqual(through, ["github.com:443"])

for (const server of [local, unknown, proxy]) {
  server.close()
  server.closeAllConnections()
}
rmSync(work, { recursive: true, force: true })
console.log("HTTPS works with the certificates and the proxy of Windows")

async function ask(urls) {
  const { stdout } = await run(program, urls)
  return stdout.trimEnd().split(/\r?\n/).map((line) => (line.startsWith("-1 200 ") ? "too large" : line.trim()))
}

function listening(server, scheme) {
  return new Promise((ready) => server.listen(0, "127.0.0.1", () => ready(`${scheme}://127.0.0.1:${server.address().port}`)))
}

function setProxy(isOn, host) {
  changeSetting("ProxyServer", "REG_SZ", host)
  changeSetting("ProxyEnable", "REG_DWORD", String(isOn))
}

function changeSetting(name, type, value) {
  execFileSync("reg.exe", ["add", internetSettings, "/v", name, "/t", type, "/d", value, "/f"], { stdio: "ignore" })
}
