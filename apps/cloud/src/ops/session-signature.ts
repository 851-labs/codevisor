import { createHMAC } from "@better-auth/utils/hmac"
import { serializeSignedCookie } from "better-call"

export const signSessionToken = async (secret: string, token: string): Promise<string> =>
  decoded((await serializeSignedCookie("", token, secret)).replace("=", ""))

export const verifiesSessionToken = async (secret: string, signed: string): Promise<boolean> => {
  const [token, signature] = decoded(signed).split(".")
  if (token === undefined || signature === undefined) return false

  return createHMAC("SHA-256", "base64urlnopad")
    .verify(secret, token, signature)
    .catch(() => false)
}

const decoded = (value: string): string => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}
