# Contratos Canónicos — `care-core` (Fase 0)

Este documento fija los contratos públicos y de configuración que deben cumplirse desde la Fase 0.5 en adelante.

## 1. Contrato de Entrada Pública — Fase 0.5 (Sin IA)

### `POST /v1/public/service-requests`

- **Headers requeridos:**
  - `X-Tenant-Key`: llave pública del tenant (el servidor deriva `tenantId` exclusivamente desde esta llave; nunca confía en un `tenantId` en el body).
  - `Idempotency-Key`: UUID v4 generado por el cliente para el intento de envío.
- **Body JSON:**
  ```json
  {
    "channel": "web_form",
    "customerLocale": "en-US",
    "challengeToken": "<cloudflare_turnstile_token>",
    "payload": {}
  }
  ```
- **Orden estricto de validación en servidor (Regla N1):**
  1. Resolver `tenant` desde `X-Tenant-Key` y aplicar rate limit base por IP.
  2. Consultar existencia de `(tenantId, idempotencyKey)` en repositorio. **Si ya existe, devolver `200 OK` con el folio original antes de validar Turnstile** (evita fallos en reintentos de red porque Turnstile es de un solo uso).
  3. Si no existe, validar `challengeToken` con Cloudflare Turnstile.
  4. Validar `payload` contra `tenant.requestSchema` (JSON Schema 2020-12, incluyendo condicionales `if/then`) y evaluar `tenant.constraints` de forma determinista (`not_in_past`, `within_business_hours`, `min_lead_time`).
  5. Si `tenant.coverage.type === "zip_list"`, evaluar cobertura de forma determinista aplicando la **Regla N9** (ZIP en lista → `covered`; ciudad reconocida con ZIP no coincidente → `needs_manual_review`, nunca rechazo automático).
  6. Persistir atómicamente (Transactional Batch en `/tenantId`): llave idempotente + solicitud + evento outbox.
  7. Devolver `201 Created`:
     ```json
     {
       "requestId": "req_...",
       "folio": "PC-20261207-0001",
       "status": "nueva",
       "coverageStatus": "covered",
       "disclaimer": "This is a quote request, not a confirmed appointment."
     }
     ```

## 2. Reglas de Seguridad de `externalTools` (Fase 2)

Toda herramienta externa declarada en `TenantConfig.externalTools` debe cumplir en tiempo de ejecución:
1. **Anti-SSRF:** El `endpoint` debe ser `https://`, su host debe pertenecer explícitamente a `allowedDomains` del tenant y, tras la resolución DNS previa a la conexión, debe rechazarse cualquier IP privada, loopback, link-local o reservada (`10.0.0.0/8`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, `::1`, `fc00::/7`, `fe80::/10`).
2. **Anti-reenvío (*replay*) en firmas HMAC-SHA256:** Toda petición firmada incluye headers `X-CareCore-Timestamp` (epoch segundos), `X-CareCore-Nonce` (UUID v4 único) y `X-CareCore-Signature` calculada sobre `timestamp.nonce.rawBody`, con ventana máxima de aceptación recomendada de `<= 300 s`.
3. **Aislamiento de fallos:** Timeout estricto (`timeoutMs <= 2000`), validación de `inputSchema` y `outputSchema`, y únicamente herramientas de lectura (`tier: 0`).

## 3. Modelos de Error Canónicos

| Código HTTP | `error.code` | Significado |
|---|---|---|
| `400` | `VALIDATION_ERROR` | Fallo de `requestSchema` o `constraints` (incluye lista de `details`). |
| `401` | `INVALID_TENANT_KEY` | Llave pública ausente o desconocida. |
| `403` | `CHALLENGE_FAILED` | Token de Cloudflare Turnstile inválido o expirado. |
| `429` | `RATE_LIMIT_EXCEEDED` | Límite por IP, sesión o presupuesto del tenant superado (incluye `fallback`). |
| `503` | `CORE_UNAVAILABLE` | Falla transitoria de persistencia/dependencias; el cliente debe conservar datos y activar fallback. |
