import type { RateLimiterPort, RateLimitResult } from '../../ports/integrations.js'

interface Bucket {
  count: number
  resetAtEpochSeconds: number
}

export class InMemoryRateLimiter implements RateLimiterPort {
  private readonly buckets = new Map<string, Bucket>()

  constructor(private readonly nowSeconds: () => number = () => Math.floor(Date.now() / 1000)) {}

  async consume(
    bucketKey: string,
    limit: number,
    windowSeconds: number,
  ): Promise<RateLimitResult> {
    const now = this.nowSeconds()
    const current = this.buckets.get(bucketKey)

    if (!current || now >= current.resetAtEpochSeconds) {
      const next: Bucket = { count: 1, resetAtEpochSeconds: now + windowSeconds }
      this.buckets.set(bucketKey, next)
      return {
        allowed: true,
        remaining: Math.max(0, limit - 1),
        resetAtEpochSeconds: next.resetAtEpochSeconds,
      }
    }

    if (current.count >= limit) {
      return {
        allowed: false,
        remaining: 0,
        resetAtEpochSeconds: current.resetAtEpochSeconds,
      }
    }

    current.count += 1
    return {
      allowed: true,
      remaining: Math.max(0, limit - current.count),
      resetAtEpochSeconds: current.resetAtEpochSeconds,
    }
  }
}
