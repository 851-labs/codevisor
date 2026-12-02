import { describe, expect, it } from "vitest"

import { dnsQuery, parseReply, RECORD_TYPE } from "../../ops/dns-query.js"

const name = (value: string) =>
  Buffer.concat([
    ...value
      .split(".")
      .map((label) => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)])),
    Buffer.from([0])
  ])

const u16 = (value: number) => {
  const buffer = Buffer.alloc(2)
  buffer.writeUInt16BE(value)
  return buffer
}

const u32 = (value: number) => {
  const buffer = Buffer.alloc(4)
  buffer.writeUInt32BE(value)
  return buffer
}

describe("raw DNS queries to the authoritative nameservers", () => {
  it("asks one question for the name and type", () => {
    const query = dnsQuery("negative-ttl-check-1.codevisor.dev", RECORD_TYPE.A, 0x1234)
    expect(query.readUInt16BE(0)).toBe(0x1234)
    expect(query.readUInt16BE(4)).toBe(1)
    expect(query.subarray(12).toString("latin1")).toContain("codevisor")
    expect(query.readUInt16BE(query.length - 4)).toBe(RECORD_TYPE.A)
  })

  it("reads the rcode and the SOA's TTL and minimum from a no-such-name reply with compressed names", () => {
    const question = Buffer.concat([name("missing.codevisor.dev"), u16(1), u16(1)])
    const soaData = Buffer.concat([
      name("desiree.ns.cloudflare.com"),
      Buffer.from([0xc0, 0x0c]),
      u32(2_421_664_316),
      u32(10_000),
      u32(2_400),
      u32(604_800),
      u32(60)
    ])
    const authority = Buffer.concat([
      Buffer.from([0xc0, 0x14]),
      u16(6),
      u16(1),
      u32(60),
      u16(soaData.length),
      soaData
    ])
    const reply = Buffer.concat([
      Buffer.from([0x12, 0x34, 0x84, 0x03]),
      u16(1),
      u16(0),
      u16(1),
      u16(0),
      question,
      authority
    ])

    expect(parseReply(reply)).toEqual({
      rcode: 3,
      soa: [{ section: "authority", ttl: 60, minimum: 60 }],
      addresses: []
    })
  })

  it("reads IPv4 and IPv6 answers", () => {
    const question = Buffer.concat([name("api.codevisor.dev"), u16(1), u16(1)])
    const a = Buffer.concat([
      Buffer.from([0xc0, 0x0c]),
      u16(1),
      u16(1),
      u32(300),
      u16(4),
      Buffer.from([104, 21, 9, 202])
    ])
    const aaaa = Buffer.concat([
      Buffer.from([0xc0, 0x0c]),
      u16(28),
      u16(1),
      u32(300),
      u16(16),
      Buffer.from([0x26, 0x06, 0x47, 0x00, 0x30, 0x30, 0, 0, 0, 0, 0, 0, 0xac, 0x43, 0xbd, 0x8f])
    ])
    const reply = Buffer.concat([
      Buffer.from([0, 1, 0x84, 0]),
      u16(1),
      u16(2),
      u16(0),
      u16(0),
      question,
      a,
      aaaa
    ])

    expect(parseReply(reply).addresses).toEqual(["104.21.9.202", "2606:4700:3030:0:0:0:ac43:bd8f"])
  })
})
