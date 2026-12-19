import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, parse } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath, pathToFileURL } from "node:url"

import { ALPN_CHANNELS, loadNet, MESSAGE_BINARY, MESSAGE_TEXT } from "@codevisor/net"
import { stopProcessTree } from "@codevisor/processes"
import { windowsPowerShell } from "@codevisor/processes/commands"
import {
  stdinWindowsCommand,
  windowsBatch,
  windowsLoopback,
  windowsPayload
} from "@codevisor/sandboxes/core"
import { trashWorktree } from "@codevisor/worktrees"

import { checkAutomation } from "./automation.mjs"
import { checkSharing } from "./screen.mjs"

const root = fileURLToPath(new URL("../../../../", import.meta.url))
const desktop = process.argv.includes("--desktop")

async function main() {
  assert.equal(process.platform, "win32", "Run this test on Windows")
  await checkChannel()
  const directory = await mkdtemp(join(await realpath(tmpdir()), "Codevisor server test "))
  const bootId = randomUUID()
  const data = join(directory, "data")
  const child = startServer(data, directory, bootId)
  try {
    const url = await serverUrl(child)
    const api = makeClient(url)
    const health = await api("health")
    assert.equal(health.bootId, bootId)
    try {
      await checkServer(api, url, health, directory, data)
    } finally {
      await api("shutdown", {})
      await waitFor(() => child.exitCode !== null, "server shutdown", 30000)
      assert.equal(child.exitCode, 0)
    }
  } finally {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      await stopProcessTree(child.pid, { graceMs: 0 })
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
  console.log("Windows server smoke test passed")
}

async function checkChannel() {
  const net = loadNet()
  const bind = () =>
    net.TunnelEndpoint.bind({
      secretKeyHex: net.generateSecretKeyHex(),
      relays: [],
      bindAddrs: ["127.0.0.1:0"],
      pathPolicy: "direct-only",
      alpns: [ALPN_CHANNELS]
    })
  const server = await bind()
  let client
  const timeout = setTimeout(() => {
    void server.close()
    void client?.close()
  }, 30000)
  try {
    client = await bind()
    const [accepted, connected] = await Promise.all([
      server.accept(),
      client.connect(server.addr(), ALPN_CHANNELS)
    ])
    assert.equal(accepted.remoteId(), client.endpointId())
    const stream = await connected.openMessageStream()
    await stream.send(MESSAGE_TEXT, Buffer.from("windows"))
    const peer = await accepted.acceptMessageStream()
    assert.equal((await peer.recv()).payload.toString(), "windows")
    const binary = Buffer.alloc(16384, 9)
    await peer.send(MESSAGE_BINARY, binary)
    assert.deepEqual((await stream.recv()).payload, binary)
    await stream.finish()
    await peer.finish()
    console.log("Native direct channel passed")
  } finally {
    clearTimeout(timeout)
    await Promise.all([client?.close(), server.close()])
  }
}

function startServer(data, directory, bootId) {
  const child = spawn(
    "bun",
    [
      "run",
      "start:windows",
      "--host",
      "127.0.0.1",
      "--port",
      "0",
      "--direct-path",
      "disabled",
      "--boot-id",
      bootId
    ],
    {
      cwd: root,
      windowsHide: true,
      stdio: ["ignore", "pipe", "inherit"],
      env: {
        ...process.env,
        CODEVISOR_DATA_DIR: data,
        CODEVISOR_WORKTREES_ROOT: join(directory, "checkouts"),
        CODEVISOR_LOGS_DIR: join(directory, "logs"),
        CODEVISOR_DEV_WORKTREE: "windows-smoke",
        CODEVISOR_DEV_INSTANCE_ID: bootId,
        CODEVISOR_WINDOWS_DESKTOP: desktop ? "1" : "0"
      }
    }
  )
  return child
}

async function serverUrl(child) {
  let output = ""
  let failure
  child.once("error", (error) => {
    failure = error
  })
  child.stdout.on("data", (chunk) => {
    output = (output + chunk).slice(-16384)
  })
  const listening = /Codevisor server listening at (http:\/\/127\.0\.0\.1:\d+)/
  await waitFor(
    () => failure || listening.test(output) || child.exitCode !== null,
    "server startup",
    90000
  )
  if (failure) throw failure
  const url = output.match(listening)?.[1]
  assert.ok(url, "The Windows server exited before it was ready")
  return url
}

async function checkServer(api, url, health, directory, data) {
  assert.equal(health.ok, true)
  assert.equal(health.database, "ready")
  assert.equal(health.git, "ready")
  const info = await api("info")
  assert.equal(info.platform, "win32")
  checkWindowsSync(url)
  await checkWindowsKeepAlive(url)
  await checkForwarding(api, url)
  await checkFiles(api, url, directory)
  await checkCommands(api, directory)
  await checkStats(api)
  for (let i = 0; i < 3; i++) await checkTerminal(api, url, directory)
  await checkAutomation(api, url, directory, data, desktop)
  await checkSharing(api, url, desktop, info.features, directory)
}

function checkWindowsSync(url) {
  const port = Number(new URL(url).port)
  const [program, ...args] = stdinWindowsCommand().split(" ")
  const execute = (request) => {
    return JSON.parse(
      execFileSync(program, args, {
        input: windowsPayload(request),
        encoding: "utf8",
        stdio: "pipe",
        timeout: 30000
      })
    )
  }
  const mcps = { method: "PUT", path: "/v1/sync/mcps", body: { entries: [] } }
  const single = windowsLoopback(mcps.method, mcps.path, false, port)
  assert.equal(execute({ ...single, stdin: JSON.stringify(mcps.body) }).namespace, "mcps")
  const missing = {
    method: "PUT",
    path: "/v1/sync/blobs/invalid",
    bytes: new Uint8Array([2, 255, 0])
  }
  const batch = windowsBatch(
    [
      { ...missing, optional: true },
      { ...mcps, body: { entries: [], padding: "Windows ✓".repeat(12000) } },
      { method: "POST", path: "/v1/sync/skills/reconcile" }
    ],
    port
  )
  assert.ok(!batch.script.includes("Windows ✓"))
  const { failedSteps, reply } = execute(batch)
  assert.equal(failedSteps.length, 1)
  assert.match(failedSteps[0], /blobs\/invalid.*HTTP 400/)
  assert.deepEqual(JSON.parse(reply).missingBlobs, [])
  assert.throws(() => execute(windowsBatch([missing, mcps], port)), /blobs\/invalid.*HTTP 400/)
}

async function checkWindowsKeepAlive(url) {
  const response = await fetch(url + "/v1/health")
  await response.body.cancel()
  const seconds = Number(response.headers.get("keep-alive")?.match(/timeout=(\d+)/)?.[1])
  const idleMs = Number(
    execFileSync(
      windowsPowerShell(process.env),
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "[Net.ServicePointManager]::MaxServicePointIdleTime"
      ],
      { encoding: "utf8", windowsHide: true }
    )
  )
  assert.ok(
    seconds * 1000 > idleMs,
    "Windows PowerShell must retire idle connections before the server"
  )
}

async function checkForwarding(api, url) {
  const path = url + "/v1/info"
  const headers = { "X-Forwarded-For": "192.0.2.1" }
  const denied = await fetch(path, { headers })
  assert.equal(denied.status, 401)
  await denied.body.cancel()
  const { token } = await api("auth/connection-token")
  const authorized = await fetch(path, {
    headers: { ...headers, authorization: "Bearer " + token }
  })
  assert.equal(authorized.status, 200)
  assert.equal((await authorized.json()).platform, "win32")
  console.log("Forwarded requests require a Codevisor token")
}

function makeClient(url) {
  return async (path, body, method = body === undefined ? "GET" : "POST") => {
    const response = await fetch(url + "/v1/" + path, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30000)
    })
    assert.ok(response.ok, path + " returned HTTP " + response.status)
    return response.json()
  }
}

async function waitFor(test, label, budget = 20000) {
  const start = performance.now()
  while (!test()) {
    assert.ok(performance.now() - start < budget, "Timed out waiting for " + label)
    await delay(50)
  }
}

async function checkStats(api) {
  const stats = await api("machine/stats")
  assert.ok(stats.cpu.cores > 0 && stats.cpu.history.length > 0)
  assert.ok(stats.cpu.usedPercent >= 0 && stats.cpu.usedPercent <= 100)
  for (const metric of [stats.disk, stats.memory]) {
    assert.ok(metric.usedBytes > 0 && metric.totalBytes >= metric.usedBytes)
  }
  assert.ok(stats.uptimeSeconds > 0)
  console.log("Machine stats passed", stats.cpu.cores, "cores", stats.gpu?.model ?? "")
}

const fsPath = (action, path) => "fs/" + action + "?path=" + encodeURIComponent(path)

function checkPowerShellDocument(url, path, content) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$doc = Invoke-RestMethod -Uri $env:CODEVISOR_TEST_URL",
    "if ($doc.path -cne $env:CODEVISOR_TEST_PATH) { throw 'Unexpected document path' }",
    "if ($doc.content -cne $env:CODEVISOR_TEST_CONTENT) { throw 'Unexpected document text' }"
  ].join("\n")
  execFileSync(
    windowsPowerShell(process.env),
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      windowsHide: true,
      env: {
        ...process.env,
        CODEVISOR_TEST_URL: url + "/v1/" + fsPath("document", path),
        CODEVISOR_TEST_PATH: path,
        CODEVISOR_TEST_CONTENT: content
      }
    }
  )
  console.log("PowerShell read Unicode paths and document text")
}

async function checkFiles(api, url, directory) {
  const repo = join(directory, "sample repo")
  await mkdir(repo)
  const git = (...args) => execFileSync("git", args, { cwd: repo, windowsHide: true })
  git("init", "-b", "main")
  git("config", "core.autocrlf", "false")
  await writeFile(join(repo, "base.txt"), "original\n")
  git("add", "base.txt")
  git(
    "-c",
    "user.name=Codevisor test",
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "Initial"
  )
  const project = await api("projects", { folderPath: repo })
  const tree = await api("projects/" + project.id + "/worktrees", {})
  assert.equal(await readFile(join(tree.path, "base.txt"), "utf8"), "original\n")
  assert.equal((await api(fsPath("list", parse(directory).root))).parent, null)
  const path = join(tree.path, "src", "café sample.txt")
  const content = "Windows ✓"
  const response = await fetch(url + "/v1/" + fsPath("file", path), {
    method: "PUT",
    body: content
  })
  assert.ok(response.ok)
  assert.equal((await api(fsPath("document", path))).content, content)
  checkPowerShellDocument(url, path, content)
  const diff = await api(fsPath("git/diff", tree.path) + "&mode=uncommitted")
  assert.equal(diff.repositoryRoot, tree.path)
  assert.equal(diff.files[0].path, "src/café sample.txt")
  assert.equal(diff.files[0].newText, content)
  const archive = await fetch(url + "/v1/" + fsPath("archive", join(tree.path, "src")))
  assert.ok(archive.ok && Buffer.from(await archive.arrayBuffer()).includes(Buffer.from(content)))
  const moved = join(tree.path, "changed.txt")
  await api("fs/move", { from: path, to: moved })
  assert.equal(await readFile(moved, "utf8"), content)
  await api("fs/delete", { paths: [moved] })
  await assert.rejects(readFile(moved), { code: "ENOENT" })
  await checkLockedWorktree(repo, directory, tree)
  console.log("Projects, Git worktrees, diffs, file transfers and edits passed")
}

async function checkLockedWorktree(repo, directory, tree) {
  const file = join(tree.path, "unsaved.txt")
  await writeFile(file, "unsaved changes")
  const occupied = spawn(
    process.execPath,
    ["-e", "console.log(process.cwd()); process.stdin.resume()"],
    {
      cwd: tree.path,
      windowsHide: true
    }
  )
  const closed = once(occupied, "exit")
  const archive = () =>
    trashWorktree(repo, tree.path, { id: randomUUID(), trashRoot: join(directory, "trash") })
  try {
    await once(occupied.stdout, "data", { signal: AbortSignal.timeout(10000) })
    await assert.rejects(archive(), /Close programs using/)
    assert.equal(await readFile(file, "utf8"), "unsaved changes")
    assert.match(await readFile(join(tree.path, ".git"), "utf8"), /^gitdir:/)
  } finally {
    occupied.stdin.end()
    await closed
  }
  await (
    await archive()
  ).purged
  await assert.rejects(readFile(file), { code: "ENOENT" })
  console.log("An open worktree keeps its changes until the lock is released")
}

async function checkCommands(api, cwd) {
  const result = await api("exec", {
    cwd,
    command: "Write-Output 'quotes & spaces'; (Get-Location).Path; exit 13",
    timeout: 10000
  })
  assert.equal(result.exitCode, 13)
  assert.ok(result.output.includes("quotes & spaces") && result.output.includes(cwd))
  const timeout = await api("exec", {
    cwd,
    command: 'node -e "console.log(process.pid);setInterval(()=>{},1000)"',
    timeout: 3000
  })
  assert.equal(timeout.timedOut, true)
  const pid = Number(timeout.output.trim())
  assert.ok(pid > 0)
  await delay(300)
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" })
  console.log("PowerShell commands and descendant cleanup passed")
}

async function checkTerminal(api, url, cwd) {
  const sessionId = randomUUID()
  const terminal = await api("terminals", { sessionId, cwd, cols: 100, rows: 30 })
  const ws = new WebSocket(
    url.replace("http:", "ws:") + terminal.websocketPath + "?lastOutputSeq=0"
  )
  let output = ""
  ws.addEventListener("message", ({ data }) => {
    const frame = JSON.parse(data)
    if (frame.type === "output") output += frame.data
  })
  try {
    await once(ws, "open", { signal: AbortSignal.timeout(10000) })
    ws.send(
      JSON.stringify({
        type: "input",
        clientId: "windows",
        clientSeq: 1,
        data: "Write-Output (8*7+1000);git --version;Set-Location 'sample repo'\r"
      })
    )
    const changed = "]7;" + pathToFileURL(join(cwd, "sample repo")).href
    await waitFor(
      () => output.includes("1056") && output.includes("git version") && output.includes(changed),
      "ConPTY output"
    ).catch((error) => {
      console.error(JSON.stringify(output.slice(-900)))
      throw error
    })
    assert.ok((await api("terminals/" + terminal.terminalId + "/screen")).screen.includes("1056"))
  } finally {
    ws.close()
    assert.equal((await api("terminals/session/" + sessionId, undefined, "DELETE")).closed, true)
  }
  console.log("Interactive PowerShell terminal passed")
}

await main()
