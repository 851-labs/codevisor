export const DEV_REALTIME_SIGNING_KEY = JSON.stringify({
  kty: "OKP",
  crv: "Ed25519",
  x: "mVw7OMlnFgwcEpbMfMEXasnN3qOiqhNrdSHpdj4hMaI",
  d: "8E7s-Wuwxf_EiX3wNoqZy0fzgQoQplqTX2QbzAj4zp8",
  kid: "dev"
})

export const DEV_REALTIME_PUBLIC_KEYS = JSON.stringify([
  { kty: "OKP", crv: "Ed25519", x: "mVw7OMlnFgwcEpbMfMEXasnN3qOiqhNrdSHpdj4hMaI", kid: "dev" }
])
