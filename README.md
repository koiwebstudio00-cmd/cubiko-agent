# Cubiko AI · agent-ia

Martina procesa los turnos de cada inmobiliaria con su propio contexto, sus herramientas y sus límites de consumo. Los flujos importados de n8n quedan como referencia histórica.

## Evidencia de la ficha comercial

En un turno activo con ficha, `registrar_ficha` valida los cambios y las reacciones antes de enviarlos al backend. Si el contexto incluye búsquedas, `registrar_otra_busqueda` aplica el mismo control. Cada dato debe incluir un `mensaje_proveedor_id` que identifique un único mensaje del turno y una `cita` literal con contenido. Se rechazan las repeticiones de un mismo campo o reacción para la misma fuente y referencia dentro de la llamada.

La ficha confirmada prevalece sobre las inferencias del resumen. Martina registra novedades explícitas y evita volver a preguntar criterios ya confirmados o retirados. La API vuelve a comprobar turno, conversación, remitente y permisos antes de guardar. La elección de etapas y el cálculo de plazos corresponden al backend.

Ejecutar `npm test` para validar el motor con respuestas simuladas. Las pruebas de evidencia están en [ficha-tool.test.mjs](src/ficha-tool.test.mjs). El recorrido conjunto se ejecuta desde el backend con `npm run test:bandeja:e2e` en una base local de prueba.

## Motor en código: primer tramo

`src/turn.mjs` valida y normaliza una ráfaga de Zernio, abre la conversación con la API del tenant, registra cada mensaje con su ID de proveedor, obtiene el contexto y prepara la respuesta. `runTurn` usa `live: false` por defecto: devuelve una vista previa sin enviar mensajes. La vista previa **sí escribe** los mensajes entrantes si se conecta a un backend real. Para una simulación sin escrituras, pasar un backend falso como en las pruebas.

`src/generator.mjs` usa AI SDK y el proveedor directo `@ai-sdk/openai` con la API Responses de OpenAI. El modelo y las instrucciones se obtienen de `GET /v1/agent/config` usando la API key de la inmobiliaria. El identificador de modelo se guarda sin prefijo, por ejemplo `gpt-5-mini`. Se puede inyectar un generador falso para las pruebas. El agente tiene tres herramientas de lectura en `src/property-tools.mjs`: buscar propiedades, identificar una referencia y consultar el detalle actualizado. Las consultas pasan por el backend del tenant. La derivación a una persona está disponible sólo con `live: true`; usa `handoff:<turn_id>` y confirma el resultado antes de enviar un aviso canónico. El modelo y las instrucciones no se leen de los archivos históricos de n8n.

Las llamadas a OpenAI se envían con `store: false`; el historial persistente sigue en el backend de Lokation.

Un administrador puede guardar esos valores en **WhatsApp → Ajustes del agente → Comportamiento** del dashboard. La API valida ambos campos y los conserva en `tenants.agent_config`; la lectura con `agent:read` queda acotada al tenant de la clave. La clave de OpenAI se configura como `OPENAI_API_KEY` en el entorno del proceso del agente, según `.env.example`, y nunca se guarda en el dashboard ni en el repositorio. El módulo actual no carga archivos `.env` automáticamente.

`live: true` llama al despacho durable del backend por fragmento y se detiene ante una toma humana o un resultado incierto. El modo de vista previa no expone la herramienta de derivación. El servicio HTTP se inicia con `npm start` (`src/server.mjs`). La conexión del backend usa `AGENT_SERVICE_URL` y un `AGENT_SERVICE_SECRET` coincidente; la activación real del canal debe seguir el procedimiento del piloto. WhatsApp e Instagram usan la identidad de cuenta e hilo de Zernio. Web usa la sesión del visitante de Cubiko. El motor atiende texto y el backend deriva los adjuntos al equipo. Los chats nuevos conservan la versión de configuración con la que abrieron, y los turnos de texto persisten sus respuestas antes de despacharlas. El endpoint interno `/simular` usa solo las herramientas de lectura del catálogo y un historial separado del CRM.

Si se confirmó una derivación pero el proceso falló antes de avisar al lead, un reintento consulta `GET /v1/agent/conversations/:id/handoff?operation_key=handoff:<turn_id>` y reenvía sólo el aviso canónico con la misma clave durable. No vuelve a elegir vendedor ni ejecuta otra llamada al modelo.

Ejecutar `npm install` y `npm test` para validar el módulo nuevo y el contrato histórico. Las llamadas reales requieren una clave válida de OpenAI; las pruebas simulan la respuesta y no consumen API.

Para comprobar la conexión real sin WhatsApp ni datos de tenants, copiar `.env.example` a `.env`, completar `OPENAI_API_KEY` y ejecutar `npm run smoke:openai`. Se hace una sola consulta breve y paga al modelo indicado en `OPENAI_MODEL`; no se envía ningún mensaje a Zernio ni se escribe en la base de Lokation. Ejecutar esta prueba sólo con una clave destinada a pruebas.

## Estado operativo · 2026-10-01

El motor es OpenAI y la configuración del comportamiento se administra por inmobiliaria. La conexión de un número real de WhatsApp y el ensayo de Zernio se dejaron para el final por decisión del usuario; no se consideran verificados por las pruebas del dashboard.

El dashboard incorpora métricas del agente y derivaciones pendientes usando los registros del backend. Las mejoras visuales no cambian el contrato de ejecución ni habilitan envíos reales por sí solas.
