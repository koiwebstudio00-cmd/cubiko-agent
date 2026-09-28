# Plan — Agente de IA de Calificación de Leads

> **Documento histórico (2026-07-28).** Conserva el plan inicial con Kapso,
> Redis, widget público, 30 vendedores y aviso a supervisor. Esos puntos no
> describen necesariamente el código actual. Para el estado vigente usar
> `como-funciona-el-agente.md`, `arquitectura-agente.md` y
> `contrato-agente-api.md` v3.0.

**Objetivo:** agente conversacional (web + WhatsApp) que atiende y califica leads 24 hs con tono argentino natural y deriva por round-robin a los 30 vendedores con resumen estructurado. Estrategia: **arrancar 100% en n8n (patrón giacosa) → migrar la lógica a `back-lamelas` (híbrido) → mantener el flujo n8n completo como respaldo conmutable.**
**Referencia:** `contrato-agente-api.md` (contrato HTTP, manda sobre el resto), `arquitectura-agente.md`, `plataformas-whatsapp.md`, `prompt-y-calificacion.md`, `modelo-datos-agente.md`
**IA:** API de OpenAI (créditos disponibles), modelo económico por defecto. **Modo de trabajo:** igual que el backend — checkpoints verificables por fase; no avanzar con el checkpoint roto.

## Fase A0 — Contrato y preparación (0.5 sem)

- Repo (o carpeta en `back-lamelas`) `agent-contract/`: system prompt v1 (estilo + calificación + criterios de handoff), `tools.json`, `resumen.schema.json` — versionados fuera de n8n.
- WhatsApp: decidir vía de desarrollo (Kapso sandbox o Evolution+Baileys con chip descartable) y iniciar en paralelo el alta oficial del número de Lamelas (`plataformas-whatsapp.md` §3) — la verificación de Meta demora días.
- **Deploy de `back-lamelas` al VPS** (Fase 3.5 del backend: Dockerfile + Dokploy + backups). Bloquea todo lo demás: sin URL pública, n8n no tiene contra qué hablar. Alternativa provisoria solo para desarrollo: túnel a la Mac.
- Módulo `integrations` (API keys con scopes) + módulo `agent` + tablas de `modelo-datos-agente.md` §1 **en `back-lamelas`** (ya no en Supabase — ver `contrato-agente-api.md` v2). Carga de los 30 vendedores en `vendedores_agente`.
- Probar prompt v1 a mano en el playground de OpenAI contra 5 conversaciones simuladas.

**Checkpoint:** contrato v1 commiteado; entorno WhatsApp de dev respondiendo un "hola" manual; tablas creadas.

## Fase A1 — MVP del agente en n8n (1.5 sem)

- Duplicar `giacosa` → workflow `lamelas-agente`. Reusar tal cual: WhatsApp Trigger, transcripción de audio, buffer Redis, registro de contacto/conversación/mensajes, check `bot_activo`.
- Reemplazar: prompt (contrato A0) · tool `buscar_productos` → `buscar_propiedades` contra la BD de propiedades (con slug → link público del sitio) · partición de respuesta en 1–3 mensajes con delays.
- Memoria: resumen comprimido + últimos K mensajes (no historial completo).

**Checkpoint:** conversación real de punta a punta por WhatsApp de dev: consulta → búsqueda con resultados reales y links → estilo correcto (voseo, mensajes cortos, sin listas) → todo registrado en BD.

## Fase A2 — Handoff round-robin + resúmenes (1 sem)

- Tool `derivar_a_vendedor` → sub-workflow: round-robin (`modelo-datos-agente.md` §3), `estado='esperando_humano'`, mensaje de transición al lead.
- Resumidor estructurado (structured outputs) al derivar + cada 10 mensajes; notificación al vendedor (plantilla WhatsApp + email) con resumen renderizado y link al historial.
- Cron de timeout de toma (§4): reasignación + aviso a supervisor. Alta del lead en CRM (`canal='whatsapp'`) si no existía.

**Checkpoint:** lead simulado pide visita → vendedor de prueba recibe notificación con resumen correcto (incluye `detalles_importantes`) → no toma en X min → reasigna al siguiente y avisa; bot mudo en la conversación derivada.

## Fase A3 — Evaluación y piloto (1 sem)

- Suite de evaluación (nodos Evaluation, patrón giacosa): dataset de `prompt-y-calificacion.md` §7; criterios: uso de tools, estilo, alucinaciones, corrección del criterio de derivación.
- Conmutar el webhook al número oficial de Lamelas (ya aprobado desde A0). Warm-up gradual.
- Piloto con 5 vendedores reales y revisión humana de las primeras ~50 conversaciones; iterar prompt (cada cambio = commit + re-evaluación).

**Checkpoint:** suite en verde; 50 conversaciones reales revisadas sin barbaridades; los 5 vendedores del piloto validan la utilidad del resumen.

## Fase A4 — Producción + canal web (1 sem)

- Round-robin abierto a los 30 vendedores; carga de disponibilidad (activo/inactivo).
- Widget de chat en `lamelas-web` → webhook n8n (mismo agente, `canal='web'`); reemplaza el formulario que hoy no envía a ningún lado.
- Dashboard mínimo de métricas (`modelo-datos-agente.md` §5) + presupuesto y alertas de gasto en OpenAI.

**Checkpoint:** ambos canales en producción; distribución de asignaciones razonablemente pareja tras 2 semanas; costo por conversación medido.

## Fase B — Migración a back-lamelas (híbrido) (2–3 sem, post-Fase 3.5 del backend)

- Módulo `agent` en `back-lamelas` (convención routes/service/repo): `POST /v1/agent/message` (contrato normalizado: canal, ref, texto/transcripción), servicios agente/handoff/resumidor consumiendo `agent-contract/`, tablas migradas con `tenant_id` + RLS.
- n8n queda solo como capa I/O de WhatsApp llamando a ese endpoint (buffer y transcripción pueden quedar en n8n o migrarse después).
- La suite de evaluación corre contra el endpoint — misma vara que en n8n.

**Checkpoint:** mismas evaluaciones en verde contra el backend; una semana en producción híbrida sin regresiones.

## Fase B2 — Respaldo n8n permanente

- El workflow completo de A4 se conserva **actualizado**: ante cada cambio del contrato (prompt/tools/schemas), se actualizan ambos stacks en el mismo ciclo; la suite corre contra los dos.
- Simulacro de conmutación 1 vez por trimestre (ver §7).

## Resumen

| Fase | Contenido | Duración |
|---|---|---|
| A0 | Contrato + WhatsApp dev + tablas | 0.5 sem |
| A1 | MVP agente en n8n (base giacosa) | 1.5 sem |
| A2 | Handoff round-robin + resúmenes | 1 sem |
| A3 | Evaluación + piloto número oficial | 1 sem |
| A4 | Producción 30 vendedores + widget web | 1 sem |
| **Subtotal E1 (n8n)** | | **~5 sem** |
| B | Migración lógica a back-lamelas | 2–3 sem |
| B2 | Mantenimiento de respaldo n8n | continuo |

## 7. Runbook de conmutación (respaldo)

1. **Backend caído / con bugs → n8n:** en la app de Meta (o proxy), apuntar el webhook de WhatsApp a la URL del workflow n8n; el widget web tiene la URL de fallback configurable por env. n8n opera contra las mismas tablas → sin pérdida de estado.
2. **n8n → backend:** operación inversa. Verificar con conversación de prueba antes de anunciar recuperación.
3. Ambos stacks loguean en `conversation_messages` → el historial queda íntegro se conmute cuando se conmute.
4. Condición para que esto funcione: contrato versionado único (A0) y simulacro trimestral (B2).

## Riesgos

| Riesgo | Mitigación |
|---|---|
| Verificación de Meta demora el número oficial | Iniciarla en A0; dev con sandbox/chip descartable mientras tanto |
| Prompt "se rompe" al iterarlo | Contrato versionado + suite de evaluación obligatoria por cambio |
| Doble stack diverge (n8n vs backend) | Un solo contrato consumido por ambos; evaluaciones contra los dos; simulacros |
| Vendedores ignoran las derivaciones | Timeout + reasignación + supervisor; métricas de toma por vendedor visibles |
| Estilo humano genera reclamo ("me mintieron") | Regla de honestidad ante pregunta directa; disclosure decidido con el cliente |
| Scope creep (seguimiento post-venta, marketing masivo) | Fuera de alcance: el agente califica y deriva; campañas salientes son otro proyecto |
