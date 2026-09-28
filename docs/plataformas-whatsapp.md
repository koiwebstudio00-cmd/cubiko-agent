# Plataformas de conexión a WhatsApp

**Docs relacionados:** `arquitectura-agente.md`, `plan-agente-ia.md`
**Última revisión:** 2026-09-13

> **Decisión vigente:** WhatsApp está implementado mediante **Zernio**. Las
> comparaciones de Meta directa, Kapso y Evolution (§§2–6) se conservan como
> registro histórico y alternativas, no como descripción del flujo activo.

## 1. Criterios de elección

Costo por mensaje y fee de plataforma · riesgo de ban · esfuerzo de setup · integración con n8n (E1) y con `back-lamelas` (E2) · camino multi-tenant (varias inmobiliarias con su propio número) · dependencia del proveedor.

## 2. Comparativa histórica previa a Zernio

| | Meta Cloud API (oficial directa) | Kapso | Evolution API (open source) |
|---|---|---|---|
| Qué es | API oficial de Meta, sin intermediarios | Plataforma dev sobre la API oficial (sandbox, webhooks confiables, SDKs, MCP) | Servidor open source self-hosted; **dos drivers**: Baileys (no oficial) o Cloud API oficial |
| Costo | Solo tarifas Meta (servicio iniciado por el cliente: gratis en ventana 24 hs; plantillas se pagan) | Plan de plataforma (Free 2.000 msgs/mes, 1 número → Pro 100k msgs, 3 números) + tarifas Meta aparte, sin markup | Gratis (infra propia: VPS con Docker) + tarifas Meta solo si usa driver oficial |
| Riesgo | Bajo | Bajo (oficial por debajo) + dependencia del proveedor | **Baileys: ban permanente posible** · driver Cloud API: bajo |
| Setup | Burocrático (app Meta, verificación de negocio) — ya recorrido en giacosa | Fácil: sandbox inmediato, número vía Embedded Signup | Docker Compose en VPS; QR (Baileys) o credenciales Meta (oficial) |
| n8n | Nodo nativo WhatsApp Trigger/Send (el que usa giacosa) | HTTP Request + webhooks | Integración nativa con n8n (webhooks + endpoints REST) |
| back-lamelas | Webhook directo al Express + `fetch` a Graph API | SDK/API REST | API REST unificada independiente del driver |
| Multi-tenant futuro | Ser Tech Provider de Meta (Embedded Signup propio) — más trabajo, cero dependencia | Tier Platform (50 números, gestión de números de clientes) — resuelto de fábrica | Multi-instancia nativo (N números por servidor) |

**Descartadas en esa evaluación inicial:** Twilio (markup por mensaje) · 360dialog/WATI (fee mensual orientado a marketing) · Baileys/WAHA sin Cloud API en producción (riesgo de ban). Zernio fue descartado inicialmente, pero la decisión se reabrió y cambió el 2026-08-23; ver §7.

## 3. Opción A — Meta Cloud API oficial directa (alternativa histórica)

**Cuándo usarla:** producción de Lamelas, desde E1. Es la que ya usa el workflow giacosa vía nodo nativo de n8n, y la única sin costo de plataforma ni intermediario.

**Costos:** API gratis. Conversaciones iniciadas por el cliente (nuestro caso típico: el lead escribe primero) sin cargo dentro de la ventana de 24 hs. Plantillas salientes (utility/marketing) se pagan por mensaje según categoría y país. Números nuevos: límite inicial ~250 conversaciones iniciadas por la empresa/día, escala con uso y calidad.

**Setup:**
1. Business Manager verificado (business.facebook.com) con la razón social de Lamelas.
2. App en developers.facebook.com → agregar producto **WhatsApp**. Número dedicado (no puede estar registrado en la app común de WhatsApp).
3. Token permanente: crear **system user** en Business Manager, asignarle la app y el WABA, generar token con scopes `whatsapp_business_messaging` + `whatsapp_business_management`.
4. Webhook: URL pública (n8n en E1; `back-lamelas` en E2) + verify token; suscribir el campo `messages`.
5. Plantillas: crear y someter a aprobación las de notificación a vendedores y reapertura de conversación (fuera de ventana de 24 hs).
6. Warm-up: escalar volumen gradualmente los primeros días.

**Integración:** E1 = nodos nativos de n8n (Trigger + Send message, credencial Cloud API). E2 = `POST /webhooks/whatsapp` en Express (verificar `X-Hub-Signature-256`) + `fetch` a `graph.facebook.com/v<versión>/<phone_id>/messages`.

## 4. Opción B — Kapso (gestionada)

**Cuándo usarla:** (a) desarrollo/pruebas sin tocar Business Manager (sandbox + tier Free de 2.000 msgs/mes alcanza para todo el piloto); (b) futuro SaaS multi-tenant de `back-lamelas` — el tier Platform gestiona números de WhatsApp de clientes vía Embedded Signup, que es exactamente el onboarding que necesitaría cada inmobiliaria cliente.

**Costos:** plan de plataforma (Free → Pro → Platform) + tarifas de Meta facturadas aparte directo al WABA, **sin markup**. Cuenta mensajes entrantes y salientes contra el límite del plan.

**Setup:**
1. Cuenta en kapso.com → sandbox inmediato (probar sin WABA).
2. Producción: conectar número propio vía Meta Embedded Signup desde el dashboard (evita la burocracia manual de la Opción A).
3. Configurar webhook de entrada hacia n8n o backend; enviar por su API REST/SDK.
4. Extra: expone MCP — utilizable directamente desde agentes/Claude para operar la cuenta.

**Riesgo a vigilar:** dependencia del proveedor (empresa joven). El WABA es propio: si Kapso desaparece, se migra la integración a la Opción A sin perder el número.

## 5. Opción C — Evolution API (mejor variante open source)

**Elegida como mejor open source** por: comunidad más grande del ecosistema (LatAm/n8n), self-hosted con Docker, multi-instancia, integraciones nativas (n8n, Chatwoot, Typebot, OpenAI) y — decisivo — **soporta dos drivers**: Baileys (protocolo WhatsApp Web, no oficial) **y la Cloud API oficial de Meta** (v2, integración `cloudapi`). Alternativa evaluada: WAHA (solo protocolo web, menor ecosistema).

**Cuándo usarla:** (a) desarrollo y pruebas con un chip descartable vía Baileys (gratis, QR, sin WABA); (b) como **capa REST unificada self-hosted** delante de la API oficial (driver cloudapi) si se quiere abstraer Meta sin pagar una plataforma; (c) multi-instancia para escenarios multi-número sin costo por número.

**Regla innegociable:** en producción, con el número real de Lamelas, **solo driver Cloud API oficial**. Baileys con el número del negocio = riesgo de ban permanente sin apelación.

**Setup (VPS propio, p. ej. junto al stack de back-lamelas):**
1. Docker Compose: contenedor `evolution-api` + Postgres + Redis (requisitos v2). VPS chico alcanza (1–2 GB RAM).
2. Definir `AUTHENTICATION_API_KEY`; crear una *instance* por número.
3. Driver: **cloudapi** con las credenciales de la Opción A (token, phone ID) para producción; Baileys + QR solo para instancias de desarrollo.
4. Webhook de la instance → n8n o backend; enviar por sus endpoints REST.

**Riesgo a vigilar:** proyecto comunitario (mantenimiento no garantizado); con driver Baileys, cualquier cambio de protocolo de Meta rompe el servicio silenciosamente.

## 6. Recomendación operativa original (superada por §7)

| Etapa | Plataforma |
|---|---|
| Desarrollo del flujo / pruebas de prompt | Kapso sandbox **o** Evolution API + Baileys con chip descartable |
| Piloto y producción Lamelas (E1 y E2) | **Meta Cloud API oficial directa** |
| Contingencia si la app Meta propia tiene problemas | Kapso (mismo WABA, integración en horas) |
| SaaS multi-tenant (post-MVP) | Decidir entre Tech Provider propio (Embedded Signup) vs Kapso Platform vs Evolution multi-instancia |

El diseño del agente no depende de la plataforma: el contrato interno es "mensaje entrante normalizado → agente → mensajes salientes", y las tres opciones se adaptan a ese contrato con un nodo/módulo de entrada distinto.

---

## 7. Decisión tomada (2026-08-23) — Zernio

La comparativa de arriba queda como registro del análisis; **la plataforma adoptada es Zernio**, que no estaba en ella. Motivo: da el Embedded Signup de Meta llave en mano (sin app propia ni Tech Provider), un solo webhook para todos los canales y una API key única, con sandbox gratuito para desarrollar mientras Meta verifica el número real.

Frente a las tres opciones evaluadas:

- **vs. Cloud API directa (§3):** se conserva el mismo driver oficial por debajo — Zernio es la capa de gestión, no un driver alternativo. No se pierde la "regla innegociable".
- **vs. Kapso (§4):** equivalente en rol, pero Zernio ya cubría el resto de los canales y el connect flow desde el panel. Kapso queda como contingencia hasta que el número real migre.
- **vs. Evolution API (§5):** descartada, no se quiere sostener infraestructura propia de mensajería.

Diferencia operativa importante que trajo el cambio: **Kapso bufferaba las ráfagas del lado de ellos; Zernio manda un webhook por mensaje.** El agrupado pasó a vivir en el worker de `back-lamelas` (`ZERNIO_BUFFER_MS`, 8 s). Ver `plan-implementacion-zernio.md` §5.3.

El párrafo de cierre de §6 sigue valiendo: el contrato interno del agente ("mensaje entrante normalizado → agente → mensajes salientes") no cambió, solo el nodo de entrada.
