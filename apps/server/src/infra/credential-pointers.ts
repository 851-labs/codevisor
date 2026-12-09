import {
  isCloudCredential,
  SharedCredentialError,
  type CredentialPointer,
  type SharedCredentialKind,
  type SharedCredentialReference,
  type SharedCredentialVault,
  type SharedTokenBundle
} from "@codevisor/harness-manager"
import { Schema } from "effect"

import { CloudSandboxError, type CloudSandboxClient } from "./cloud-sandbox-client.js"

const CloudToken = Schema.Struct({
  accessToken: Schema.String,
  expiresAt: Schema.Number,
  accountId: Schema.optional(Schema.String),
  planType: Schema.optional(Schema.String)
})
export type CloudToken = typeof CloudToken.Type
const decodeToken = Schema.decodeUnknownSync(CloudToken)

export interface CloudSignIns {
  readonly token: (credentialId: string, rejected?: string) => Promise<CloudToken>
}

export interface PointerOwner {
  readonly harnessId: SharedCredentialKind
  readonly subject: string
  readonly email?: string | undefined
  readonly organizationId?: string | undefined
}

export const sealedCredential = (pointer: CredentialPointer): SharedCredentialReference => {
  if (isCloudCredential(pointer)) throw new SharedCredentialError("reauthenticate")
  return pointer
}

export const pointerToken = async (
  vault: Pick<SharedCredentialVault, "token">,
  cloud: CloudSignIns | undefined,
  pointer: CredentialPointer,
  owner: PointerOwner,
  rejected?: string
): Promise<SharedTokenBundle> => {
  if (!isCloudCredential(pointer)) return vault.token(pointer, rejected)
  if (cloud === undefined) throw new SharedCredentialError("reauthenticate")
  const token = await cloud.token(pointer.id, rejected)
  const organizationId = token.accountId ?? owner.organizationId
  return {
    harnessId: owner.harnessId,
    subject: owner.subject,
    accessToken: token.accessToken,
    expiresAt: token.expiresAt,
    ownership: "managed",
    ...(owner.email === undefined ? {} : { email: owner.email }),
    ...(organizationId === undefined ? {} : { organizationId }),
    ...(token.planType === undefined ? {} : { planType: token.planType })
  }
}

export const cloudSignIns = (client: CloudSandboxClient): CloudSignIns => ({
  token: async (credentialId, rejected) => {
    try {
      return decodeToken(
        await client.request(
          "POST",
          `/api/machine/sandbox-credentials/${encodeURIComponent(credentialId)}/token`,
          rejected === undefined ? {} : { rejected }
        )
      )
    } catch (cause) {
      if (cause instanceof CloudSandboxError && cause.status === 409) {
        throw new SharedCredentialError("reauthenticate")
      }
      throw new SharedCredentialError("offline")
    }
  }
})

export type PointerVault = Omit<SharedCredentialVault, "token" | "revoke" | "publishExternal"> & {
  readonly token: (pointer: CredentialPointer, rejected?: string) => Promise<SharedTokenBundle>
  readonly revoke: (pointer: CredentialPointer) => Promise<void>
  readonly publishExternal: (pointer: CredentialPointer, bundle: SharedTokenBundle) => Promise<void>
}

export const pointerVault = (
  vault: SharedCredentialVault,
  cloud: CloudSignIns | undefined,
  ownerOf: (credentialId: string) => Promise<PointerOwner | undefined>
): PointerVault => ({
  ...vault,
  token: async (pointer, rejected) => {
    if (!isCloudCredential(pointer)) return vault.token(pointer, rejected)
    const owner = await ownerOf(pointer.id)
    if (owner === undefined) throw new SharedCredentialError("revoked")
    return pointerToken(vault, cloud, pointer, owner, rejected)
  },
  revoke: async (pointer) => {
    if (!isCloudCredential(pointer)) await vault.revoke(pointer)
  },
  publishExternal: async (pointer, bundle) => {
    if (!isCloudCredential(pointer)) await vault.publishExternal(pointer, bundle)
  }
})
