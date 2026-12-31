import { spawn } from "node:child_process"
import { workerData } from "node:worker_threads"

const { binary, database, serverId, port, ready } = workerData
const child = spawn(binary, [database, serverId, "-", "-"], {
  stdio: ["pipe", "pipe", "inherit"],
  windowsHide: true
})
port.on("message", (bytes) => {
  if (bytes === null) child.stdin.end()
  else child.stdin.write(bytes)
})
port.on("close", () => child.stdin.end())
child.stdout.on("data", send)
child.on("error", (error) => send({ error: error.message }))
child.stdin.on("error", (error) => send({ error: error.message }))
child.on("close", (code) => {
  send(code === 0 ? null : { error: "The Blood database desk stopped with code " + code })
  port.close()
})

function send(message) {
  port.postMessage(message)
  Atomics.add(ready, 0, 1)
  Atomics.notify(ready, 0)
}
