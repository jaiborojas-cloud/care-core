import type { TenantConfig } from '../contracts/tenantConfig.js'
import type { OutboxEventRecord, ServiceRequestRecord } from '../contracts/serviceRequest.js'

/**
 * Authenticated tenant scope derived strictly server-side from public widget key
 * or Entra ID claims (never from LLM arguments or request body).
 */
export interface TenantContext {
  readonly tenantId: string
  readonly slug: string
}

export interface CreateRequestTransactionInput {
  request: ServiceRequestRecord
  outboxEvent: OutboxEventRecord
}

export interface RepositoryPort {
  findTenantByPublicKey(publicKey: string): Promise<TenantConfig | null>
  findRequestByIdempotencyKey(
    ctx: TenantContext,
    idempotencyKey: string,
  ): Promise<ServiceRequestRecord | null>
  createRequestWithOutbox(
    ctx: TenantContext,
    input: CreateRequestTransactionInput,
  ): Promise<{ created: boolean; record: ServiceRequestRecord }>
  findRequestById(
    ctx: TenantContext,
    requestId: string,
  ): Promise<ServiceRequestRecord | null>
  updateRequestStatus(
    ctx: TenantContext,
    requestId: string,
    nextStatus: string,
    updatedAt: string,
  ): Promise<ServiceRequestRecord>
}
