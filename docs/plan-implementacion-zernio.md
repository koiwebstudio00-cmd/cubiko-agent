# Plan de implementación — Zernio en el panel de Lamelas (WhatsApp + Instagram)

**Fecha:** 2026-08-17 · **Estado histórico:** plan ejecutado parcialmente; WhatsApp está implementado en código, Instagram y respuesta desde el panel siguen fuera
**Docs relacionados:** `migracion-zernio.md` (evaluación técnica de Zernio, léase primero) · `plataformas-whatsapp.md` · `arquitectura-agente.md` · `modelo-datos-agente.md` · `contrato-agente-api.md` · Backend: `../backend/permisos-rls.md`, `../backend/webhooks.md`, `../backend/diagrama-er.md`, `../backend/CLAUDE.md`

## 0. Supuestos que fijan este plan (confirmados por el cliente, 2026-08-17)

> Esta sección registra los supuestos de ese momento. Para arquitectura y
> contrato actuales usar `arquitectura-agente.md` y
> `contrato-agente-api.md`. El repositorio no confirma por sí solo qué cuenta o
> número está conectado en producción.

1. **El número de WhatsApp todavía no está conectado a Meta.** No hay WABA, no hay System User, no hay token permanente — se arranca de cero. Esto descarta el flujo rápido `connect/whatsapp/credentials` de `migracion-zernio.md` §2.1(a): hay que ir por el **Embedded Signup completo** (`onboarding=api`), que incluye verificación de negocio en Meta Business Manager.
2. **La conexión se hace desde el panel de Lamelas** (no desde Meta Business Suite a mano, no desde una consola interna). Un admin de Lamelas hace clic en un botón dentro del panel y termina con el número conectado. Esto agrega una superficie de UI nueva que no estaba en el alcance original de `contrato-agente-api.md`.
3. **Objetivo final (no de este ciclo): bandeja de WhatsApp bidireccional gestionada 100% desde el panel** (recibir y responder). Queda como norte de arquitectura — el modelo de datos y el webhook entrante se diseñan pensando en que esto va a existir — pero **no se implementa todavía**.
4. **Instagram entra en el mismo esfuerzo de arquitectura**, mismo patrón de conexión y misma bandeja — pero **WhatsApp es la prioridad de este ciclo**. Instagram se puede planificar en paralelo pero no compite por recursos con WhatsApp.
5. **Prioridad y alcance de este ciclo (aclarado 2026-08-17): WhatsApp primero, y solo la mitad del canal.** Se implementa **(A) conectar el número desde el panel** y **(B) recibir mensajes → alimentar al agente de IA**. **(C) responder desde el panel queda explícitamente pospuesta para más adelante** — no se toca código de envío-desde-panel en este ciclo. §6 de este documento queda como diseño de referencia para cuando se retome, no como trabajo a hacer ahora.

Esto convierte el trabajo en tres piezas, de las cuales **solo A y B están en alcance ahora**: **(A) conectar canales desde el panel**, **(B) recibir mensajes → alimentar al agente de IA** (ya especificado en `contrato-agente-api.md`, solo cambia el transporte), **(C) responder desde el panel** (pieza nueva, no existía en el contrato v2.1 — **diferida**).

---

## 1. Estado actual verificado (qué hay y qué falta, contra el código real)

Verificado leyendo el código el 2026-08-17, no asumido:

| Pieza | Estado |
|---|---|
| `LeadCanal` (`back-lamelas/prisma/schema.prisma:131-139`) | Ya incluye `whatsapp`, `instagram`, `messenger` — alguien lo previó |
| `ConversacionCanal` (`schema.prisma:157-162`) | Solo `whatsapp \| web` — **falta `instagram`** |
| `agent/routes.ts:125` (`abrirSchema.canal`) | Zod enum `["whatsapp", "web"]` — **falta `instagram`** |
| `agent/service.ts:165,201,225` | Tipo TS `"whatsapp" \| "web"` y lógica de nombre/teléfono provisorio atada a esos dos — **necesita rama para instagram** |
| Módulo `integrations` (`routes.ts`, `service.ts`, `repo.ts`) | Hoy es CRUD de API keys con scopes, nada de conexión OAuth a proveedores externos — **es donde va a vivir la conexión Zernio, pero hay que construirla entera** |
| Panel `lamelas`: `/configuracion` | Solo gestiona API keys (`components/settings/api-key-*.tsx`) — **no hay pantalla de "conectar canal"** |
| Panel `lamelas`: `consultas/[id]` | Ya tiene vista de chat (`lead-conversation.tsx`), `take`/`release` funcionando (`actions/conversations.ts`) — **es de solo lectura, no hay input para responder** |
| Backend: `POST /v1/conversations/:id/messages` (con sesión, para el panel) | **No existe.** Solo existe `POST /v1/agent/conversations/:id/messages` con API key, para que n8n registre mensajes — no está pensado para que un vendedor mande una respuesta desde el navegador |
| Webhook entrante (Meta o Zernio) | **No existe.** `webhooks.md:78` deja anotado explícitamente que los conectores entrantes "se especifican cuando se construyan esos canales" — es ahora |
| `Rol` RLS (`lib/prisma.ts:10-18`) | Ya incluye `agent` como contexto de máquina — reutilizable para el worker que procesa eventos de Zernio |
| Patrón de worker con cola en tabla + polling | Ya existe y funciona: `modules/webhooks/worker.ts` (outbox saliente, `setInterval` cada 15s, contexto `worker`) — **se reutiliza el mismo patrón para la cola entrante** |

**Conclusión:** no hay que pelear contra código existente, casi todo lo que falta es aditivo. El único desvío del contrato v2.1 es que `contrato-agente-api.md` asumía que el envío real de mensajes seguía siendo trabajo de n8n (E1) — este plan lo mueve a `back-lamelas` antes de lo previsto, porque "responder desde el panel" lo exige.

---

## 2. Arquitectura objetivo

```
┌─────────────┐        ┌──────────────────────────┐        ┌────────┐        ┌──────────┐
│ Panel        │  HTTP  │      back-lamelas         │  HTTP  │ Zernio │  HTTP  │  Meta    │
│ (lamelas)    │◄──────►│  módulos: integrations,    │◄──────►│  API   │◄──────►│ WhatsApp │
│              │ sesión │  agent, (nuevo) inbox      │  key   │        │        │ / IG     │
└─────────────┘        └──────────────────────────┘        └────────┘        └──────────┘
                              ▲
                              │ webhook entrante
                              │ (firma HMAC, sin sesión)
                              │
                        ┌──────────────┐
                        │ Zernio        │
                        │ (eventos)     │
                        └──────────────┘
```

Reglas de diseño que se derivan de `migracion-zernio.md` §4 y del CLAUDE.md del repo:

- El panel **nunca habla con Zernio directamente**. Todo pasa por `back-lamelas` (sesión + RLS del lado panel, API key + scope del lado n8n).
- El webhook entrante de Zernio es **un único endpoint público**, sin sesión ni API key — la seguridad es la firma HMAC. Igual que cualquier endpoint público del repo, necesita su propio análisis de exposición (regla 9 del CLAUDE.md, aunque no sea "público" en el sentido de exponer datos de propiedades, sí lo es en el sentido de no tener auth de sesión).
- El primer tramo de ese webhook (recibir + verificar firma + encolar) corre **fuera** del tenant-context, porque todavía no sabemos a qué tenant pertenece el evento — es la misma excepción ya documentada para `health`/`auth` (regla 2 del CLAUDE.md). Recién en el worker, después de resolver `accountId → tenant_id`, se entra a `runWithContext`.

---

## 3. Modelo de datos — migraciones nuevas

Todas con `prisma migrate dev --create-only` + revisión manual del SQL (regla 4). Se proponen tres migraciones separadas, cada una revisable de forma independiente:

### 3.1 `ConversacionCanal` + `instagram`

```sql
alter type conversacion_canal add value 'instagram';
```
(Postgres exige que el `alter type ... add value` corra fuera de una transacción que ya usó el enum — chequear que Prisma lo genere en su propia migración, sin mezclarlo con otro DDL en el mismo archivo.)

### 3.2 Tabla `channel_accounts` (mapeo tenant ↔ cuenta Zernio)

Vive conceptualmente en `modules/integrations/` (dueño de credenciales de sistemas externos, `contrato-agente-api.md` §0.2).

```sql
create table channel_accounts (
  id                  uuid primary key default gen_random_uuid(),
  tenant_id           uuid not null references tenants(id),
  canal               text not null check (canal in ('whatsapp')),  -- + 'instagram' cuando se retome, regla 10
  zernio_profile_id   text not null,
  zernio_account_id   text not null,
  -- snapshot liviano para mostrar en el panel sin ir a pedirle a Zernio cada vez
  display_name        text,               -- verifiedName (Meta)
  display_phone       text,               -- E.164
  estado              text not null default 'activa'
                       check (estado in ('activa', 'desconectada', 'error')),
  conectada_por       uuid references users(id),   -- quién hizo el connect flow
  conectada_at        timestamptz not null default now(),
  actualizada_at      timestamptz not null default now()
);
-- Un tenant no puede tener dos cuentas activas del mismo canal (evita ambigüedad
-- de "a qué número le llegó esto" — 1 inmobiliaria, 1 número de WhatsApp, 1 IG).
create unique index channel_accounts_tenant_canal_activa_uq
  on channel_accounts (tenant_id, canal) where estado = 'activa';
-- Clave del join en el webhook entrante: accountId (Zernio) → tenant.
create unique index channel_accounts_zernio_account_uq
  on channel_accounts (zernio_account_id);
```

Policies RLS: `admin` ve y gestiona las de su tenant (conectar/desconectar es acción de admin, igual que las API keys); contexto `worker` necesita SELECT para resolver el mapeo en el webhook.

### 3.3 Tabla `channel_webhook_events` (cola de entrada)

Mismo patrón que `webhook_deliveries` (outbox saliente) pero en sentido inverso — entrada, no salida.

```sql
create table channel_webhook_events (
  id              uuid primary key default gen_random_uuid(),
  zernio_event_id text not null unique,     -- dedupe: at-least-once delivery de Zernio
  evento          text not null,            -- message.received, conversation.started, ...
  payload         jsonb not null,
  estado          text not null default 'pendiente'
                  check (estado in ('pendiente', 'procesado', 'error')),
  intentos        int not null default 0,
  error_detalle   text,
  recibido_at     timestamptz not null default now(),
  procesado_at    timestamptz
);
create index on channel_webhook_events (estado, recibido_at) where estado = 'pendiente';
```

Contexto `worker` exclusivamente (INSERT lo hace el handler HTTP del webhook, sin tenant conocido todavía — mismo patrón que ya se le pidió al contexto `worker` en otros lados del repo).

---

## 4. Backend — conexión de canales desde el panel (pieza A)

Nuevo submódulo `modules/integrations/channels/` (o archivos `channels.routes.ts` / `channels.service.ts` dentro de `integrations/`, a decidir en el PR — mantiene la regla 6 de routes→service→repo).

### 4.1 Cliente Zernio (`lib/zernio.ts` o `modules/integrations/zernioClient.ts`)

Wrapper fino sobre `fetch` a `https://zernio.com/api/v1`, header `Authorization: Bearer ${ZERNIO_API_KEY}` (una sola key para todo el team, ver `migracion-zernio.md` §1.2). Nunca loggear la key completa (regla 7).

### 4.2 Endpoints nuevos, sesión admin

| Método | Ruta | Qué hace |
|---|---|---|
| `GET` | `/v1/integrations/channels` | Lista `channel_accounts` del tenant (estado, canal, display_name/phone) — alimenta la pantalla de `/configuracion` |
| `GET` | `/v1/integrations/channels/:canal/connect-url` | Arma `GET /v1/connect/{platform}` contra Zernio con `profileId` del tenant (crear el profile en Zernio la primera vez, ver 4.3), `redirect_url` apuntando al panel, y — solo WhatsApp — `onboarding=api` (número nuevo, sin WABA previo). Devuelve `{ auth_url }` |
| `GET` | `/v1/integrations/channels/callback` | El panel llama a esto tras volver del redirect de Meta/Zernio, con los query params que trajo la URL. Resuelve la cuenta conectada (`GET /v1/accounts?profileId=...` contra Zernio) y crea/actualiza la fila en `channel_accounts` |
| `DELETE` | `/v1/integrations/channels/:id` | Desconecta: `DELETE` la cuenta en Zernio + marca `estado='desconectada'` local |
| `GET` | `/v1/integrations/channels/:id/health` | Proxea `GET /v1/accounts/{accountId}/health` (o `number-info` para WhatsApp) — para el botón "verificar conexión" del panel |

### 4.3 Profile de Zernio por tenant

Cada tenant necesita un `zernio_profile_id` antes de poder conectar nada. Se crea perezosamente (lazy) la primera vez que un admin intenta conectar un canal: `POST /v1/profiles { name: tenant.slug }` contra Zernio, y se guarda en una columna nueva `tenants.zernio_profile_id` (o en la primera fila de `channel_accounts` si se prefiere no tocar la tabla `tenants` — a decidir, la opción de columna en `tenants` es más simple porque el profile es 1:1 con el tenant, no con el canal).

### 4.4 Elección Standard vs. Headless mode (Zernio)

`migracion-zernio.md` no fuerza una decisión — hay que tomarla acá:

- **Standard** (recomendado para el primer corte): Zernio hostea la UI de selección de número/página. El panel solo redirige a `auth_url` y recibe de vuelta `redirect_url?connected=whatsapp&profileId=...&username=...` con el resultado ya resuelto. Menos trabajo de frontend, menos superficie para bugs de UX de Meta (que cambia seguido).
- **Headless** (mejora futura): control total de la UI dentro del panel (branding propio), pero hay que implementar nosotros la pantalla de selección de número cuando el WABA tiene ≥2 (`select-phone-number`) y parsear los query params crudos del callback (`tempToken`, `step`, `connect_token`).

Recomendación: **arrancar con Standard**. El ahorro de tiempo es grande y Meta ya tiene su propio flujo de Embedded Signup con el que los usuarios (parcialmente) ya están familiarizados; el costo de UX de "salir del panel un momento" es bajo comparado con reconstruir el picker de números a mano.

### 4.5 Caso especial: número sin conectar a Meta (el de Lamelas, hoy)

Con `onboarding=api`, el popup de Embedded Signup de Meta va a pedir **verificación de negocio** (Business Manager) si la cuenta de Meta del cliente no la tiene todavía — esto **no es instantáneo**, puede tardar de horas a días y depende de Meta, no de Zernio ni de nosotros. Implicancia para el plan de trabajo (ver §7): no bloquear el desarrollo del resto del sistema (conexión, webhook, worker) esperando a que ese trámite termine — usar el **número sandbox gratuito de Zernio** (`migracion-zernio.md` §2.3) para desarrollar y probar todo el pipeline de WhatsApp en paralelo, y conectar el número real de Lamelas cuando la verificación de Meta esté lista.

---

## 5. Backend — webhook entrante (pieza B, transporte)

### 5.1 Endpoint

`POST /webhooks/zernio` (fuera de `/v1`, sin sesión ni API key — ver §2). Necesita el **body crudo** para verificar la firma HMAC, lo cual choca con el `express.json()` global montado en `app.ts:41`. Hay que montar este router **antes** del `express.json()` global, con su propio `express.raw({ type: "application/json" })` (o un middleware `verify` que capture `req.rawBody` solo para esta ruta) — dato técnico concreto a resolver en el PR, no cosmético: si se monta después del `express.json()` global, `req.body` ya viene parseado y la firma no calza contra el string re-serializado.

### 5.2 Handler (según el patrón de referencia de la propia doc de Zernio, `migracion-zernio.md` §4.2)

```
1. Leer rawBody.
2. Verificar X-Zernio-Signature (HMAC-SHA256 hex del rawBody con ZERNIO_WEBHOOK_SECRET).
   Firma inválida o ausente → 400, no procesar.
3. Parsear JSON. INSERT en channel_webhook_events con zernio_event_id = payload.id
   (contexto worker; conflicto de unique = ya lo tenemos, responder 200 igual — dedupe).
4. Responder 200 inmediatamente (<5s exigidos por Zernio). NO procesar inline.
```

### 5.3 Worker (reutiliza el patrón de `modules/webhooks/worker.ts`)

`setInterval` corto (proponer 5s, más ajustado que los 15s del outbox saliente — acá la latencia importa para la experiencia del vendedor viendo llegar mensajes):

```
1. SELECT pendientes de channel_webhook_events (contexto worker).
2. Por cada evento:
   a. Resolver tenant: SELECT tenant_id FROM channel_accounts WHERE zernio_account_id = payload.account.id.
      Si no matchea ninguna cuenta activa → estado='error' (cuenta desconectada/huérfana, no reintentar en loop).
   b. Según evento:
      - message.received  → llama a la MISMA lógica que agent.abrirConversacion / agent.registrarMensajes
                             (el contrato de `contrato-agente-api.md` §3.2/§3.3 no cambia, solo cambia quién
                             lo invoca: antes n8n vía HTTP con API key, ahora este worker in-process)
      - conversation.started → idempotente, puede ser no-op si ya lo crea message.received
      - message.delivered/read/failed → update de conversation_messages.meta
      - account.disconnected → marca channel_accounts.estado='error', para alertar en el panel
   c. Marca el evento 'procesado' (o 'error' con error_detalle, sin loop infinito de reintento —
      a diferencia del outbox saliente, acá el reintento lo garantiza Zernio del lado de ELLOS
      durante 7 intentos/51h; nuestro worker no necesita reintentar, solo no perder el evento).
```

Nota de diseño: como `agent.abrirConversacion`/`agent.registrarMensajes` ya corren dentro de `runWithContext`, el worker llama a esas funciones de servicio directamente (mismo lenguaje, mismo proceso) en vez de hacer un HTTP loopback a `/v1/agent/conversations` — más simple y sin el rate-limit de `agentLimiter` de por medio.

---

## 6. Backend — responder desde el panel (pieza C — ⏸ DIFERIDA, no es parte de este ciclo)

> **Aclarado 2026-08-17: no se implementa ahora.** Esta sección queda como diseño de referencia para cuando se retome — el modelo de datos de §3 y el webhook de §5 se diseñaron a propósito para no tener que rehacerlos cuando llegue el momento (`conversation_messages` ya guarda `rol='vendedor'` desde el contrato v2.1, y `channel_accounts` ya tiene el `accountId` que va a necesitar el envío). Lo único que falta cuando se retome es lo que describe esta sección: el endpoint de envío, el manejo de `WINDOW_CLOSED`/plantillas, y el textbox en el panel.

### 6.1 Endpoint nuevo, sesión

`POST /v1/conversations/:id/messages` bajo `conversationRoutes` (mismo router que `take`/`release`, mismo middleware `requireAuth, requireRole("admin", "agente")`):

```jsonc
// request
{ "contenido": "Hola Marcela, sí, sigue disponible..." }

// 201
{ "mensaje": { "id": "...", "rol": "vendedor", "contenido": "...", "creado_at": "..." } }
```

Server-side (`agent.enviarMensajeDesdeVendedor` o similar, nuevo en `service.ts`):
1. Verificar que la conversación pertenece al tenant/vendedor (RLS ya lo filtra al leer, pero la escritura necesita el mismo check).
2. INSERT en `conversation_messages` (`rol='vendedor'`).
3. Llamar al cliente Zernio: `POST /v1/inbox/conversations/{conversationId}/messages` con el `accountId` de `channel_accounts` del tenant/canal correspondiente.
4. Si Zernio devuelve `TEMPLATE_REQUIRED` (ventana de 24h cerrada, WhatsApp) → **no** guardar como enviado, devolver `422` con un código propio (`WINDOW_CLOSED`) para que el panel ofrezca el flujo de plantilla en vez de fallar en silencio.

### 6.2 Plantillas (solo WhatsApp, ventana de 24h cerrada)

Fuera de ventana, no se puede mandar texto libre — ni el bot ni el vendedor. Se necesita:
- `GET /v1/integrations/channels/:id/templates` — proxea el listado de templates aprobados desde Zernio/Meta.
- El panel, cuando `enviarMensaje` devuelve `WINDOW_CLOSED`, muestra un selector de plantilla en vez del textbox libre.
- Esto es trabajo nuevo de UI que no tiene equivalente en el contrato v2.1 (ahí las plantillas solo se mencionaban para notificar al vendedor del handoff, `contrato-agente-api.md` §7.5).

### 6.3 Panel (`lamelas`)

- `lead-conversation.tsx`: agregar un textarea + botón "Enviar" al pie de la vista de chat, habilitado solo cuando `estado === 'humano'` y la conversación la tiene tomada el usuario actual (coherente con la regla de "el bot queda mudo cuando la toma un vendedor").
- Nueva server action `sendMensaje(conversacionId, contenido)` en `actions/conversations.ts`, mismo estilo que `takeConversacion`/`releaseConversacion` (try/catch, `ApiError`, `revalidatePath`).
- Manejo del caso `WINDOW_CLOSED`: mostrar selector de plantilla (componente nuevo, `template-picker.tsx`) en vez del error genérico.
- El polling que ya existe (`GET /v1/conversations/:id/messages?after=`, `contrato-agente-api.md` P4) sigue funcionando sin cambios — los mensajes que manda el vendedor entran a la misma tabla `conversation_messages` que ya se está leyendo.

---

## 7. Fases de trabajo — ESTADO AL 2026-08-23

> **F0, F1 y F4 HECHAS y verificadas end-to-end contra el sandbox de Zernio.**
> Un mensaje real de WhatsApp recorre Zernio → webhook (firma OK) → cola →
> worker → n8n → Sofi, y Sofi responde. Probado con un mensaje suelto y con
> dos seguidos (el buffer los junta en un solo turno).
>
> Lo que falta está listado abajo de la tabla.


**Alcance de este ciclo: solo WhatsApp, solo piezas A (conectar) y B (recibir → agente de IA).** Instagram y el envío desde el panel (pieza C, §6) quedan fuera — se retoman en un ciclo posterior, no bloquean ni se mezclan con este.

| Fase | Qué | Depende de | Se puede hacer sin el número real de Lamelas |
|---|---|---|---|
| **F0 ✅** | Migraciones (§3, sin `canal='instagram'` por ahora — alcanza con dejar el `check` de `ConversacionCanal` en `whatsapp \| web` hasta que se retome Instagram) + `ZERNIO_API_KEY`/`ZERNIO_WEBHOOK_SECRET` en config + `channels` en `integrations` (conexión, §4) para WhatsApp, probado contra el **sandbox** de Zernio | — | Sí |
| **F1 ✅** | Webhook entrante + worker (§5) — solo eventos de WhatsApp (`message.received`, `conversation.started`, `message.delivered/read/failed`, `account.disconnected`) | F0 | Sí, con sandbox |
| **F2 ⏳** | Iniciar business verification de Meta para el número real de Lamelas (trámite externo, arrancar en paralelo a F0/F1 — cuanto antes, porque es lo único que no controlamos) | — | N/A (es el propio trámite) |
| **F3 ⏸** | Conectar el número real de WhatsApp de Lamelas desde el panel (cuando F2 termine) | F0-F1, F2 completo | No, depende del trámite de Meta |
| **F4 ✅** | Suite de tests RLS de aislamiento multi-tenant sobre `channel_accounts`/`channel_webhook_events` (regla 1, obligatorio antes de mergear) | F0-F1 | Sí |

**Fuera de este ciclo (quedan documentadas para retomar más adelante, sin trabajo pendiente ahora):**
- Instagram (conexión + webhook) — mismo patrón que WhatsApp, se agrega cuando se priorice.
- Pieza C completa: envío desde el panel, plantillas, textbox en `lead-conversation.tsx` (§6).

### 7.1 Qué falta para dar el ciclo por cerrado (2026-08-23)

| # | Pendiente | Bloquea a | Notas |
|---|---|---|---|
| 1 | ~~F5 — UI de canales en el panel~~ **HECHO (23/8)** | — | Quedó en `/whatsapp/conectar`, no en `/configuracion`: el sidebar ahora tiene un grupo **WhatsApp** con *Probar agente* y *Conectar número*. `components/whatsapp/channel-manager.tsx` + `actions/channels.ts` + la pantalla de callback. El `redirect_url` del backend se ajustó a esa ruta |
| 2 | **Probar `completeConnection` con una conexión real** | F3 | Al escribir la UI apareció un **bug**: el código leía `{ data }` y la API devuelve `{ accounts }` — habría tirado un TypeError en la primera conexión. Corregido, junto con `_id` como clave (el mismo valor que llega en `account.accountId` de los webhooks). Queda por confirmar en vivo el caso de más de una cuenta activa en el mismo profile, que la doc no ordena |
| 3 | ~~Probar la rama de audio/imagen~~ **AUDIO OK (23/8)** | — | Sofi transcribió y respondió bien un audio del sandbox. Falta probar una foto (`analizar_imagen`) |
| 4 | **Deploy a producción** | F3 | `migrate deploy` en el Postgres del VPS, las 5 env vars en Dokploy, y un **segundo webhook en Zernio** apuntando a `api.inmobiliarialyc.com.ar/webhooks/zernio` (el de dev vive en el túnel de ngrok) |
| 5 | **F2 — business verification de Meta** | F3 | Trámite externo, días. Es lo único que no controlamos |
| 6 | **F3 — conectar el número real desde el panel** | Apagar Kapso | Al conectarlo, **borrar la fila manual de `channel_accounts`** que apunta al `accountId` del sandbox |
| 7 | ~~Apagar Kapso~~ **HECHO (23/8)** | — | Bot apagado. `lamelas-agente.json` se conserva como respaldo. Queda dar de baja la cuenta cuando el número real esté migrado |

**Verificar y Desconectar no se pueden probar contra el sandbox.** El número del sandbox es compartido y propiedad de Zernio: no figura en `GET /v1/accounts` del usuario, así que `GET /v1/accounts/{id}/health` responde 404. Recién funcionan con el número real.

**Ojo con el botón Desconectar sobre la fila del sandbox:** llama a `DELETE /v1/accounts/{id}` contra Zernio, y el `accountId` del sandbox es de una cuenta **compartida y propiedad de Zernio**, no de Lamelas. No apretarlo en esa fila. Para probar el botón, cablear una fila con un `zernio_account_id` inventado: la llamada a Zernio falla, se ignora (es best-effort) y la fila igual queda `desconectada`, que es el camino que interesa validar.

`message.sent` se procesa según `message.source`: `whatsapp_business_app`
registra la respuesta como vendedor y silencia el bot; `cloud_api` sólo se
audita para no confundir una salida de Sofi con una intervención humana.
`message.delivered`, `message.read` y `account.disconnected` todavía se
reconocen sin alterar conversaciones.

---

## 8. Tests obligatorios antes de mergear (regla 1 del CLAUDE.md)

- **Aislamiento multi-tenant de `channel_accounts`**: tenant A no puede ver/listar/desconectar cuentas de tenant B, ni vía API ni vía el join que hace el worker.
- **Resolución de tenant en el webhook**: evento con `accountId` que no matchea ninguna `channel_accounts` activa → no debe procesar nada ni filtrar error interno al caller (Zernio solo necesita el `200`).
- **Firma inválida**: request a `/webhooks/zernio` sin firma o con firma incorrecta → `400`, no debe llegar a tocar la base.
- **Idempotencia**: mismo `zernio_event_id` entregado dos veces (Zernio es at-least-once) → un solo mensaje en `conversation_messages`, no duplicado.
- **Anti-fuga (regla 9)**: si se agrega algún endpoint de listado de conversaciones que en algún momento se plantee exponer sin sesión (no debería pasar, pero queda dicho), correr el mismo checklist que `export`/`agent`.

(El test de `WINDOW_CLOSED` de §6 se agrega cuando se implemente la pieza C — no aplica a este ciclo, que no envía mensajes.)

---

## 9. Variables de entorno / secretos nuevos

| Variable | Uso | Dónde |
|---|---|---|
| `ZERNIO_API_KEY` | Bearer token para todas las llamadas salientes a Zernio | back-lamelas, nunca en el panel ni en el cliente |
| `ZERNIO_WEBHOOK_SECRET` | Verificar `X-Zernio-Signature` en `/webhooks/zernio` | back-lamelas |
| `ZERNIO_REDIRECT_BASE_URL` | Base para armar el `redirect_url` del connect flow (URL del panel en cada ambiente) | back-lamelas |
| `N8N_WHATSAPP_WEBHOOK_URL` | Production URL del workflow `lamelas-agente-zernio`; el worker le reenvía la ráfaga. Sin esto los eventos quedan encolados y nadie le contesta al lead | back-lamelas |
| `ZERNIO_BUFFER_MS` | Ventana de agrupado de ráfagas (default `8000`). Es latencia agregada antes de que Sofi arranque | back-lamelas |

**Ojo con el secret:** Zernio no lo entrega, lo elige uno y se lo manda en el campo `secret` del `POST /v1/webhooks/settings`. Y `config.ts` lee `process.env` una sola vez al importarse: cualquier cambio en `.env` exige reiniciar el backend.

Ninguna se loggea (regla 7). El panel nunca ve `ZERNIO_API_KEY` — solo recibe `auth_url` ya armada.

---

## 10. Docs a actualizar una vez implementado (alcance de este ciclo: solo WhatsApp, A+B)

| Doc | Cambio |
|---|---|
| `modelo-datos-agente.md` §1 | Documentar `channel_accounts` y `channel_webhook_events` (o moverlas a `diagrama-er.md` del backend, según convención del repo) |
| `arquitectura-agente.md` §3 | Fila "Canal WhatsApp" pasa a decir "Zernio → webhook `back-lamelas`" en vez de "Webhook Meta → Express" |
| `plataformas-whatsapp.md` | Registrar la decisión final una vez tomada (adopción de Zernio para WhatsApp) |
| `../backend/webhooks.md` | Actualizar la nota de línea 78 ("conectores entrantes fuera de alcance") para WhatsApp — Instagram sigue fuera de alcance hasta que se retome |

**Diferido junto con Instagram y la pieza C (no tocar en este ciclo):** `contrato-agente-api.md` (sección de envío desde panel + `canal` ampliado a `instagram`), `plan-mvp-backend.md` / CLAUDE.md regla 10 (sumar Instagram al pedido explícito).

---

## 11. Riesgos y puntos abiertos

1. **Timeline fuera de nuestro control**: business verification de Meta puede tardar días. Mitigado por F2 en paralelo (§7) — el resto del pipeline (F0, F1) se desarrolla y prueba contra el sandbox de Zernio mientras tanto.
2. **Contradicciones en la doc de Zernio** (`migracion-zernio.md` §4.5: límite de webhooks 10/team vs 50/user, auto-disable de webhooks sí/no) — confirmar con soporte de Zernio antes de F0. Con un solo canal (WhatsApp) en este ciclo no es urgente, pero conviene resolverlo antes de sumar Instagram, cuando si el límite real es 10/team el diseño de "un solo webhook con filtrado interno" (ya elegido en este plan) pasa a ser necesario, no solo prolijo.
3. **Standard vs. Headless (§4.4)**: decisión tomada acá (Standard primero) pero queda abierta como mejora de UX a futuro.
4. **Costo real de Zernio**: con 1 sola cuenta (WhatsApp) de un solo tenant, cubierto sobradamente por el crédito free de $12/mes según `migracion-zernio.md` §1.3.
5. **Instagram y pieza C quedan fuera de este ciclo** (aclarado 2026-08-17, ver §0.5) — este plan las deja documentadas como diseño de referencia, no como trabajo pendiente a corto plazo. Retomarlas no debería requerir rediseño: el modelo de datos de §3 y el patrón de webhook de §5 ya están pensados para soportarlas sin cambios estructurales.
