import type { RateLimit } from "better-auth"
import { DurableObject } from "cloudflare:workers"

import type { RateLimitStorage } from "./env.js"

export interface RateLimitDecision {
  readonly allowed: boolean
  readonly retryAfter: number | null
}

interface RateLimitRule {
  readonly window: number
  readonly max: number
}

const windowKey = "window"
const millisecondsPerSecond = 1_000

export interface RateLimiterBindings {
  readonly AUTH_RATE_LIMITER: DurableObjectNamespace<AuthRateLimiter>
}

export const authRateLimitStorage = (env: RateLimiterBindings): RateLimitStorage => ({
  get: (key) => limiterFor(env, key).read(),
  set: (key, value) => limiterFor(env, key).write(value),
  consume: (key, rule) => limiterFor(env, key).consume(rule)
})

export class AuthRateLimiter extends DurableObject {
  consume(rule: RateLimitRule): RateLimitDecision {
    const now = Date.now()
    const current = this.ctx.storage.kv.get<RateLimit>(windowKey)
    if (current === undefined || windowEnded(current, rule, now)) {
      this.store({ key: windowKey, count: 1, lastRequest: now }, rule)
      return { allowed: true, retryAfter: null }
    }
    if (current.count >= rule.max)
      return { allowed: false, retryAfter: secondsLeft(current, rule, now) }

    this.ctx.storage.kv.put(windowKey, { ...current, count: current.count + 1 })
    return { allowed: true, retryAfter: null }
  }

  read(): RateLimit | null {
    return this.ctx.storage.kv.get<RateLimit>(windowKey) ?? null
  }

  write(value: RateLimit): void {
    this.ctx.storage.kv.put(windowKey, value)
  }

  override async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll()
  }

  private store(value: RateLimit, rule: RateLimitRule): void {
    this.ctx.storage.kv.put(windowKey, value)
    void this.ctx.storage.setAlarm(value.lastRequest + rule.window * millisecondsPerSecond)
  }
}

const limiterFor = (env: RateLimiterBindings, key: string): DurableObjectStub<AuthRateLimiter> =>
  env.AUTH_RATE_LIMITER.get(env.AUTH_RATE_LIMITER.idFromName(key))

const windowEnded = (current: RateLimit, rule: RateLimitRule, now: number): boolean =>
  now - current.lastRequest >= rule.window * millisecondsPerSecond

const secondsLeft = (current: RateLimit, rule: RateLimitRule, now: number): number =>
  Math.ceil(
    (current.lastRequest + rule.window * millisecondsPerSecond - now) / millisecondsPerSecond
  )
