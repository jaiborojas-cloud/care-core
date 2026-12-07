# ADR-02b: Persistencia PoC en Azure Cosmos DB for NoSQL (Free Tier)

**Estado:** Aceptada para PoC (Fases 0.5 y 1)  
**Fecha:** 7 de diciembre de 2026  
**Relación:** Extiende/adapta el ADR-02 de `pinkscleaning/docs/PROPUESTA_CORE_IA_ATENCION_CLIENTES.md` (v2.1) para cumplir la restricción explícita de costo de PoC (*casi gratis*).

---

## Contexto

La propuesta v2.1 recomendó **Azure Database for PostgreSQL Flexible Server (`B1ms`)** (~\$13–\$18 USD/mes fijos) para producción multi-tenant. Al iniciar la Fase 0 como **PoC**, se definió como objetivo mantener el costo fijo mensual cercano a **\$0 USD** dentro de la suscripción `workshop` en `centralus` (co-localizada con `stapp-pinkscleaning-web` y ~10–15 ms de Chicago).

Se verificó en `workshop` (`3ef2b8e9-3cae-4e36-a9c0-b3dd5e4c1458`) que no existe ninguna cuenta de Cosmos DB, por lo que el cupo de **Azure Cosmos DB Free Tier** (1 cuenta por suscripción, **1,000 RU/s y 25 GB gratis de por vida**) está disponible.

---

## Decisión

Adoptar **Azure Cosmos DB for NoSQL (Free Tier)** como adaptador inicial de `RepositoryPort` y `RateLimiterPort` para el PoC:

- **Región:** `centralus` (misma región que los sitios Static Web Apps del usuario y con `gpt-5-mini` / `gpt-5.4-mini` en GA).
- **Base de datos:** `carecore` con throughput compartido de `1,000 RU/s` (dentro del Free Tier; límite de gasto sin escalar automáticamente más allá de 1,000 RU/s).
- **Contenedores y claves de partición:**
  1. `tenants` — Partition key: `/id` (solo lectura desde la app pública).
  2. `service_requests` — Partition key: `/tenantId` (TTL por documento según `privacyProfile.leadRetentionDays`, índice único lógico por `idempotencyKey` mediante documento de reserva `idem:{idempotencyKey}` en la misma partición `/tenantId`).
  3. `conversations` — Partition key: `/tenantId` (TTL por documento según `privacyProfile.conversationRetentionDays`).
  4. `knowledge_docs` — Partition key: `/tenantId` (listo para política vectorial DiskANN si crece el volumen documental en Fase 2+).
  5. `rate_limits` — Partition key: `/bucketKey` (TTL automático por ventana de tiempo, p. ej. 60 s / 86,400 s).
  6. `audit_logs` — Partition key: `/tenantId` (TTL configurable).

---

## Cómo se Preservan las Garantías de la Propuesta v2.1

| Garantía v2.1 | En PostgreSQL (ADR-02) | En Cosmos DB Free Tier (ADR-02b) |
|---|---|---|
| **Aislamiento multi-tenant (A2)** | `FORCE ROW LEVEL SECURITY` + `SET LOCAL app.tenant_id` | El `CosmosRepository` exige `TenantContext` autenticado en toda firma y fija obligatoriamente `partitionKey = ctx.tenantId` en **toda** lectura/escritura (sin queries cross-partition en rutas de datos de tenant). Prueba negativa obligatoria en CI verificando que `tenant_a` nunca lee ni escribe documentos de `tenant_b`. |
| **Idempotencia + Outbox atómico** | Transacción ACID (`service_requests` + `outbox_events`) + índice único `(tenant_id, idempotency_key)` | **Transactional Batch** de Cosmos DB dentro de la misma partición `/tenantId`: crea atómicamente en un solo commit (1) documento `idem:{idempotencyKey}` (falla con `409 Conflict` si ya existe), (2) documento `req:{requestId}` y (3) documento `outbox:{eventId}`. |
| **Retención / TTL de PII (A5)** | Cron job de borrado | **TTL nativo** por ítem en Cosmos DB (`ttl` en segundos derivado de `privacyProfile.conversationRetentionDays` y `leadRetentionDays`). |
| **Rate limiting compartido (A3/N3)** | Tabla `rate_limit_buckets` en PG | Contenedor `rate_limits` con TTL automático por ventana y `etag` optimista, compartido entre múltiples réplicas de ACA. |
| **RAG futuro (ADR-03)** | `pgvector` | Inyección directa en prefijo cacheable para tenants pequeños; DiskANN nativo en `knowledge_docs` si crece la KB. |
| **Notificaciones sin correo (PoC)** | Outbox Worker → ACS Email | En Fase 0.5 se usa `LogOnlyNotifier` detrás de `NotificationPort` (correo omitido temporalmente hasta migrar/configurar DNS en Cloudflare). |

---

## Trade-offs y Plan de Salida

- **Ventajas:** \$0/mes fijos permanentes, 0 *cold start* (a diferencia de Azure SQL Serverless con auto-pause), TTL nativo sin mantenimiento y modelos JSON nativos alineados al esquema flexible `payload` por tenant.
- **Limitaciones aceptadas para PoC:** Sin joins SQL arbitrarios ni consultas ad-hoc complejas (mitigado usando vistas por partición `/tenantId` en la futura bandeja de Fase 2).
- **Portabilidad garantizada:** Todo acceso a datos pasa por `src/ports/repository.ts`. Si al graduar el PoC a producción se prefiere PostgreSQL Flexible Server (`ADR-02`), solo se agrega un adaptador `PostgresRepository` sin modificar contratos, dominio ni canales.
