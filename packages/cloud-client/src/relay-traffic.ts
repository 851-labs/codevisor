import { isRecord, type CloudMachinePresence } from "@codevisor/api"

const minute = 60_000
const maxSources = 512

interface Entry {
  readonly device: string
  readonly kind: string
  bytes: number
}

export class RelayTraffic {
  readonly #entries = new Map<string, Entry>()
  #total = 0
  #since = 0
  #timer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly machines: () => readonly CloudMachinePresence[] | undefined,
    private readonly log: (line: string) => void
  ) {}

  record(device: string, kind: string, bytes: number): void {
    if (this.#timer === undefined) {
      this.#since = performance.now()
      this.#timer = setTimeout(() => this.#report(), minute)
    }
    this.#total += bytes
    const key = `${kind}:${device}`
    const entry = this.#entries.get(key)
    if (entry !== undefined) entry.bytes += bytes
    else if (this.#entries.size < maxSources) this.#entries.set(key, { device, kind, bytes })
    else {
      const other = this.#entries.get("") ?? { device: "other", kind: "other", bytes: 0 }
      other.bytes += bytes
      this.#entries.set("", other)
    }
  }

  stop(): void {
    clearTimeout(this.#timer)
    this.#timer = undefined
    this.#entries.clear()
    this.#total = 0
  }

  #report(): void {
    const elapsed = performance.now() - this.#since
    if (this.#total > elapsed * 1000) {
      const names = new Map(this.machines()?.map((machine) => [machine.deviceId, machine.name]))
      const sources = Array.from(this.#entries.values(), ({ device, kind, bytes }) => ({
        machine: names.get(device) ?? device,
        kind,
        bytes
      }))
      this.log(
        `relay received ${this.#total} bytes in ${Math.round(elapsed)} ms ${JSON.stringify(sources)}`
      )
    }
    this.stop()
  }
}

const operations = [
  "fleet.sandbox_agent",
  "codevisor.agents.list",
  "fleet.sandbox_chats",
  "fleet.session_event",
  "fleet.thread_message",
  "fleet.agents_archived",
  "fleet.agents_moved",
  "fleet.bots",
  "fleet.feed",
  "fleet.feed_media",
  "fleet.bot_import",
  "fleet.exec_task",
  "fleet.exec_control",
  "fleet.mirror",
  "fleet.upload_files",
  "fleet.sandbox_action",
  "codevisor.agents.start",
  "codevisor.agents.message",
  "codevisor.agents.status",
  "codevisor.agents.debug.search",
  "codevisor.agents.debug.item",
  "codevisor.agents.debug.state",
  "codevisor.agents.debug.branch_diff"
]

export const gatewayOperation = (first: unknown): string => {
  if (!isRecord(first) || first.kind !== "chunk" || typeof first.data !== "string") return "gateway"
  const chunk = first.data
  return operations.find((name) => chunk.startsWith(`{"path":"${name}"`)) ?? "gateway"
}
