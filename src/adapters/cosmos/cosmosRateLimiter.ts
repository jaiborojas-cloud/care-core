import { CosmosClient, type Container } from '@azure/cosmos'
import { DefaultAzureCredential } from '@azure/identity'
import type { RateLimiterPort, RateLimitResult } from '../../ports/integrations.js'

interface RateLimitDoc {
  id: string
  bucketKey: string
  count: number
  resetAtEpochSeconds: number
  ttl: number
}

export class CosmosRateLimiter implements RateLimiterPort {
  private readonly container: Container

  constructor(options: { endpoint: string; databaseName: string; key?: string }) {
    const client = options.key
      ? new CosmosClient({ endpoint: options.endpoint, key: options.key })
      : new CosmosClient({
          endpoint: options.endpoint,
          aadCredentials: new DefaultAzureCredential(),
        })
    this.container = client.database(options.databaseName).container('rate_limits')
  }

  async consume(
    bucketKey: string,
    limit: number,
    windowSeconds: number,
  ): Promise<RateLimitResult> {
    const now = Math.floor(Date.now() / 1000)
    const windowSlot = Math.floor(now / windowSeconds)
    const resetAtEpochSeconds = (windowSlot + 1) * windowSeconds
    const docId = `${bucketKey}:${windowSlot}`
    const item = this.container.item(docId, bucketKey)

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const { resource, etag } = await item.read<RateLimitDoc>()
        if (!resource) {
          const fresh: RateLimitDoc = {
            id: docId,
            bucketKey,
            count: 1,
            resetAtEpochSeconds,
            ttl: Math.max(windowSeconds + 10, 60),
          }
          await this.container.items.create(fresh)
          return { allowed: true, remaining: Math.max(0, limit - 1), resetAtEpochSeconds }
        }

        if (resource.count >= limit) {
          return { allowed: false, remaining: 0, resetAtEpochSeconds: resource.resetAtEpochSeconds }
        }

        const updated: RateLimitDoc = { ...resource, count: resource.count + 1 }
        await item.replace(
          updated,
          etag ? { accessCondition: { type: 'IfMatch', condition: etag } } : undefined,
        )
        return {
          allowed: true,
          remaining: Math.max(0, limit - updated.count),
          resetAtEpochSeconds: updated.resetAtEpochSeconds,
        }
      } catch (err) {
        const code = typeof err === 'object' && err !== null && 'code' in err ? (err as { code?: number }).code : undefined
        if (code === 404) {
          try {
            const fresh: RateLimitDoc = {
              id: docId,
              bucketKey,
              count: 1,
              resetAtEpochSeconds,
              ttl: Math.max(windowSeconds + 10, 60),
            }
            await this.container.items.create(fresh)
            return { allowed: true, remaining: Math.max(0, limit - 1), resetAtEpochSeconds }
          } catch (createErr) {
            const createCode =
              typeof createErr === 'object' && createErr !== null && 'code' in createErr
                ? (createErr as { code?: number }).code
                : undefined
            if (createCode === 409) continue
            throw createErr
          }
        }
        if (code === 412 || code === 409) continue
        throw err
      }
    }

    return { allowed: false, remaining: 0, resetAtEpochSeconds }
  }
}
