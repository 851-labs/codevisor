import { spawn } from "node:child_process"
import { once } from "node:events"
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { join, resolve } from "node:path"

const output = resolve("build/cef")
const binary = join(output, "CodevisorProbe.app/Contents/MacOS/CodevisorProbe")
const site = createServer((request, response) => {
  const seed = request.url === "http://fixture.test/seed"
  if (!seed && request.url !== "http://fixture.test/check") {
    response.writeHead(404).end()
    return
  }
  const cookies = new Set(request.headers.cookie?.split("; "))
  const ready = seed || (cookies.has("fixture=present") && cookies.has("transient=present"))
  if (seed)
    response.setHeader("Set-Cookie", [
      "fixture=present; Max-Age=7200; Path=/; HttpOnly; SameSite=Lax",
      "transient=present; Path=/; HttpOnly; SameSite=Lax"
    ])
  response.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" })
  response.end(`<title>${ready ? "Fixture ready" : "Missing state"}</title>
<body style="background:#1b4949;color:white;font:56px system-ui;padding:80px">Local browser fixture</body>`)
})

async function run(home, route) {
  const process = spawn(
    binary,
    [
      "--use-mock-keychain",
      "--disable-background-networking",
      "--disable-component-update",
      "--no-first-run"
    ],
    {
      stdio: "inherit",
      timeout: 100000,
      env: {
        PATH: "/usr/bin:/bin",
        HOME: home,
        CFFIXED_USER_HOME: home,
        TMPDIR: home + "/",
        MISO_BACKGROUND: "1",
        MallocNanoZone: "0",
        FIXTURE_ROUTE: route,
        FIXTURE_PORT: String(site.address().port)
      }
    }
  )
  const [code, signal] = await once(process, "exit")
  if (code !== 0) throw new Error(`${route} failed (${signal ?? code})`)
}

const root = await mkdtemp(join(output, "browser-fixture-"))
try {
  site.listen(0, "127.0.0.1")
  await once(site, "listening")
  const seed = join(root, "seed")
  const check = join(root, "check")
  await mkdir(seed)
  await run(seed, "seed")
  await cp(join(seed, "Client"), join(check, "Client"), {
    recursive: true,
    filter: (file) => !file.split("/").at(-1).startsWith("Singleton")
  })
  await run(check, "check")
  const before = await readFile(join(seed, "page.png"))
  const after = await readFile(join(check, "page.png"))
  if (!before.equals(after)) throw new Error("The restored page snapshot differs from Swift")
  await cp(join(seed, "page.png"), join(output, "swift.png"))
  await cp(join(check, "page.png"), join(output, "page.png"))
  console.log("Swift profile copy retained both cookies")
} finally {
  site.close()
  await rm(root, { recursive: true, force: true, maxRetries: 10 })
}
