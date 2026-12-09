import {
  CosmosClient,
  type Container,
  type JSONObject,
  type OperationInput,
  type Resource,
} from '@azure/cosmos'
import { DefaultAzureCredential } from '@azure/identity'
import type { OutboxEventRecord, ServiceRequestRecord } from '../../contracts/serviceRequest.js'
import { tenantConfigSchema, type TenantConfig } from '../../contracts/tenantConfig.js'
import type {
  CreateRequestTransactionInput,
  RepositoryPort,
  TenantContext,
} from '../../ports/repository.js'

interface IdempotencyLockDoc {
  id: string
  docType: 'idempotency_lock'
  tenantId: string
  requestId: string
  ttl: number
  createdAt: string
}

interface StoredRequestDoc extends ServiceRequestRecord {
  docType: 'service_request'
  ttl: number
}

interface StoredOutboxDoc extends OutboxEventRecord {
  docType: 'outbox_event'
  ttl: number
}

export interface CosmosRepositoryOptions {
  endpoint: string
  databaseName: string
  key?: string
  tenantsByPublicKey?: Map<string, TenantConfig>
}

function isNotFound(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && (err as { code?: number }).code === 404
}

function isConflict(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && (err as { code?: number }).code === 409
}

/**
 * Azure Cosmos DB for NoSQL Free Tier adapter (ADR-02b).
 * Every tenant-scoped operation explicitly passes `ctx.tenantId` as partitionKey
 * and uses Transactional Batch for atomic idempotency + request + outbox persistence.
 */
export class CosmosRepository implements RepositoryPort {
  private readonly client: CosmosClient
  private readonly tenantsContainer: Container
  private readonly requestsContainer: Container
  private readonly tenantsByPublicKey: Map<string, TenantConfig>

  constructor(options: CosmosRepositoryOptions) {
    this.client = options.key
      ? new CosmosClient({ endpoint: options.endpoint, key: options.key })
      : new CosmosClient({
          endpoint: options.endpoint,
          aadCredentials: new DefaultAzureCredential(),
        })
    const db = this.client.database(options.databaseName)
    this.tenantsContainer = db.container('tenants')
    this.requestsContainer = db.container('service_requests')
    this.tenantsByPublicKey = options.tenantsByPublicKey ?? new Map()
  }

  async findTenantByPublicKey(publicKey: string): Promise<TenantConfig | null> {
    const cached = this.tenantsByPublicKey.get(publicKey)
    if (cached) return cached

    // Optional Cosmos lookup if tenant key mapping doc is stored in `tenants` container
    try {
      const { resource } = await this.tenantsContainer
        .item(`key:${publicKey}`, `key:${publicKey}`)
        .read<{ tenantId: string } & Resource>()
      if (!resource?.tenantId) return null

      const tenantRes = await this.tenantsContainer
        .item(resource.tenantId, resource.tenantId)
        .read()
      if (!tenantRes.resource) return null
      return tenantConfigSchema.parse(tenantRes.resource)
    } catch (err) {
      if (isNotFound(err)) return null
      throw err
    }
  }

  async findRequestByIdempotencyKey(
    ctx: TenantContext,
    idempotencyKey: string,
  ): Promise<ServiceRequestRecord | null> {
    try {
      const { resource: lock } = await this.requestsContainer
        .item(`idem:${idempotencyKey}`, ctx.tenantId)
        .read<IdempotencyLockDoc>()
      if (!lock?.requestId) return null
      return this.findRequestById(ctx, lock.requestId)
    } catch (err) {
      if (isNotFound(err)) return null
      throw err
    }
  }

  async createRequestWithOutbox(
    ctx: TenantContext,
    input: CreateRequestTransactionInput,
  ): Promise<{ created: boolean; record: ServiceRequestRecord }> {
    if (input.request.tenantId !== ctx.tenantId || input.outboxEvent.tenantId !== ctx.tenantId) {
      throw new Error('Cross-tenant write attempt rejected')
    }

    const lockDoc: IdempotencyLockDoc = {
      id: `idem:${input.request.idempotencyKey}`,
      docType: 'idempotency_lock',
      tenantId: ctx.tenantId,
      requestId: input.request.id,
      ttl: input.request.ttlSeconds,
      createdAt: input.request.createdAt,
    }

    const reqDoc: StoredRequestDoc = {
      ...input.request,
      docType: 'service_request',
      ttl: input.request.ttlSeconds,
    }

    const outboxDoc: StoredOutboxDoc = {
      ...input.outboxEvent,
      docType: 'outbox_event',
      ttl: input.request.ttlSeconds,
    }

    const operations: OperationInput[] = [
      { operationType: 'Create', resourceBody: lockDoc as unknown as JSONObject },
      { operationType: 'Create', resourceBody: reqDoc as unknown as JSONObject },
      { operationType: 'Create', resourceBody: outboxDoc as unknown as JSONObject },
    ]

    try {
      const response = await this.requestsContainer.items.batch(operations, ctx.tenantId)
      const statusCode = response.code ?? 500
      if (statusCode === 409) {
        const winner = await this.findRequestByIdempotencyKey(ctx, input.request.idempotencyKey)
        if (winner) return { created: false, record: winner }
      }
      if (statusCode < 200 || statusCode >= 300) {
        throw new Error(`Cosmos transactional batch failed with status ${statusCode}`)
      }
      return { created: true, record: input.request }
    } catch (err) {
      if (isConflict(err)) {
        const winner = await this.findRequestByIdempotencyKey(ctx, input.request.idempotencyKey)
        if (winner) return { created: false, record: winner }
      }
      throw err
    }
  }

  async findRequestById(
    ctx: TenantContext,
    requestId: string,
  ): Promise<ServiceRequestRecord | null> {
    try {
      const { resource } = await this.requestsContainer
        .item(requestId, ctx.tenantId)
        .read<StoredRequestDoc>()
      if (!resource || resource.docType !== 'service_request') return null
      return stripCosmosMeta(resource)
    } catch (err) {
      if (isNotFound(err)) return null
      throw err
    }
  }

  async updateRequestStatus(
    ctx: TenantContext,
    requestId: string,
    nextStatus: string,
    updatedAt: string,
  ): Promise<ServiceRequestRecord> {
    const item = this.requestsContainer.item(requestId, ctx.tenantId)
    const { resource, etag } = await item.read<StoredRequestDoc>()
    if (!resource || resource.docType !== 'service_request') {
      throw new Error(`Request "${requestId}" not found in tenant partition`)
    }
    const updated: StoredRequestDoc = {
      ...resource,
      status: nextStatus,
      updatedAt,
    }
    await item.replace(updated, etag ? { accessCondition: { type: 'IfMatch', condition: etag } } : undefined)
    return stripCosmosMeta(updated)
  }
}

function stripCosmosMeta(doc: StoredRequestDoc): ServiceRequestRecord {
  return {
    id: doc.id,
    tenantId: doc.tenantId,
    conversationId: doc.conversationId,
    channel: doc.channel,
    folio: doc.folio,
    idempotencyKey: doc.idempotencyKey,
    status: doc.status,
    coverageStatus: doc.coverageStatus,
    payload: doc.payload,
    customerLocale: doc.customerLocale,
    operatorSummary: doc.operatorSummary,
    operatorSummaryLocale: doc.operatorSummaryLocale,
    suggestedReply: doc.suggestedReply,
    suggestedReplyLocale: doc.suggestedReplyLocale,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    ttlSeconds: doc.ttlSeconds,
  }
}
