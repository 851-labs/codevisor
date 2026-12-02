import { randomInt } from "node:crypto"
import { createSocket } from "node:dgram"

export const RECORD_TYPE = { A: 1, SOA: 6 } as const

export interface SoaRecord {
  readonly section: "answer" | "authority"
  readonly ttl: number
  readonly minimum: number
}

export interface DnsReply {
  readonly rcode: number
  readonly soa: ReadonlyArray<SoaRecord>
}

export const NXDOMAIN = 3

export const dnsQuery = (name: string, type: number, id = randomInt(0, 65_536)): Buffer => {
  const header = Buffer.alloc(12)
  header.writeUInt16BE(id, 0)
  header.writeUInt16BE(1, 4)
  const labels = name
    .split(".")
    .filter((label) => label !== "")
    .map((label) => Buffer.concat([Buffer.from([label.length]), Buffer.from(label, "ascii")]))
  const tail = Buffer.alloc(5)
  tail.writeUInt16BE(type, 1)
  tail.writeUInt16BE(1, 3)
  return Buffer.concat([header, ...labels, tail])
}

export const parseReply = (message: Buffer): DnsReply => {
  const rcode = message.readUInt16BE(2) & 0x0f
  const questions = message.readUInt16BE(4)
  const answers = message.readUInt16BE(6)
  const authorities = message.readUInt16BE(8)
  let offset = 12
  for (let index = 0; index < questions; index += 1) offset = skipName(message, offset) + 4
  const soa: SoaRecord[] = []
  for (let index = 0; index < answers + authorities; index += 1) {
    offset = skipName(message, offset)
    const type = message.readUInt16BE(offset)
    const ttl = message.readUInt32BE(offset + 4)
    const length = message.readUInt16BE(offset + 8)
    const data = offset + 10
    if (type === RECORD_TYPE.SOA) {
      const numbers = skipName(message, skipName(message, data))
      soa.push({
        section: index < answers ? "answer" : "authority",
        ttl,
        minimum: message.readUInt32BE(numbers + 16)
      })
    }
    offset = data + length
  }
  return { rcode, soa }
}

const skipName = (message: Buffer, start: number): number => {
  let offset = start
  for (;;) {
    const length = message[offset]
    if (length === undefined) throw new Error("truncated DNS name")
    if ((length & 0xc0) === 0xc0) return offset + 2
    if (length === 0) return offset + 1
    offset += length + 1
  }
}

export const askNameserver = (
  server: string,
  name: string,
  type: number,
  timeoutMs = 3_000
): Promise<DnsReply> =>
  new Promise((resolve, reject) => {
    const id = randomInt(0, 65_536)
    const socket = createSocket(server.includes(":") ? "udp6" : "udp4")
    const timer = setTimeout(() => {
      socket.close()
      reject(new Error(`${server} didn't answer ${name} within ${timeoutMs} ms`))
    }, timeoutMs)
    socket.on("message", (message) => {
      if (message.readUInt16BE(0) !== id) return
      clearTimeout(timer)
      socket.close()
      try {
        resolve(parseReply(message))
      } catch (cause) {
        reject(cause instanceof Error ? cause : new Error(String(cause)))
      }
    })
    socket.send(dnsQuery(name, type, id), 53, server)
  })
