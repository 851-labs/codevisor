export function exampleTerminal(data) {
  const writes = []
  const inputs = []
  const paths = []
  const sessions = new Map()
  const peers = new Set()
  const fixture = { writes, inputs, paths, sessions, peers, output }
  function output(runtime, text) {
    const session = sessions.get(runtime)
    const bytes = Buffer.from(text)
    const packet = Buffer.alloc(9 + bytes.length)
    packet.writeUInt8(1)
    packet.writeBigUInt64BE(BigInt(session.frames.length + 1), 1)
    bytes.copy(packet, 9)
    const frame = { kind: "binary", data: packet.toString("base64url") }
    session.frames.push(frame)
    session.screen += text
    for (const peer of peers) if (peer.runtime === runtime) peer.channel.send(frame)
  }
  data.terminals = async (method, route, body) => {
    if (method === "GET") {
      const runtime = /^terminals\/([^/]+)\/screen\?format=text$/.exec(route)?.[1]
      if (!sessions.has(runtime)) return { status: 404, value: {} }
      return { status: 200, value: { format: "text", screen: sessions.get(runtime).screen } }
    }
    writes.push({ method, route, body })
    if (method === "PUT") {
      const [, workspaceId, , id] = route.split("/")
      const row = {
        ...body,
        id,
        workspaceId,
        position: "zz" + data.nav.panes.length,
        revision: 1,
        createdAt: new Date().toISOString()
      }
      data.nav.panes.push(row)
      data.nav.eventCursor++
      return { status: 200, value: row }
    }
    if (method !== "POST" || route !== "terminals") return { status: 400, value: {} }
    let runtime = Array.from(sessions.keys()).find((id) => sessions.get(id).key === body.sessionId)
    if (!runtime) {
      if (body.attachOnly) return { status: 404, value: {} }
      runtime = "runtime-" + (sessions.size + 1)
      sessions.set(runtime, { key: body.sessionId, cwd: body.cwd, frames: [], screen: "" })
      output(runtime, "\x1b[36mLake Studio\x1b[0m  /  " + body.cwd + "\r\n$ ")
    }
    return {
      status: 201,
      value: {
        terminalId: runtime,
        nextOutputSeq: sessions.get(runtime).frames.length + 1,
        websocketPath: "/v1/terminals/" + runtime + "/socket"
      }
    }
  }
  data.terminal = (channel) => {
    const { path } = channel.params
    paths.push(path)
    const runtime = path.split("/")[3]
    const session = sessions.get(runtime)
    if (!session) {
      channel.close("rejected")
      return
    }
    const peer = { runtime, channel }
    peers.add(peer)
    channel.onClosed = () => peers.delete(peer)
    const send = (frame) =>
      channel.send({ kind: "text", data: JSON.stringify({ ...frame, seq: 0 }) })
    let typed = ""
    channel.onData = (value) => {
      const frame = JSON.parse(value.data)
      if (frame.type === "ping") {
        send({ type: "pong", t: frame.t })
        return
      }
      if (frame.type === "input") inputs.push({ runtime, text: frame.data })
      send({ type: "ack", clientSeq: frame.clientSeq })
      if (frame.type !== "input" || !fixture.echo) return
      for (const ch of frame.data) {
        if (ch === "\r") {
          let result = ""
          if (typed === "pwd") result = session.cwd
          else if (typed === "ls") result = "hello.ts    plaza.webp    src"
          output(runtime, "\r\n" + result + "\r\n$ ")
          typed = ""
        } else if (ch >= " " && ch <= "~") {
          typed += ch
          output(runtime, ch)
        }
      }
    }
    send({ type: "ready", protocol: 2 })
    send({ type: "size", cols: 80, rows: 24 })
    const cursor = Number(path.split("=").at(-1))
    for (const frame of session.frames.slice(cursor)) channel.send(frame)
  }
  return fixture
}
