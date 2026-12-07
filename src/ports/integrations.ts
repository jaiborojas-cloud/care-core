import type { OutboxEventRecord } from '../contracts/serviceRequest.js'
import type { TenantConfig } from '../contracts/tenantConfig.js'

export interface NotificationPort {
  dispatch(tenant: TenantConfig, event: OutboxEventRecord): Promise<void>
}

export interface TurnstileVerifierPort {
  verify(token: string, remoteIp?: string): Promise<{ ok: boolean; errorCodes?: string[] }>
}

export interface RateLimitResult {
  allowed: boolean
  remaining: number
  resetAtEpochSeconds: number
}

export interface RateLimiterPort {
  consume(bucketKey: string, limit: number, windowSeconds: number): Promise<RateLimitResult>
}
