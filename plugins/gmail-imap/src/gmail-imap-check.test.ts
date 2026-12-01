import { anyResult } from "@codevisor/plugin-kit/test-support"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { googlePassword } from "./fake-imap-test-support.js"
import {
  accountMeta,
  connectGmailImap,
  type FakeGmail,
  startFakeGmail
} from "./gmail-imap-test-support.js"

let gmail: FakeGmail

beforeEach(async () => {
  gmail = await startFakeGmail()
})

afterEach(async () => {
  await gmail.close()
})

const check = async (fields: Record<string, unknown>) => {
  const { client } = await connectGmailImap(gmail)
  return client.request(
    { method: "codevisor/account/check", params: { _meta: accountMeta(fields) } },
    anyResult
  )
}

describe("checking a Gmail account before it's saved", () => {
  it("names the account by its address when Google accepts the app password", async () => {
    await expect(check({ email: " Me@Example.com " })).resolves.toEqual({
      identity: "me@example.com",
      label: "me@example.com"
    })
  })

  it.each([
    [{ email: "me" }, "Enter the full Gmail address, such as you@gmail.com."],
    [{ appPassword: "short" }, "That doesn't look like an app password."],
    [{ appPassword: "zzzz zzzz zzzz zzzz" }, "Google didn't accept that address and app password."]
  ])("refuses %o with a plain reason", async (fields, reason) => {
    const refused = check(fields)

    await expect(refused).rejects.toMatchObject({ code: -32602 })
    await expect(refused).rejects.toThrow(reason)
    await expect(refused).rejects.not.toThrow("zzzz")
  })

  it("explains when someone pastes their Google password instead", async () => {
    const { client } = await connectGmailImap(gmail)
    const meta = {
      "dev.codevisor/account": {
        id: "a",
        fields: { email: "me@example.com", appPassword: googlePassword }
      }
    }

    const refused = client.request(
      { method: "codevisor/account/check", params: { _meta: meta } },
      anyResult
    )

    await expect(refused).rejects.toThrow("That doesn't look like an app password.")
  })

  it("says when Gmail can't be reached to check the password", async () => {
    const { client } = await connectGmailImap(gmail)
    await gmail.close()

    const refused = client.request(
      { method: "codevisor/account/check", params: { _meta: accountMeta() } },
      anyResult
    )

    await expect(refused).rejects.toThrow("Couldn't reach Gmail to check the app password")
  })
})
