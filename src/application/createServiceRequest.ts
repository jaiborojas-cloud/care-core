import { randomUUID } from 'node:crypto'
import type {
  CreateServiceRequestInput,
  CoverageStatus,
  OutboxEventRecord,
  ServiceRequestRecord,
} from '../contracts/serviceRequest.js'
import type { TenantConfig } from '../contracts/tenantConfig.js'
import { evaluateCoverage } from '../domain/coverage.js'
import { buildOperatorSummary, generateFolio, getPublicDisclaimer } from '../domain/folio.js'
import { validateServiceRequestPayload, type ValidationIssue } from '../domain/requestValidator.js'
import type { NotificationPort, TurnstileVerifierPort } from '../ports/integrations.js'
import type { RepositoryPort, TenantContext } from '../ports/repository.js'

export interface CreateServiceRequestDeps {
  repository: RepositoryPort
  turnstile: TurnstileVerifierPort
  notifier: NotificationPort
  now?: () => Date
}

export type CreateServiceRequestOutcome =
  | {
      ok: true
      statusCode: 200 | 201
      data: {
        requestId: string
        folio: string
        status: string
        coverageStatus: CoverageStatus
        disclaimer: string
      }
    }
  | {
      ok: false
      statusCode: 400 | 403
      code: 'VALIDATION_ERROR' | 'CHALLENGE_FAILED'
      message: string
      details?: ValidationIssue[]
    }

export async function executeCreateServiceRequest(
  deps: CreateServiceRequestDeps,
  tenant: TenantConfig,
  idempotencyKey: string,
  input: CreateServiceRequestInput,
  remoteIp?: string,
): Promise<CreateServiceRequestOutcome> {
  const ctx: TenantContext = { tenantId: tenant.tenantId, slug: tenant.slug }
  const now = deps.now ? deps.now() : new Date()

  // Rule N1: Check idempotency BEFORE Turnstile so retries after a network
  // timeout return the original folio instead of failing on a single-use token.
  const existing = await deps.repository.findRequestByIdempotencyKey(ctx, idempotencyKey)
  if (existing) {
    return {
      ok: true,
      statusCode: 200,
      data: {
        requestId: existing.id,
        folio: existing.folio,
        status: existing.status,
        coverageStatus: existing.coverageStatus,
        disclaimer: getPublicDisclaimer(existing.customerLocale),
      },
    }
  }

  // Verify Cloudflare Turnstile challenge for brand-new requests
  if (!input.challengeToken) {
    return {
      ok: false,
      statusCode: 403,
      code: 'CHALLENGE_FAILED',
      message: 'Missing verification challenge token',
    }
  }

  const verification = await deps.turnstile.verify(input.challengeToken, remoteIp)
  if (!verification.ok) {
    return {
      ok: false,
      statusCode: 403,
      code: 'CHALLENGE_FAILED',
      message: 'Verification challenge failed',
    }
  }

  // Validate against tenant's declarative JSON Schema + deterministic constraints
  const validation = validateServiceRequestPayload(tenant, input.payload, now)
  if (!validation.valid) {
    return {
      ok: false,
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'Request payload failed tenant validation',
      details: validation.issues,
    }
  }

  const coverageEval = evaluateCoverage(tenant.coverage, {
    city: input.payload['city'],
    zip: input.payload['zip'],
  })

  const requestId = `req_${randomUUID().replace(/-/g, '')}`
  const folio = generateFolio(tenant, now)
  const timestampIso = now.toISOString()
  const ttlSeconds = tenant.privacyProfile.leadRetentionDays * 86_400

  const request: ServiceRequestRecord = {
    id: requestId,
    tenantId: tenant.tenantId,
    conversationId: null,
    channel: input.channel,
    folio,
    idempotencyKey,
    status: tenant.workflow.initialState,
    coverageStatus: coverageEval.status,
    payload: input.payload,
    customerLocale: input.customerLocale,
    operatorSummary: buildOperatorSummary(tenant, input.payload, folio, coverageEval.status),
    operatorSummaryLocale: tenant.operatorLanguage,
    suggestedReply: null,
    suggestedReplyLocale: null,
    createdAt: timestampIso,
    updatedAt: timestampIso,
    ttlSeconds,
  }

  const outboxEvent: OutboxEventRecord = {
    id: `evt_${randomUUID().replace(/-/g, '')}`,
    tenantId: tenant.tenantId,
    eventType: 'service_request.created',
    payload: {
      requestId,
      folio,
      status: request.status,
      coverageStatus: request.coverageStatus,
      channel: request.channel,
    },
    status: 'pending',
    retryCount: 0,
    lastError: null,
    createdAt: timestampIso,
  }

  const { created, record } = await deps.repository.createRequestWithOutbox(ctx, {
    request,
    outboxEvent,
  })

  if (created) {
    // Notification dispatch is strictly decoupled from persistence:
    // if notification fails, the request and outbox event remain safely stored.
    try {
      await deps.notifier.dispatch(tenant, outboxEvent)
    } catch {
      // Outbox event stays pending for retry
    }
  }

  return {
    ok: true,
    statusCode: created ? 201 : 200,
    data: {
      requestId: record.id,
      folio: record.folio,
      status: record.status,
      coverageStatus: record.coverageStatus,
      disclaimer: getPublicDisclaimer(record.customerLocale),
    },
  }
}
