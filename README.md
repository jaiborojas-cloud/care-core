# care-core

Core desacoplado, multi-tenant y multi-canal de atención a clientes sobre **Microsoft Azure**, diseñado bajo **Arquitectura Hexagonal (Ports & Adapters)** para servir múltiples verticales de negocio mediante configuración declarativa (`TenantConfig`), sin acoplar lógica de negocio ni canales al código del Core.

## Principios de Diseño

- **Desacoplamiento total:** El Core no conoce el giro de negocio ni el frontend que lo consume. Cada servicio (limpieza, restaurante, pastelería, etc.) entra mediante un archivo `TenantConfig` declarativo (`requestSchema`, `constraints`, `coverage`, `workflow`, `externalTools`, `privacyProfile`, `ai`).
- **Secuencia basada en evidencia:**
  - **Fase 0 (actual):** Gobierno, contratos tipados y ejecutables, prueba automatizada de 3 verticales, ADR-02b (Cosmos DB Free Tier para PoC casi gratis) y plantilla Terraform.
  - **Fase 0.5 (siguiente):** API transaccional sin IA (`POST /v1/public/service-requests`), persistencia en Cosmos DB Free Tier, folio, idempotencia antes de Turnstile, integración con `pinkscleaning` y medición de 2–4 semanas.
  - **Compuerta Go/No-Go:** Decisión con datos reales antes de activar el LLM.
  - **Fase 1:** Motor conversacional IA sin streaming (para garantizar guardrails post-LLM reales), confirmación determinista por clic y ≥ 100 evaluaciones × 5 ejecuciones.
  - **Fase 2:** Bandeja multi-tenant (Microsoft Entra ID), onboarding de Tenant #2 de otra vertical sin cambiar el Core, `externalTools` con protección anti-SSRF y anti-replay HMAC, y adaptador SMS (A2P 10DLC).
- **PoC casi gratis en Azure (`workshop` / `centralus`):**
  - Azure Container Apps (Consumption, `min_replicas = 0`) + Cosmos DB for NoSQL Free Tier (`1,000 RU/s + 25 GB` gratis permanente) + Cloudflare Turnstile Free + alerta de presupuesto mensual de \$5 USD.
  - Notificaciones por correo omitidas temporalmente en el PoC (`LogOnlyNotifier` detrás de `NotificationPort`).

## Estructura del Repositorio

```text
care-core/
├── docs/
│   ├── CONTRACTS.md                           # Contratos HTTP, errores, seguridad y reglas deterministas
│   └── adr/
│       └── ADR-02b-cosmosdb-free-tier-poc.md  # Decisión PoC de Cosmos DB Free Tier ($0/mes)
├── infra/terraform/                           # Infraestructura Azure PoC (workshop / centralus)
├── src/
│   ├── contracts/                             # Esquemas Zod y tipos canónicos (TenantConfig, ServiceRequest)
│   ├── domain/                                # Validación JSON Schema + constraints, coverage (N9), workflow
│   └── ports/                                 # Interfaces hexagonales (Repository, Notification, RateLimit, Turnstile)
├── tenants/
│   ├── pinkscleaning.json                     # Tenant #1 (piloto US-IL, ai.enabled=false en Fase 0.5)
│   └── examples/
│       ├── bistro-demo.json                   # Prueba de estrés Vertical #2 (Restaurante MX)
│       └── dulce-taller.json                  # Prueba de estrés Vertical #3 (Pastelería MX con if/then + radius)
└── tests/                                     # Pruebas automatizadas multi-vertical y de contratos
```

## Validación Local

```bash
npm ci
npm run typecheck
npm test
```

## Política de Secretos

Este repositorio **nunca** debe contener claves de Azure, tokens de Cloudflare Turnstile, secretos HMAC ni datos reales de clientes. Toda configuración sensible se inyecta vía variables de entorno / secretos gestionados de Azure Container Apps.
