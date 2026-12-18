const privateKey = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgzCncWVIrLZn98Skm
aMBqCDEJbkF+dDR7f8xgXFr4k6uhRANCAARsJMG/JX/pUF7QgVsxX30DiMyEtw3r
HFugpyUpdCsX+Z3SrfPyq7+v21XbnOeDnUjdMNXtTJ4cd++x1lbBQLKn
-----END PRIVATE KEY-----`
export const credentials = { privateKey, keyId: "EXAMPLEKEY", issuerId: "example-issuer" }

export function fakeClock() {
  let elapsed = 0
  const delays = []
  return {
    delays,
    now: () => elapsed,
    sleep: async (milliseconds) => {
      delays.push(milliseconds)
      elapsed += milliseconds
    }
  }
}
