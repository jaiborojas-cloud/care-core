import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { LogOnlyNotifier } from '../src/adapters/integrations/logOnlyNotifier.js'
import { LocalDevTurnstileVerifier } from '../src/adapters/integrations/turnstile.js'
import { InMemoryRateLimiter } from '../src/adapters/memory/inMemoryRateLimiter.js'
import { InMemoryRepository } from '../src/adapters/memory/inMemoryRepository.js'
import { buildApp, tenantConfigSchema, type TenantConfig } from '../src/index.js'

function loadTenant(relativePath: string): TenantConfig {
  return tenantConfigSchema.parse(
    JSON.parse(readFileSync(resolve(process.cwd(), relativePath), 'utf8')),
  )
}

function createTestHarness() {
  const repo = new InMemoryRepository()
  const pinks = loadTenant('tenants/pinkscleaning.json')
  const bistro = loadTenant('tenants/examples/bistro-demo.json')
  const dulce = loadTenant('tenants/examples/dulce-taller.json')

  repo.registerTenant('pk_test_pinks', pinks)
  repo.registerTenant('pk_test_bistro', bistro)
  repo.registerTenant('pk_test_dulce', dulce)

  const logs: Record<string, unknown>[] = []
  const notifier = new LogOnlyNotifier((entry) => logs.push(entry))
  const rateLimiter = new InMemoryRateLimiter()
  const turnstile = new LocalDevTurnstileVerifier(new Set(['valid-turnstile-token']))

  const fixedNow = new Date('2026-12-08T17:00:00Z') // Tue 11:00 Chicago / 11:00 Mexico City
  const app = buildApp({
    repository: repo,
    rateLimiter,
    turnstile,
    notifier,
    rateLimitPerMinutePerIp: 5,
    now: () => fixedNow,
  })

  return { app, repo, pinks, bistro, dulce, logs }
}

test('GET /health returns ok status', async () => {
  const { app } = createTestHarness()
  const res = await app.inject({ method: 'GET', url: '/health' })
  assert.equal(res.statusCode, 200)
  assert.equal(res.json().status, 'ok')
})

test("POST /v1/public/service-requests: creates Pink's Cleaning request with folio, CORS, and outbox", async () => {
  const { app, repo, pinks, logs } = createTestHarness()
  const res = await app.inject({
    method: 'POST',
    url: '/v1/public/service-requests',
    headers: {
      origin: 'https://www.pinkscleaning.com',
      'x-tenant-key': 'pk_test_pinks',
      'idempotency-key': '11111111-1111-4111-8111-111111111111',
    },
    payload: {
      channel: 'web_form',
      customerLocale: 'en-US',
      challengeToken: 'valid-turnstile-token',
      payload: {
        name: 'Taylor Smith',
        phone: '847-555-0123',
        service: 'Deep cleaning',
        property: 'House',
        city: 'Gurnee',
        zip: '60031',
        preferredDate: '2026-12-12',
        notes: 'Please focus on kitchen',
      },
    },
  })

  assert.equal(res.statusCode, 201)
  assert.equal(res.headers['access-control-allow-origin'], 'https://www.pinkscleaning.com')
  const body = res.json()
  assert.match(body.folio, /^PC-20261208-[0-9A-F]{4}$/)
  assert.equal(body.status, 'nueva')
  assert.equal(body.coverageStatus, 'covered')
  assert.match(body.disclaimer, /not a confirmed appointment/i)

  // Verify stored record has Spanish template summary with intact raw customer values (Rule N4)
  const stored = await repo.findRequestById(
    { tenantId: pinks.tenantId, slug: pinks.slug },
    body.requestId,
  )
  assert.ok(stored)
  assert.equal(stored.operatorSummaryLocale, 'es-MX')
  assert.match(stored.operatorSummary, /Nueva solicitud recibida/)
  assert.match(stored.operatorSummary, /Please focus on kitchen/)

  // Verify LogOnlyNotifier redacted PII (phone/notes must NOT appear in operational log)
  assert.equal(logs.length, 1)
  const logSerialized = JSON.stringify(logs[0])
  assert.ok(!logSerialized.includes('847-555-0123'))
  assert.ok(!logSerialized.includes('Taylor Smith'))
})

test('Rule N1: idempotent retry returns original 200 folio BEFORE Turnstile check even with expired token', async () => {
  const { app } = createTestHarness()
  const headers = {
    'x-tenant-key': 'pk_test_pinks',
    'idempotency-key': '22222222-2222-4222-8222-222222222222',
  }

  const first = await app.inject({
    method: 'POST',
    url: '/v1/public/service-requests',
    headers,
    payload: {
      channel: 'web_form',
      customerLocale: 'en-US',
      challengeToken: 'valid-turnstile-token',
      payload: {
        name: 'Jordan Lee',
        phone: '312-555-0199',
        service: 'House cleaning',
        city: 'Round Lake',
        zip: '60073',
      },
    },
  })
  assert.equal(first.statusCode, 201)

  // Retry after simulated timeout with an already-spent/invalid Turnstile token
  const retry = await app.inject({
    method: 'POST',
    url: '/v1/public/service-requests',
    headers,
    payload: {
      channel: 'web_form',
      customerLocale: 'en-US',
      challengeToken: 'spent-or-invalid-token',
      payload: {
        name: 'Jordan Lee',
        phone: '312-555-0199',
        service: 'House cleaning',
        city: 'Round Lake',
        zip: '60073',
      },
    },
  })
  assert.equal(retry.statusCode, 200)
  assert.equal(retry.json().folio, first.json().folio)
  assert.equal(retry.json().requestId, first.json().requestId)
})

test('rejects invalid Turnstile token on new request with 403 and invalid tenant key with 401', async () => {
  const { app } = createTestHarness()

  const badTenant = await app.inject({
    method: 'POST',
    url: '/v1/public/service-requests',
    headers: { 'x-tenant-key': 'pk_unknown', 'idempotency-key': '33333333-3333-4333-8333-333333333333' },
    payload: { channel: 'web_form', customerLocale: 'en-US', payload: {} },
  })
  assert.equal(badTenant.statusCode, 401)
  assert.equal(badTenant.json().error.code, 'INVALID_TENANT_KEY')

  const badChallenge = await app.inject({
    method: 'POST',
    url: '/v1/public/service-requests',
    headers: { 'x-tenant-key': 'pk_test_pinks', 'idempotency-key': '44444444-4444-4444-8444-444444444444' },
    payload: {
      channel: 'web_form',
      customerLocale: 'en-US',
      challengeToken: 'invalid-token',
      payload: {
        name: 'Bot',
        phone: '312-555-0000',
        service: 'House cleaning',
        city: 'Round Lake',
        zip: '60073',
      },
    },
  })
  assert.equal(badChallenge.statusCode, 403)
  assert.equal(badChallenge.json().error.code, 'CHALLENGE_FAILED')
})

test('enforces per-IP rate limiting (429 with fallback) and notification decoupling', async () => {
  const repo = new InMemoryRepository()
  const pinks = loadTenant('tenants/pinkscleaning.json')
  repo.registerTenant('pk_test_pinks', pinks)

  // Failing notifier must NOT lose the persisted request
  const failingNotifier = {
    async dispatch() {
      throw new Error('Simulated email/notifier outage')
    },
  }

  const app = buildApp({
    repository: repo,
    rateLimiter: new InMemoryRateLimiter(),
    turnstile: new LocalDevTurnstileVerifier(new Set(['ok'])),
    notifier: failingNotifier,
    rateLimitPerMinutePerIp: 2,
  })

  for (let i = 1; i <= 2; i++) {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/public/service-requests',
      headers: {
        'x-tenant-key': 'pk_test_pinks',
        'idempotency-key': `req-key-000${i}-valid`,
      },
      payload: {
        channel: 'web_form',
        customerLocale: 'en-US',
        challengeToken: 'ok',
        payload: {
          name: `Customer ${i}`,
          phone: '847-555-0100',
          service: 'House cleaning',
          city: 'Round Lake',
          zip: '60073',
        },
      },
    })
    assert.equal(res.statusCode, 201)
  }

  // 3rd request within the same minute must hit 429 with fallback contact
  const blocked = await app.inject({
    method: 'POST',
    url: '/v1/public/service-requests',
    headers: {
      'x-tenant-key': 'pk_test_pinks',
      'idempotency-key': 'req-key-0003-valid',
    },
    payload: {
      channel: 'web_form',
      customerLocale: 'en-US',
      challengeToken: 'ok',
      payload: {
        name: 'Customer 3',
        phone: '847-555-0100',
        service: 'House cleaning',
        city: 'Round Lake',
        zip: '60073',
      },
    },
  })
  assert.equal(blocked.statusCode, 429)
  assert.equal(blocked.json().error.code, 'RATE_LIMIT_EXCEEDED')
  assert.equal(blocked.json().error.fallback.phoneE164, '+13123072948')
})

test('Rule A2 (multi-tenant isolation): Tenant A cannot read or update Tenant B requests, and all 3 verticals share one endpoint', async () => {
  const { app, repo, pinks, bistro, dulce } = createTestHarness()

  // Submit a Bistro Demo restaurant reservation over the EXACT same endpoint
  const bistroRes = await app.inject({
    method: 'POST',
    url: '/v1/public/service-requests',
    headers: {
      'x-tenant-key': 'pk_test_bistro',
      'idempotency-key': '55555555-5555-4555-8555-555555555555',
    },
    payload: {
      channel: 'web_form',
      customerLocale: 'es-MX',
      challengeToken: 'valid-turnstile-token',
      payload: {
        guestName: 'Carlos Ruiz',
        phone: '5511223344',
        partySize: 4,
        date: '2026-12-08',
        time: '19:00',
      },
    },
  })
  assert.equal(bistroRes.statusCode, 201)
  assert.match(bistroRes.json().folio, /^RES-20261208-[0-9A-F]{4}$/)
  assert.equal(bistroRes.json().status, 'solicitada')

  // Submit a Dulce Taller bakery order over the EXACT same endpoint
  const dulceRes = await app.inject({
    method: 'POST',
    url: '/v1/public/service-requests',
    headers: {
      'x-tenant-key': 'pk_test_dulce',
      'idempotency-key': '66666666-6666-4666-8666-666666666666',
    },
    payload: {
      channel: 'web_form',
      customerLocale: 'es-MX',
      challengeToken: 'valid-turnstile-token',
      payload: {
        customerName: 'María López',
        phone: '5599887766',
        cakeType: 'Pastel personalizado',
        servings: 30,
        deliveryDate: '2026-12-12',
        fulfillment: 'Envío a domicilio',
        deliveryNeighborhoodOrZip: 'Condesa 06140',
      },
    },
  })
  assert.equal(dulceRes.statusCode, 201)
  assert.match(dulceRes.json().folio, /^PED-20261208-[0-9A-F]{4}$/)
  assert.equal(dulceRes.json().status, 'borrador')

  // Negative cross-tenant isolation test: Pink's Cleaning context MUST NOT see Bistro or Dulce records
  const pinksCtx = { tenantId: pinks.tenantId, slug: pinks.slug }
  const bistroCtx = { tenantId: bistro.tenantId, slug: bistro.slug }
  const dulceCtx = { tenantId: dulce.tenantId, slug: dulce.slug }

  assert.equal(await repo.findRequestById(pinksCtx, bistroRes.json().requestId), null)
  assert.equal(await repo.findRequestById(pinksCtx, dulceRes.json().requestId), null)
  assert.equal(await repo.findRequestById(bistroCtx, dulceRes.json().requestId), null)
  assert.ok(await repo.findRequestById(bistroCtx, bistroRes.json().requestId))
  assert.ok(await repo.findRequestById(dulceCtx, dulceRes.json().requestId))

  await assert.rejects(
    () => repo.updateRequestStatus(pinksCtx, bistroRes.json().requestId, 'cerrada', new Date().toISOString()),
    /not found in tenant partition/,
  )
})
