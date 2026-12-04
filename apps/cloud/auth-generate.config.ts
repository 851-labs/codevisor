import { apiKey } from "@better-auth/api-key"
import { drizzleAdapter } from "@better-auth/drizzle-adapter"
import { betterAuth } from "better-auth"
import { bearer, deviceAuthorization } from "better-auth/plugins"
import { oneTimeToken } from "better-auth/plugins/one-time-token"
import { drizzle } from "drizzle-orm/sqlite-proxy"

import { oauthServerPlugins } from "./src/oauth-server.js"

export const auth = betterAuth({
  baseURL: "http://localhost:8787",
  secret: "generator-only-secret-never-used",
  database: drizzleAdapter(
    drizzle(async () => ({ rows: [] })),
    { provider: "sqlite" }
  ),
  emailAndPassword: { enabled: true },
  socialProviders: {
    github: { clientId: "generator", clientSecret: "generator" }
  },
  plugins: [
    bearer(),
    oneTimeToken(),
    deviceAuthorization({ verificationUri: "/device" }),
    apiKey({ enableMetadata: true }),
    ...oauthServerPlugins({ PUBLIC_BASE_URL: "http://localhost:8787" })
  ]
})
