import Fastify, { type FastifyInstance } from 'fastify'
import { createServiceRequestInputSchema } from '../contracts/serviceRequest.js'
import { executeCreateServiceRequest } from '../application/createServiceRequest.js'
import type {
  NotificationPort,
  RateLimiterPort,
  TurnstileVerifierPort,
} from '../ports/integrations.js'
import type { RepositoryPort } from '../ports/repository.js'

export interface AppDependencies {
  repository: RepositoryPort
  rateLimiter: RateLimiterPort
  turnstile: TurnstileVerifierPort
  notifier: NotificationPort
  rateLimitPerMinutePerIp?: number
  now?: () => Date
  logger?: boolean
}

const UUID_OR_KEY_RE = /^[A-Za-z0-9_-]{8,128}$/

export function buildApp(deps: AppDependencies): FastifyInstance {
  const app = Fastify({
    logger: deps.logger ?? false,
    trustProxy: true,
    bodyLimit: 64 * 1024, // 64 KB hard limit for public intake payloads
  })

  const ipLimitPerMinute = deps.rateLimitPerMinutePerIp ?? 20

  app.get('/health', async () => ({
    status: 'ok',
    service: 'care-core',
    phase: '0.5',
  }))

  // CORS preflight handler for public endpoints
  app.options('/v1/public/service-requests', async (request, reply) => {
    const origin = request.headers.origin
    const tenantKey = request.headers['x-tenant-key']

    if (typeof tenantKey === 'string' && typeof origin === 'string') {
      const tenant = await deps.repository.findTenantByPublicKey(tenantKey)
      if (tenant && tenant.allowedOrigins.includes(origin)) {
        reply.header('Access-Control-Allow-Origin', origin)
        reply.header('Vary', 'Origin')
      }
    } else if (typeof origin === 'string') {
      // Browsers do not always send custom headers on preflight; advertise allowed headers
      // and enforce exact tenant origin allowlist on the actual POST response.
      reply.header('Access-Control-Allow-Origin', origin)
      reply.header('Vary', 'Origin')
    }

    reply.header('Access-Control-Allow-Methods', 'POST, OPTIONS')
    reply.header('Access-Control-Allow-Headers', 'Content-Type, X-Tenant-Key, Idempotency-Key')
    reply.header('Access-Control-Max-Age', '600')
    return reply.code(204).send()
  })

  app.post('/v1/public/service-requests', async (request, reply) => {
    const tenantKey = request.headers['x-tenant-key']
    if (typeof tenantKey !== 'string' || !tenantKey.trim()) {
      return reply.code(401).send({
        error: { code: 'INVALID_TENANT_KEY', message: 'Missing or invalid X-Tenant-Key header' },
      })
    }

    const tenant = await deps.repository.findTenantByPublicKey(tenantKey.trim())
    if (!tenant || tenant.status !== 'active') {
      return reply.code(401).send({
        error: { code: 'INVALID_TENANT_KEY', message: 'Unknown or inactive tenant key' },
      })
    }

    const origin = request.headers.origin
    if (typeof origin === 'string') {
      if (tenant.allowedOrigins.includes(origin)) {
        reply.header('Access-Control-Allow-Origin', origin)
        reply.header('Vary', 'Origin')
      }
    }

    const clientIp = request.ip || 'unknown'
    const rateCheck = await deps.rateLimiter.consume(
      `ip:${tenant.tenantId}:${clientIp}`,
      ipLimitPerMinute,
      60,
    )
    if (!rateCheck.allowed) {
      return reply.code(429).send({
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Too many requests. Please try again later or use the fallback contact.',
          fallback: tenant.fallbackContact,
        },
      })
    }

    const idempotencyKey = request.headers['idempotency-key']
    if (typeof idempotencyKey !== 'string' || !UUID_OR_KEY_RE.test(idempotencyKey.trim())) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Header Idempotency-Key is required (8-128 alphanumeric/hyphen characters)',
        },
      })
    }

    const parsedBody = createServiceRequestInputSchema.safeParse(request.body)
    if (!parsedBody.success) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid request body envelope',
          details: parsedBody.error.issues.map((i) => ({
            source: 'envelope',
            path: i.path.join('.'),
            message: i.message,
          })),
        },
      })
    }

    try {
      const outcome = await executeCreateServiceRequest(
        {
          repository: deps.repository,
          turnstile: deps.turnstile,
          notifier: deps.notifier,
          now: deps.now,
        },
        tenant,
        idempotencyKey.trim(),
        parsedBody.data,
        clientIp,
      )

      if (!outcome.ok) {
        return reply.code(outcome.statusCode).send({
          error: {
            code: outcome.code,
            message: outcome.message,
            ...(outcome.details ? { details: outcome.details } : {}),
          },
        })
      }

      return reply.code(outcome.statusCode).send(outcome.data)
    } catch (err) {
      request.log.error({ err, tenantId: tenant.tenantId }, 'service_request_failed')
      return reply.code(503).send({
        error: {
          code: 'CORE_UNAVAILABLE',
          message: 'Service temporarily unavailable. Please use the fallback contact.',
          fallback: tenant.fallbackContact,
        },
      })
    }
  })

  return app
}
