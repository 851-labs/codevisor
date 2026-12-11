import { describe, expect, it } from "vitest"

import {
  credentialPointer,
  holdsCloudPointer,
  sealedReferenceIn,
  isSharedTokenBundle,
  withCloudPointers,
  type SharedTokenBundle
} from "./shared-credential-types.js"

const complete: SharedTokenBundle = {
  authMethod: "apiKey",
  harnessId: "pi",
  subject: "user",
  organizationId: "workspace",
  email: "user@example.test",
  accessToken: "access",
  refreshToken: "refresh",
  idToken: "id",
  expiresAt: 1,
  planType: "pro",
  scopes: ["user:inference"],
  providerId: "anthropic",
  credential: { projectId: "project" },
  ownership: "managed"
}

describe("shared token bundles", () => {
  it("accepts minimal and fully populated bundles", () => {
    expect(isSharedTokenBundle(complete)).toBe(true)
    expect(
      isSharedTokenBundle({
        harnessId: "codex",
        subject: "user",
        accessToken: "access",
        expiresAt: 1,
        ownership: "external"
      })
    ).toBe(true)
    expect(isSharedTokenBundle({ ...complete, harnessId: "mcp" })).toBe(true)
    expect(isSharedTokenBundle({ ...complete, harnessId: "plugin" })).toBe(true)
  })

  it.each([
    null,
    [],
    { ...complete, harnessId: "unknown" },
    { ...complete, subject: 1 },
    { ...complete, accessToken: undefined },
    { ...complete, expiresAt: Number.NaN },
    { ...complete, ownership: "shared" },
    { ...complete, authMethod: "oauth" },
    { ...complete, email: 1 },
    { ...complete, scopes: "user:inference" },
    { ...complete, scopes: [1] },
    { ...complete, credential: "project" }
  ])("rejects a bundle with a malformed field (%#)", (value) => {
    expect(isSharedTokenBundle(value)).toBe(false)
  })
})

describe("credentials a sandbox gets from Codevisor Cloud", () => {
  const sealed = { id: "credential-0123456789", key: "k".repeat(43) }

  it("turns every sealed credential into a pointer, keeping everything else", () => {
    const entry = {
      label: "me",
      nested: [{ credential: sealed, keep: 1 }],
      server: { oauthCredential: sealed },
      credential: sealed
    }

    const pointed = withCloudPointers(entry)

    expect(pointed).toEqual({
      label: "me",
      nested: [{ credential: { id: sealed.id, cloud: true }, keep: 1 }],
      server: { oauthCredential: { id: sealed.id, cloud: true } },
      credential: { id: sealed.id, cloud: true }
    })
    expect(JSON.stringify(pointed)).not.toContain("k".repeat(43))
    expect(holdsCloudPointer(pointed)).toBe(true)
    expect(holdsCloudPointer(entry)).toBe(false)
    expect(sealedReferenceIn(entry, sealed.id)).toEqual(sealed)
    expect(sealedReferenceIn(pointed, sealed.id)).toBeUndefined()
  })

  it("reads a credential as sealed, as a pointer, or not at all", () => {
    expect(credentialPointer(sealed)).toEqual(sealed)
    expect(credentialPointer({ id: sealed.id, cloud: true })).toEqual({
      id: sealed.id,
      cloud: true
    })
    expect(credentialPointer({ id: "short", key: sealed.key })).toBeUndefined()
    expect(credentialPointer({ id: sealed.id, key: "short" })).toBeUndefined()
    expect(withCloudPointers({ credential: { other: true } })).toEqual({
      credential: { other: true }
    })
  })
})
