import { generateSigningKey, publicKeysOf } from "@codevisor/cloud-realtime"

const kid = `realtime-${new Date().toISOString().slice(0, 10)}`
const signingKey = await generateSigningKey(kid)
console.log("REALTIME_SIGNING_KEY (secret; store it as the Actions secret and nowhere else):")
console.log(signingKey)
console.log("\nPublic keys realtime verifies with (derived by CI; shown for reference):")
console.log(publicKeysOf(signingKey))
