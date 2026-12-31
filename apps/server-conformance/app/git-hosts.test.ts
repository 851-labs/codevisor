import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync
} from "node:fs"
import { createServer } from "node:http"
import { dirname, join } from "node:path"

import { testCheckouts } from "@codevisor/server/src/test-support-stubs.js"
import { startWithApp, makeServices, jsonRequest } from "@codevisor/server/src/test-support.js"
import { field } from "@codevisor/server/src/unknown-values.js"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { portOf } from "./reading.js"
import { setForTest, temporaryHome } from "./stand-in-server.js"

const SLOW = { timeout: 15_000, interval: 50 }
const VERSION = "9.1.0"
const RELEASES = "/cli/cli/releases"

const GH = `
case "$1 $2" in
  "--version "*) echo "gh version ${VERSION} (2026-10-01)" ;;
  "auth status") [ -f "$GH_CONFIG_DIR/token" ] && echo "Logged in to github.com account octocat" && exit 0; exit 1 ;;
  "auth setup-git") : > "$GH_CONFIG_DIR/git" ;;
  "auth login")
    case "$*" in
      *--with-token*)
        read token
        [ "$token" = "bad-token" ] && echo "error validating token: $token is not valid" >&2 && exit 1
        printf %s "$token" > "$GH_CONFIG_DIR/token" ;;
      *)
        printf "First copy your one-time code: AB12-CD34\\nhttps://github.com/login/device"
        while [ ! -f "$GH_CONFIG_DIR/go" ]; do /bin/sleep 0.05; done
        printf signed > "$GH_CONFIG_DIR/token" ;;
    esac ;;
esac`

const archive = (folder: string, script: string) => {
  const name = `gh_${VERSION}_macOS_${process.arch === "arm64" ? "arm64" : "amd64"}`
  mkdirSync(join(folder, name, "bin"), { recursive: true })
  const program = join(folder, name, "bin", "gh")
  writeFileSync(program, `#!/bin/sh${script}\n`)
  chmodSync(program, 0o755)
  execFileSync("/usr/bin/zip", ["-qr", `${name}.zip`, name], { cwd: folder })
  const bytes = readFileSync(join(folder, `${name}.zip`))
  return { name: `${name}.zip`, bytes, sha256: createHash("sha256").update(bytes).digest("hex") }
}

const releaseSite = async (script: string, checksum?: string) => {
  const file = archive(temporaryHome(), script)
  const asked: Array<string> = []
  const site = createServer((request, response) => {
    const path = request.url ?? ""
    asked.push(path)
    if (path === `${RELEASES}/latest`)
      return response.writeHead(302, { location: `${RELEASES}/tag/v${VERSION}` }).end()
    if (path === `${RELEASES}/tag/v${VERSION}`) return response.end("release page")
    if (path.endsWith("_checksums.txt"))
      return response.end(`${checksum ?? file.sha256}  ${file.name}\n`)
    if (path.endsWith(file.name)) return response.end(file.bytes)
    return response.writeHead(404).end()
  })
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve))
  onTestFinished(() => {
    site.closeAllConnections()
    site.close()
  })
  return { gh: `http://127.0.0.1:${portOf(site)}${RELEASES}`, asked }
}

const startMachine = async (cliReleases: Readonly<Record<string, string>>) => {
  const home = temporaryHome()
  const config = join(home, "gh")
  mkdirSync(config)
  const env = { HOME: home, PATH: mkdtempSync(join(home, "bin-")), GH_CONFIG_DIR: config }
  const { services } = await makeServices("server-a")
  setForTest("BLOOD_SERVER_CLI_RELEASES", JSON.stringify(cliReleases))
  const server = await startWithApp({ ...services, checkouts: testCheckouts(env) })
  const ask = async (method: string, path: string, body?: unknown) =>
    jsonRequest(server, path, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
  return { ask, home, config, tools: join(dirname(services.attachments.root), "tools") }
}

type Machine = Awaited<ReturnType<typeof startMachine>>

const begin = async ({ ask }: Machine) =>
  (await ask("POST", "/v1/git/auth/login", { host: "GitHub.com " })).body

const settled = async ({ ask }: Machine, flow: unknown) =>
  vi.waitFor(async () => {
    const { body } = await ask("GET", `/v1/git/auth/login/${String(field(flow, "id"))}`)
    expect(["starting", "waiting"]).not.toContain(field(body, "state"))
    return body
  }, SLOW)

const messageFrom = async (machine: Machine) =>
  field(await settled(machine, await begin(machine)), "message")

describe.runIf(process.platform === "darwin")("signing in to a git host", () => {
  it("installs a missing CLI once its checksum matches, then relays its code", async () => {
    const site = await releaseSite(GH)
    const machine = await startMachine({ gh: site.gh })

    const started = await begin(machine)
    expect(started).toMatchObject({ host: "github.com", provider: "github" })
    const flow = await vi.waitFor(async () => {
      const { body } = await machine.ask(
        "GET",
        `/v1/git/auth/login/${String(field(started, "id"))}`
      )
      expect(body).toMatchObject({
        state: "waiting",
        userCode: "AB12-CD34",
        verificationUrl: "https://github.com/login/device"
      })
      return body
    }, SLOW)
    expect(field(flow, "installing")).toBeUndefined()
    writeFileSync(join(machine.config, "go"), "")

    expect(await settled(machine, started)).toMatchObject({ state: "complete", account: "octocat" })
    expect(existsSync(join(machine.config, "git"))).toBe(true)
    expect(readdirSync(machine.tools).toSorted()).toEqual(["bin", "gh"])
    expect(readdirSync(join(machine.tools, "gh"))).toEqual([VERSION])
    expect((await machine.ask("GET", "/v1/git/auth/status?host=github.com")).body).toEqual({
      host: "github.com",
      provider: "github",
      cli: "gh",
      supported: true,
      cliInstalled: true,
      signedIn: true,
      account: "octocat",
      copiesToSandboxes: true
    })
  })

  it("explains a download that doesn't match its checksum or can't be reached", async () => {
    const wrong = await startMachine({ gh: (await releaseSite(GH, "0".repeat(64))).gh })
    const offline = await startMachine({ gh: `http://127.0.0.1:9${RELEASES}` })
    const broken = await startMachine({ gh: (await releaseSite("\nexit 1")).gh })

    expect(await messageFrom(wrong)).toBe("The GitHub CLI download didn't match its checksum.")
    expect(await messageFrom(offline)).toBe(
      "Couldn't download GitHub CLI. Check this machine's internet connection."
    )
    expect(await messageFrom(broken)).toBe("GitHub CLI was installed but doesn't run.")
  })

  it("copies sign-ins from another machine and never repeats a refused token", async () => {
    const site = await releaseSite(GH)
    const machine = await startMachine({ gh: site.gh })

    const refused = await machine.ask("PUT", "/v1/git/auth/sign-ins", {
      signIns: [
        { host: "github.com", token: "bad-token" },
        { host: "gitlab.com", token: "any" }
      ]
    })
    const applied = await machine.ask("PUT", "/v1/git/auth/sign-ins", {
      signIns: [{ host: "github.com", token: "good-token" }]
    })

    expect(refused.body).toEqual({
      applied: [
        {
          host: "github.com",
          signedIn: false,
          message: "error validating token: [token] is not valid"
        },
        {
          host: "gitlab.com",
          signedIn: false,
          message: "Copying a sign-in for gitlab.com isn't supported yet"
        }
      ]
    })
    expect(applied.body).toEqual({
      applied: [{ host: "github.com", signedIn: true, account: "octocat" }]
    })
    expect(readFileSync(join(machine.config, "token"), "utf8")).toBe("good-token")
    expect(existsSync(join(machine.home, ".local/bin/gh"))).toBe(true)
    expect(site.asked.filter((path) => path.endsWith(".zip"))).toHaveLength(1)
  })

  it("replaces an unfinished sign-in to the same host", async () => {
    const machine = await startMachine({ gh: (await releaseSite(GH)).gh })
    const first = await begin(machine)
    const second = await begin(machine)

    expect(await settled(machine, first)).toMatchObject({ state: "cancelled" })
    writeFileSync(join(machine.config, "go"), "")
    expect(await settled(machine, second)).toMatchObject({ state: "complete" })
  })
})
