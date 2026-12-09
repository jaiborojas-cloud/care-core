import { resolve } from 'node:path'
import { loadTenantsFromDirectory } from './adapters/config/tenantLoader.js'
import { CosmosRateLimiter } from './adapters/cosmos/cosmosRateLimiter.js'
import { CosmosRepository } from './adapters/cosmos/cosmosRepository.js'
import { LogOnlyNotifier } from './adapters/integrations/logOnlyNotifier.js'
import {
  CloudflareTurnstileVerifier,
  LocalDevTurnstileVerifier,
} from './adapters/integrations/turnstile.js'
import { InMemoryRateLimiter } from './adapters/memory/inMemoryRateLimiter.js'
import { InMemoryRepository } from './adapters/memory/inMemoryRepository.js'
import { buildApp } from './http/app.js'
import type { RateLimiterPort, TurnstileVerifierPort } from './ports/integrations.js'
import type { RepositoryPort } from './ports/repository.js'

const port = Number(process.env.PORT ?? 8080)
const host = process.env.HOST ?? '0.0.0.0'
const tenantsDir = resolve(process.cwd(), process.env.TENANTS_DIR ?? 'tenants')
const loaded = loadTenantsFromDirectory(tenantsDir, process.env.TENANT_PUBLIC_KEYS)

const storageBackend = process.env.STORAGE_BACKEND ?? (process.env.COSMOS_ENDPOINT ? 'cosmos' : 'memory')

let repository: RepositoryPort
let rateLimiter: RateLimiterPort

if (storageBackend === 'cosmos') {
  const endpoint = process.env.COSMOS_ENDPOINT
  const databaseName = process.env.COSMOS_DATABASE ?? 'carecore'
  if (!endpoint) {
    throw new Error('COSMOS_ENDPOINT is required when STORAGE_BACKEND=cosmos')
  }
  repository = new CosmosRepository({
    endpoint,
    databaseName,
    key: process.env.COSMOS_KEY,
    tenantsByPublicKey: loaded.byPublicKey,
  })
  rateLimiter = new CosmosRateLimiter({
    endpoint,
    databaseName,
    key: process.env.COSMOS_KEY,
  })
} else {
  const memRepo = new InMemoryRepository()
  for (const [key, cfg] of loaded.byPublicKey.entries()) {
    memRepo.registerTenant(key, cfg)
  }
  repository = memRepo
  rateLimiter = new InMemoryRateLimiter()
}

let turnstile: TurnstileVerifierPort
if (process.env.TURNSTILE_MODE === 'disabled_local' && process.env.NODE_ENV !== 'production') {
  turnstile = new LocalDevTurnstileVerifier()
} else {
  turnstile = new CloudflareTurnstileVerifier(process.env.TURNSTILE_SECRET_KEY ?? '')
}

const app = buildApp({
  repository,
  rateLimiter,
  turnstile,
  notifier: new LogOnlyNotifier(),
  logger: true,
})

await app.listen({ port, host })
