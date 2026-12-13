import { CHAT_KEY_HEADER } from "@codevisor/api"
import { describe, expect, it } from "vitest"

import { forwardedRequest } from "../src/cloud-forward.js"

describe("requests the realtime front door forwards to the cloud", () => {
  it("keep a chat's key and drop the headers only the front door may set", () => {
    const incoming = new Request("https://cloud.codevisor.dev/api/chats/c/prompts", {
      method: "POST",
      headers: { [CHAT_KEY_HEADER]: "key", "x-codevisor-forward": "forged", "cf-ray": "1" },
      body: "{}"
    })

    const forwarded = forwardedRequest(incoming, "https://api.internal", "secret", {})

    expect(forwarded.url).toBe("https://api.internal/api/chats/c/prompts")
    expect(forwarded.headers.get(CHAT_KEY_HEADER)).toBe("key")
    expect(forwarded.headers.get("x-codevisor-forward")).toBe("secret")
    expect(forwarded.headers.get("cf-ray")).toBeNull()
  })
})
