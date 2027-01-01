import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { cp, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { join, resolve } from "node:path"

const output = resolve("build/cef")
const binary = join(output, "CodevisorProbe.app/Contents/MacOS/CodevisorProbe")
let phase
const site = createServer((request, response) => {
  if (request.url === "http://fixture.test/words") {
    if (request.headers.cookie) response.writeHead(403).end()
    else response.writeHead(200).end("words")
    return
  }
  const path = phase === "seed" || phase === "rollback" ? phase : "check"
  if (request.url !== `http://fixture.test/${path}`) {
    response.writeHead(404).end()
    return
  }
  const cookies = new Set(request.headers.cookie?.split("; "))
  const retained = cookies.has("fixture=present") && cookies.has("transient=present")
  const updated = cookies.has("updated=by-client")
  const expectUpdate = phase === "rollback" || phase === "relaunch"
  const ready = phase === "seed" || (retained && (phase === "adapter" || updated === expectUpdate))
  if (phase === "adapter" && ready)
    response.setHeader("Set-Cookie", "updated=by-client; Max-Age=7200; Path=/; HttpOnly; SameSite=Lax")
  if (phase === "seed")
    response.setHeader("Set-Cookie", [
      "fixture=present; Max-Age=7200; Path=/; HttpOnly; SameSite=Lax",
      "transient=present; Path=/; HttpOnly; SameSite=Lax"
    ])
  response.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" })
  response.end(`<title>${ready ? "Fixture ready" : "Missing state"}</title>
<body style="background:#1b4949;color:white;font:56px system-ui;padding:80px">Local browser fixture</body>`)
})

let isolated = 0
const second = createServer((request, response) => {
  const words = request.url === "http://fixture.test/words"
  if (!words && request.url !== "http://fixture.test/other") return response.writeHead(404).end()
  const fixture = Buffer.from("second:fixture").toString("base64")
  if (request.headers["proxy-authorization"] !== `Basic ${fixture}`) {
    return response.writeHead(407, { "Proxy-Authenticate": 'Basic realm="fixture"' }).end()
  }
  if (request.headers.cookie) return response.writeHead(403).end()
  if (words) return response.writeHead(200).end("words")
  isolated++
  response.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" })
  return response.end("<title>Fixture ready</title>Other machine")
})

async function run(home, route) {
  phase = route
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
        SECOND_PORT: String(second.address().port),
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
  second.listen(0, "127.0.0.1")
  await once(second, "listening")
  const seed = join(root, "seed")
  const check = join(root, "check")
  const client = join(root, "client")
  await mkdir(seed)
  await run(seed, "seed")
  for (const home of [check, client]) {
    await cp(join(seed, "Client"), join(home, "Client"), {
      recursive: true,
      filter: (file) => !file.split("/").at(-1).startsWith("Singleton")
    })
  }
  await run(check, "check")
  const before = await readFile(join(seed, "page.png"))
  const after = await readFile(join(check, "page.png"))
  if (!before.equals(after)) throw new Error("The restored page snapshot differs from Swift")
  await cp(join(seed, "page.png"), join(output, "swift.png"))
  await cp(join(check, "page.png"), join(output, "page.png"))
  const original = join(root, "original")
  await rename(binary, original)
  await rename(join(output, "adapter"), binary)
  execFileSync("codesign", ["-f", "-s", "-", "--timestamp=none", join(output, "CodevisorProbe.app")])
  await run(client, "adapter")
  await run(client, "relaunch")
  if (isolated !== 4) throw new Error("Missing isolated requests on the second proxy")
  await rename(original, binary)
  execFileSync("codesign", ["-f", "-s", "-", "--timestamp=none", join(output, "CodevisorProbe.app")])
  await run(client, "rollback")
  await run(seed, "check")
  console.log("Swift read the client's update after rollback. The source and second profile stayed isolated.")
} finally {
  second.close()
  site.close()
  await rm(root, { recursive: true, force: true, maxRetries: 10 })
}
