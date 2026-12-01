import { describe, expect, it } from "vitest"

import { relayMap } from "./relay-map.js"

describe("relayMap", () => {
  it("keeps only https relays and ignores malformed entries", () => {
    expect(relayMap({})).toEqual([])
    expect(relayMap({ RELAY_MAP: "not json" })).toEqual([])
    expect(relayMap({ RELAY_MAP: '{"url":"https://x"}' })).toEqual([])
    expect(
      relayMap({
        RELAY_MAP: JSON.stringify([
          { url: "http://insecure.example" },
          null,
          { url: "https://ok.example" },
          { url: "https://quic.example", quicPort: 7842 }
        ])
      })
    ).toEqual([{ url: "https://ok.example" }, { url: "https://quic.example", quicPort: 7842 }])
  })
})
