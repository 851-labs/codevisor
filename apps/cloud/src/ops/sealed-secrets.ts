import {
  acceptChannel,
  fromBase64Url,
  generateDeviceKeyPair,
  openChannel,
  openJson,
  sealJson,
  toBase64Url
} from "@codevisor/cloud-crypto"
import { z } from "zod"

import { CLOUD_SECRET_NAMES, type CloudSecrets } from "./secret-names.js"

export interface SealedSecrets {
  readonly transferId: string
  readonly sender: string
  readonly ephemeralKey: string
  readonly sealed: string
}

export const sealSecrets = (
  receiverPublicKey: string,
  transferId: string,
  secrets: CloudSecrets
): SealedSecrets => {
  const sender = generateDeviceKeyPair()
  const channel = openChannel(sender.secretKey, receiverPublicKey)
  const sealed = sealJson(channel.cipher, transferId, direction, sequence, secrets)
  return {
    transferId,
    sender: sender.publicKey,
    ephemeralKey: channel.ephemeralPublicKey,
    sealed: toBase64Url(sealed)
  }
}

export const openSecrets = (receiverSecretKey: string, envelope: SealedSecrets): CloudSecrets => {
  const channel = acceptChannel(receiverSecretKey, envelope.sender, envelope.ephemeralKey)
  const opened = openJson(
    channel,
    envelope.transferId,
    direction,
    sequence,
    fromBase64Url(envelope.sealed)
  )
  return SecretsBody.parse(opened)
}

export const SealedSecretsBody = z.object({
  transferId: z.string().min(16),
  sender: z.string().min(40),
  ephemeralKey: z.string().min(40),
  sealed: z.string().min(1)
})

const direction = "opener-to-responder"
const sequence = 0

const secretName = z.enum(CLOUD_SECRET_NAMES)

const SecretsBody = z.object({
  values: z.partialRecord(secretName, z.string()),
  missing: z.array(secretName)
})
