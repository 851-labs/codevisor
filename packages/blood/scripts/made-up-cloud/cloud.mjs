import { randomUUID } from "node:crypto"
import { appendFileSync, writeFileSync } from "node:fs"
import http from "node:http"
import { createRequire } from "node:module"
const need = createRequire(new URL("../../../../apps/server-conformance/package.json", import.meta.url))
const { WebSocketServer } = need("ws")
const { decodeRelayEnvelopes, encodeRelayEnvelopes } = await import(new URL("../../../../packages/api/dist/index.js", import.meta.url).href)
const LOG = process.env.CLOUD_LOG ?? "build/made-up-cloud.log", log = (line) => appendFileSync(LOG, `${new Date().toISOString().slice(11, 23)} ${line}\n`)
writeFileSync(LOG, "")
const tokens = new Set(["made-up-token"]), registered = new Map(), lines = new Map(), apps = new Map(), resumable = new Map()
const presence = (r) => { const line = lines.get(r.deviceId); return { ...line?.hello.device, kind: undefined, deviceId: r.deviceId, name: line?.hello.device.name ?? r.name ?? "Machine", publicKey: r.publicKey, machinePeers: true, connectedAgents: false, online: !!line, lastSeenAt: new Date().toISOString() } }
let cutUntil = 0
const roster = () => [...registered.values()].map(presence)
const tell = (frame, but) => { for (const l of [...lines.values(), ...apps.values()]) if (l !== but) l.socket.send(JSON.stringify(frame)) }
const server = http.createServer((q, r) => {
  let body = ""; q.on("data", (d) => (body += d)).on("end", () => {
    const u = new URL(q.url, "http://127.0.0.1:45879"), who = (q.headers.authorization ?? "").replace("Bearer ", ""), key = q.headers["x-api-key"]
    const json = (s, v, h = {}) => { log(`  ${s}`); r.writeHead(s, { "content-type": "application/json", ...h }); r.end(JSON.stringify(v)) }
    log(`${q.method} ${u.pathname}${who ? " as " + who : ""}${key ? " with a key" : ""}`)
    if (u.pathname === "/.well-known/codevisor") { json(200, { authProviders: ["github", "apple", "email"], endpoints: { realtime: "http://127.0.0.1:45879" } }); return }
    if (u.pathname === "/dev/login") { json(200, {}, { "set-auth-token": "made-up-token" }); return }
    if (u.pathname === "/cut") { cutUntil = Date.now() + 1000 * Number(u.searchParams.get("s") ?? 5); for (const l of lines.values()) l.socket.terminate(); { json(200, {}); return } }
    if (u.pathname.startsWith("/login/")) { log(`  ${u.href}`)
      const back = new URL(u.searchParams.get("redirect"), u), link = `codevisor://cloud-auth?attempt=${back.searchParams.get("attempt")}&ott=ticket%2B1`
      r.setHeader("content-type", "text/html"); r.end(`<title>Made-up cloud</title><body style="font:24px sans-serif;margin:60px"><p>Made-up cloud: ${u.pathname}<p><a id=a href="${link}">Back to Codevisor</a><script>setTimeout(()=>a.click(),800)</script>`); return
    }
    if (u.pathname === "/api/auth/one-time-token/verify") { const ok = body.includes("ticket+1"); if (ok) tokens.add("made-up-token"); { json(ok ? 200 : 401, {}, ok ? { "set-auth-token": "made-up-token" } : {}); return } }
    const machine = [...registered.values()].find((m) => m.key === key)
    if (machine) {
      if (q.method === "DELETE" && u.pathname === "/api/machine/self") { registered.delete(machine.deviceId); { json(200, {}); return } }
      { json(u.pathname === "/api/machine/credential" ? 200 : 404, {}); return }
    }
    if (!tokens.has(who)) { json(401, {}); return }
    if (u.pathname === "/api/auth/get-session") { json(200, { user: { id: "u1", email: "ada@example.test", name: "Ada" } }); return }
    if (q.method === "POST" && u.pathname === "/api/auth/api-key/create") {
      const { deviceId, publicKey, name } = JSON.parse(body).metadata; registered.set(deviceId, { deviceId, publicKey, name, key: randomUUID() }); { json(200, { key: registered.get(deviceId).key }); return }
    }
    if (u.pathname === "/api/machines") { json(200, { machines: roster() }); return }
    if (q.method === "DELETE" && u.pathname.startsWith("/api/machines/")) { const id = decodeURIComponent(u.pathname.slice(14)); lines.get(id)?.socket.close(); { json(registered.delete(id) ? 200 : 404, {}); return } }
    if (u.pathname === "/api/auth/list-accounts") { json(200, [{ providerId: "github" }]); return }
    if (u.pathname === "/api/connected-agents") { json(200, { apps: [], mcpUrl: "http://127.0.0.1:45879/mcp" }); return }
    if (u.pathname === "/api/auth/sign-out") { { json(200, {}); return } }
    json(404, {})
  })
})
const whoIs = (machine, app) => {
  if (machine) return "machine " + machine.deviceId.slice(0, 8)
  return app ? "app" : "nobody"
}
const sockets = new WebSocketServer({ noServer: true })
server.on("upgrade", (q, socket, head) => {
  const machine = [...registered.values()].find((m) => m.key === q.headers["x-api-key"]), app = tokens.has((q.headers.authorization ?? "").replace("Bearer ", ""))
  log(`CONNECT ${q.url} ${whoIs(machine, app)}`)
  if (machine && Date.now() < cutUntil) { socket.destroy(); return }
  if (!machine && !app) { socket.end("HTTP/1.1 401 Unauthorized\r\nconnection: close\r\ncontent-length: 0\r\n\r\n"); return }
  sockets.handleUpgrade(q, socket, head, (s) => {
    let line
    s.on("message", (data, isBinary) => {
      if (isBinary) { if (line) (machine ? fromMachine : fromApp)(line, data); return }
      const frame = JSON.parse(data.toString()); if (frame.t !== "ping") log(`${machine ? "machine" : "app"} says ${frame.t}`)
      if (frame.t === "ping") { s.send(JSON.stringify({ t: "pong" })); return }
      if (frame.t !== "hello") return
      const held = resumable.get(frame.resume), resume = randomUUID()
      line = { socket: s, hello: frame, id: held ?? randomUUID() }; resumable.set(resume, line.id)
      if (machine) lines.set(machine.deviceId, line); else apps.set(line.id, line)
      s.send(JSON.stringify({ t: "welcome", protocol: 2, connectionId: line.id, resume, resumed: !!held, machines: roster(), features: machine ? ["roles-v1"] : [] }))
      if (machine) tell({ t: "presence", machine: presence(machine) }, line)
    })
    s.on("close", () => { log(`${machine ? "machine" : "app"} left`); if (machine && lines.get(machine.deviceId) === line) { lines.delete(machine.deviceId); tell({ t: "presence", machine: registered.has(machine.deviceId) ? presence(machine) : { ...presence(machine), removed: true } }) } if (line && apps.get(line.id) === line) apps.delete(line.id) })
  })
})
const turns = new Map(), halves = { machine: [], app: [] }
const note = (side, frame, payload) => {
  if (frame.t !== "data" || payload.length > 400) return
  const last = turns.get(frame.channelId), now = performance.now()
  if (last && last.side !== side) halves[side].push(now - last.at)
  turns.set(frame.channelId, { side, at: now })
}
setInterval(() => { for (const [side, all] of Object.entries(halves)) if (all.length > 3) { const s = all.splice(0).toSorted((a, b) => a - b); log(`HALF ${side}: ${s.length} turns, median ${s[s.length >> 1].toFixed(0)} ms, worst ${s.at(-1).toFixed(0)} ms, buffered to app ${Math.max(0, ...[...apps.values()].map((a) => a.socket.bufferedAmount)) >> 10} KB`) } }, 1000)
const deliver = (line, header, payload) => line?.socket.send(encodeRelayEnvelopes([{ header, payload }]))
function fromApp(line, data) {
  for (const { header: { machineId, frame }, payload } of decodeRelayEnvelopes(data)) {
    if (frame.t !== "data" && frame.t !== "credit") log(`app → ${machineId.slice(0, 8)} ${frame.t}`)
    note("app", frame, payload)
    const device = line.hello.device, to = lines.get(machineId)
    if (to) deliver(to, { peerId: line.id, peerPublicKey: device.publicKey, peerDeviceId: device.deviceId, peerKind: "app", frame }, payload)
    else line.socket.send(JSON.stringify({ t: "error", machineId, channelId: frame.channelId, code: "machine-offline" }))
  }
}
function fromMachine(line, data) {
  for (const { header: { peerId, machineId, frame }, payload } of decodeRelayEnvelopes(data)) {
    const own = line.hello.device
    note("machine", frame, payload)
    if (peerId?.startsWith("machine:")) deliver(lines.get(peerId.slice(8)), { machineId: own.deviceId, frame }, payload)
    else if (peerId) deliver(apps.get(peerId), { machineId: own.deviceId, frame }, payload)
    else if (machineId) deliver(lines.get(machineId), { peerId: `machine:${own.deviceId}`, peerPublicKey: own.publicKey, peerDeviceId: own.deviceId, peerKind: "machine", frame }, payload)
  }
}
server.listen(45879, "127.0.0.1", () => log("open"))
setTimeout(() => process.exit(), 7200000)
