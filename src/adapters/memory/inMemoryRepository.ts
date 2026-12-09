import type { OutboxEventRecord, ServiceRequestRecord } from '../../contracts/serviceRequest.js'
import type { TenantConfig } from '../../contracts/tenantConfig.js'
import type {
  CreateRequestTransactionInput,
  RepositoryPort,
  TenantContext,
} from '../../ports/repository.js'

/**
 * In-memory RepositoryPort adapter strictly partitioned by `ctx.tenantId`
 * (mirrors Cosmos DB `/tenantId` partition isolation for tests and local dev).
 */
export class InMemoryRepository implements RepositoryPort {
  private readonly tenantsByKey = new Map<string, TenantConfig>()
  private readonly requestsByPartition = new Map<string, Map<string, ServiceRequestRecord>>()
  private readonly idempotencyByPartition = new Map<string, Map<string, string>>()
  private readonly outboxByPartition = new Map<string, OutboxEventRecord[]>()

  registerTenant(publicKey: string, config: TenantConfig): void {
    this.tenantsByKey.set(publicKey, config)
  }

  private getPartition<T>(store: Map<string, Map<string, T>>, tenantId: string): Map<string, T> {
    let part = store.get(tenantId)
    if (!part) {
      part = new Map<string, T>()
      store.set(tenantId, part)
    }
    return part
  }

  async findTenantByPublicKey(publicKey: string): Promise<TenantConfig | null> {
    return this.tenantsByKey.get(publicKey) ?? null
  }

  async findRequestByIdempotencyKey(
    ctx: TenantContext,
    idempotencyKey: string,
  ): Promise<ServiceRequestRecord | null> {
    const idemMap = this.getPartition(this.idempotencyByPartition, ctx.tenantId)
    const requestId = idemMap.get(idempotencyKey)
    if (!requestId) return null
    return this.findRequestById(ctx, requestId)
  }

  async createRequestWithOutbox(
    ctx: TenantContext,
    input: CreateRequestTransactionInput,
  ): Promise<{ created: boolean; record: ServiceRequestRecord }> {
    if (input.request.tenantId !== ctx.tenantId || input.outboxEvent.tenantId !== ctx.tenantId) {
      throw new Error('Cross-tenant write attempt rejected')
    }

    const idemMap = this.getPartition(this.idempotencyByPartition, ctx.tenantId)
    const reqMap = this.getPartition(this.requestsByPartition, ctx.tenantId)

    const existingId = idemMap.get(input.request.idempotencyKey)
    if (existingId) {
      const existing = reqMap.get(existingId)
      if (existing) {
        return { created: false, record: { ...existing } }
      }
    }

    const stored = { ...input.request }
    idemMap.set(input.request.idempotencyKey, stored.id)
    reqMap.set(stored.id, stored)

    const outbox = this.outboxByPartition.get(ctx.tenantId) ?? []
    outbox.push({ ...input.outboxEvent })
    this.outboxByPartition.set(ctx.tenantId, outbox)

    return { created: true, record: { ...stored } }
  }

  async findRequestById(
    ctx: TenantContext,
    requestId: string,
  ): Promise<ServiceRequestRecord | null> {
    const reqMap = this.getPartition(this.requestsByPartition, ctx.tenantId)
    const rec = reqMap.get(requestId)
    return rec ? { ...rec } : null
  }

  async updateRequestStatus(
    ctx: TenantContext,
    requestId: string,
    nextStatus: string,
    updatedAt: string,
  ): Promise<ServiceRequestRecord> {
    const reqMap = this.getPartition(this.requestsByPartition, ctx.tenantId)
    const existing = reqMap.get(requestId)
    if (!existing) {
      throw new Error(`Request "${requestId}" not found in tenant partition`)
    }
    const updated: ServiceRequestRecord = { ...existing, status: nextStatus, updatedAt }
    reqMap.set(requestId, updated)
    return { ...updated }
  }

  getOutboxEventsForTenant(ctx: TenantContext): OutboxEventRecord[] {
    return [...(this.outboxByPartition.get(ctx.tenantId) ?? [])]
  }
}
