import { MessageChannel, receiveMessageOnPort, Worker } from "node:worker_threads"

// The database API is synchronous. Let a worker drain the child's stdout
// while the caller waits, including during migration progress callbacks.
export class WindowsPipe {
  #ready = new Int32Array(new SharedArrayBuffer(4))
  #port
  #pending = Buffer.alloc(0)

  constructor(binary, database, serverId) {
    const { port1, port2 } = new MessageChannel()
    this.#port = port1
    const worker = new Worker(new URL("./windows-worker.mjs", import.meta.url), {
      workerData: { binary, database, serverId, port: port2, ready: this.#ready },
      transferList: [port2]
    })
    worker.unref()
  }

  write(message) {
    this.#port.postMessage(message)
  }

  read(length) {
    const result = Buffer.alloc(length)
    for (let at = 0; at < length;) {
      if (!this.#pending.length) {
        const bytes = this.#receive()
        if (bytes === null) throw new Error("The Blood database desk stopped")
        this.#pending = Buffer.from(bytes)
      }
      const copied = this.#pending.copy(result, at)
      this.#pending = this.#pending.subarray(copied)
      at += copied
    }
    return result
  }

  close() {
    if (!this.#port) return
    this.#port.postMessage(null)
    try {
      while (this.#receive() !== null) {}
    } finally {
      this.#port.close()
      this.#port = undefined
    }
  }

  #receive() {
    for (;;) {
      const count = Atomics.load(this.#ready, 0)
      const next = receiveMessageOnPort(this.#port)
      if (next) {
        if (next.message?.error) throw new Error(next.message.error)
        return next.message
      }
      if (Atomics.wait(this.#ready, 0, count, 30000) === "timed-out")
        throw new Error("The Blood database desk did not answer")
    }
  }
}
