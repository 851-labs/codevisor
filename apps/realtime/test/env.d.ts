declare namespace Cloudflare {
  interface Env {
    REALTIME_PUBLIC_KEYS?: string
    DEV_AUTH?: string
    HOOKS_BASE_URL?: string
    RELAY_MAP?: string
    RELAY_AUTHORIZE_TOKEN?: string
    OAUTH_RESULT_WAIT_MS?: string
  }
}

declare module "*?raw" {
  const content: string
  export default content
}
