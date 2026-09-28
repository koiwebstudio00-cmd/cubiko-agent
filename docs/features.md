# Features por implementar — lamelas-agent (Sofía y workflows de n8n)

**Última revisión:** 2026-09-27

Backlog exclusivo de **este repo**: el contrato de Sofía (`agent-contract/`) y los
workflows de n8n (`n8n/`).

> **Cambio de alcance (2026-09-27).** Hasta esta fecha este archivo era el backlog
> de los cuatro repos. Ahora cada repo tiene el suyo y registra solo lo propio:
> `back-lamelas/docs/features.md` (API, datos, procesos — se mudaron allá
> EVENT-CATALOG-01, HANDOFF-EXHAUST-01, HANDOFF-IDEMP-01, WEBHOOK-HYGIENE-01,
> HANDOFF-RACE-01, QUEUE-CLAIM-01, la decisión de asignación por propiedad y las
> partes de API de F1/F4/F5/F7/F8), `lamelas/docs/features.md` (panel) y
> `lamelas-web/docs/features.md` (sitio público).

Formato de cada item: **qué es**, **ventaja** de hacerlo, **viabilidad**
(esfuerzo S/M/L y qué se toca) y **estado**.

## Índice

| ID | Item | Esfuerzo | Estado |
|---|---|:---:|---|
| WF-PARITY-01 | Paridad del workflow web con el de Zernio | M | parcial |
| NOTIF-REASIGNACION-01 | Avisar la reasignación por algo más que el mail | S/M | pendiente |
| PROMPT-PROPIETARIO-01 | Que Sofía informe explícitamente la intención de captación | S | pendiente |
| F2 | Suite de evaluación de Sofía | M | pendiente |
| F3-N8N | Error Trigger de n8n hacia el backend | S/M | pendiente |
| F4-AGENT | Parámetros de Sofía servidos por tenant | M | pendiente |
| F5-N8N | Workflow de mensajería saliente y plantillas | L | pendiente |
| F8-AGENT | Sofía con varios números por tenant | XL | diferido |
| F9 | Canal Instagram mediante Zernio | XL | diferido |

---

## WF-PARITY-01 — el workflow web no replica al de Zernio

**Qué es.** El probador web del panel (`n8n/lamelas-agente-web.json`) y el
productivo de WhatsApp (`n8n/lamelas-agente-zernio.json`) no hacen lo mismo, así
que probar en el panel no garantiza el comportamiento real.

**Estado verificado el 2026-09-27** (comparación de nodos de los dos JSON):
- ✅ Las **cuatro tools** ya están en el JSON web (`buscar_propiedades`,
  `ver_propiedad`, `derivar_a_vendedor`, `identificar_propiedad`). Esta parte del
  item, que decía "conserva tres", quedó vieja.
- ❌ Falta la **guarda de estado posterior a la generación**: Zernio tiene
  `bot_sigue_activo?`, `estado_antes_de_enviar`, `fin_bot_mudo` y
  `fin_intervencion_humana`; el web solo tiene `bot_activo?` antes de generar. Si
  un humano interviene mientras Sofía está pensando, el web igual responde.
- ❌ Falta el **resumen periódico**: `toca_resumen?`, `Resumen`,
  `OpenAI Chat Model Resumen`, `guardar_resumen`.
- ❌ Falta el manejo de **media** (`es_audio?`, `es_imagen?`, `transcribir`,
  `analizar_imagen`, `descargar_media`), que en el probador web puede quedar fuera
  de alcance a propósito — hay que decidirlo explícitamente.

**Ventaja.** El probador es la única forma de validar un cambio de prompt sin
mandarlo a clientes reales. Si no replica las guardas, valida de menos y da falsa
confianza.

**Viabilidad.** M. `workflowWeb()` en `agent-contract/build-n8n.mjs` ya genera las
cuatro tools; hay que llevar las guardas y el resumen al generador, regenerar y
verificar el recorrido completo antes de importar. Regla vigente: no importar un
JSON solo porque se regeneró.

**Estado.** Parcial. Decidir primero si el probador debe cubrir media o no.

## NOTIF-REASIGNACION-01 — la reasignación solo avisa por mail

**Qué es.** En `n8n/lamelas-agente-vencidos.json`, el nodo `notificar_vendedor`
es un `noOp`. El único aviso de que una consulta se reasignó es el mail que manda
el backend al crear la nueva asignación. No hay aviso por WhatsApp ni
escalamiento a un supervisor.

**Ventaja.** Una reasignación es, por definición, el caso en que alguien ya no
respondió a tiempo: apoyarse en el mismo canal que ya ignoró (el mail) es
optimista. Con aviso por WhatsApp, el segundo vendedor se entera en minutos.

**Viabilidad.** S/M en el workflow, pero conviene apoyarlo en
`back-lamelas/docs/features.md` → `EVENT-CATALOG-01`, para reaccionar al evento
`lead.assigned` en vez de a la respuesta del cron. Ojo con no duplicar avisos si
el cron procesa el mismo handoff dos veces
(`back-lamelas/docs/features.md` → `HANDOFF-RACE-01`).

**Estado.** Pendiente. Ganó prioridad el 2026-09-27, cuando la reasignación
empezó a ocurrir de verdad en producción.

## PROMPT-PROPIETARIO-01 — intención de captación explícita en el resumen

**Qué es.** Sofía ya detecta al propietario: el prompt le indica derivar con
`motivo: "tasacion"` en cuanto alguien dice que quiere vender o tasar, sin seguir
calificando (`agent-contract/system-prompt.md`, reglas de derivación). Lo que no
hace es dejar ese dato en el **resumen** como intención, que es donde lo leerían
las métricas.

**Ventaja.** Permite medir cuánta captación entra por WhatsApp, que hoy solo se
puede reconstruir mirando `derivaciones.motivo` de a un lead. Además cubre el caso
mixto —"quiero comprar pero antes tengo que vender la mía"—, donde el motivo de
derivación cuenta una sola de las dos cosas.

**Viabilidad.** S: un campo en `resumen.schema.json` + una línea en
`prompt-resumen.md`, más el lado del backend
(`back-lamelas/docs/features.md` → `CLASIF-PROPIETARIO-01`). Requiere pasar los
tests del contrato y, idealmente, F2.

**Estado.** Pendiente.

## F2 — suite de evaluación de Sofía

**Qué es.** Un proceso repetible para comparar cambios de prompt antes de
producción: `agent-contract/evals.jsonl` con conversaciones representativas
(búsqueda, alquiler, venta, tasación, enojo, pedido de humano, audio, imágenes,
propiedades inexistentes, preguntas fuera de alcance), midiendo uso correcto de
tools, contradicciones, alucinaciones, tono y criterio de derivación, con una
línea base por versión de prompt/modelo.

**Ventaja.** Hoy Sofía atiende clientes reales y cada cambio de prompt se valida a
ojo. Es lo que separa "toquetear el prompt" de "poder cambiarlo con confianza", y
es el prerrequisito honesto de casi todo lo demás de este backlog.

**Viabilidad.** M. No incluye editar el prompt desde el panel: el prompt sigue
versionado como código.

**Estado.** Pendiente. Junto con F1 es lo primero de la lista.

## F3-N8N — Error Trigger de n8n hacia el backend

**Qué es.** Un Error Trigger que envíe los errores de ejecución normalizados al
backend, para que el panel pueda mostrarlos (`lamelas/docs/features.md` →
`F3-PANEL`).

**Ventaja.** Es la mitad barata de la observabilidad: sin esto, una falla del
circuito de WhatsApp solo se ve entrando a n8n. El caso del cron de vencidos sin
publicar (ver `docs/bugfix/`) es exactamente el tipo de cosa que esto detecta.

**Viabilidad.** S/M del lado de n8n; necesita el endpoint del backend.

**Estado.** Pendiente.

## F4-AGENT — parámetros de Sofía por tenant

**Qué es.** Que el workflow y el prompt tomen del backend los parámetros
operativos (bot activo, horario, mensaje fuera de horario, criterios comerciales,
URL del sitio) en vez de tenerlos fijos.

**Ventaja.** Es lo que permite que el mismo workflow sirva a más de una
inmobiliaria sin duplicarlo.

**Viabilidad.** M acá, detrás de `back-lamelas/docs/features.md` → `F4-API`.
Prompt, tools y modelo siguen siendo artefactos versionados.

**Estado.** Pendiente.

## F5-N8N — workflow de mensajería saliente y plantillas

**Qué es.** El lado de n8n/Zernio del envío de plantillas de Meta: envío,
variables, control de la ventana de 24 horas y reporte de estado de entrega.

**Ventaja.** Habilita que la inmobiliaria inicie la conversación (recordatorio de
visita, aviso de baja de precio) sin violar las reglas de WhatsApp.

**Viabilidad.** L y dependiente de terceros (aprobación de plantillas por Meta,
estados que informe Zernio). Sin campañas masivas en la primera versión.

**Estado.** Pendiente.

## F8-AGENT — Sofía con varios números por tenant

**Qué es.** Routing y configuración de Sofía por número cuando un tenant tenga más
de una cuenta de WhatsApp.

**Ventaja.** Requisito para una inmobiliaria con sucursales o con números
separados por operación.

**Viabilidad.** XL, detrás de `back-lamelas/docs/features.md` → `F8-API`. No
empezar antes de que Coexistence del número actual esté estable y haya métricas.

**Estado.** Diferido.

## F9 — canal Instagram mediante Zernio

**Qué es.** Extender el patrón actual de Zernio a Instagram sin mezclar
identidades con WhatsApp: mapeo de la cuenta al tenant, normalización de eventos y
media, identidad de conversación por cuenta y proveedor, adaptación del workflow y
del prompt, reglas de handoff equivalentes, pruebas de RLS y deduplicación, e
indicadores por canal.

**Ventaja.** Instagram es donde mira el público que no usa portales; el costo
marginal es bajo **si** el patrón de canales ya está probado.

**Viabilidad.** XL. Diferido hasta estabilizar WhatsApp, observabilidad y
analíticas.

**Estado.** Diferido.

## Orden recomendado

1. F2 (evals) — habilita tocar el prompt con red.
2. WF-PARITY-01 — para que el probador valide lo que pasa en producción.
3. NOTIF-REASIGNACION-01 y F3-N8N — hacer visible lo que ya ocurre.
4. PROMPT-PROPIETARIO-01 — junto con su parte de backend y panel.
5. F4-AGENT → F5-N8N → F8-AGENT → F9.

Las analíticas (F1) son de backend y panel; el diseño sigue viviendo acá en
[`analytics-module.md`](./analytics-module.md).
