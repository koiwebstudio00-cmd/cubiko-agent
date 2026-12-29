# Cubiko AI · agent-ia

Martina procesa los turnos de cada inmobiliaria con su propio contexto, sus herramientas y sus límites de consumo. Los flujos importados de n8n quedan como referencia histórica.

## Cómo está armada

| Parte | Archivo | Qué resuelve |
|---|---|---|
| Guía común | [guia.mjs](src/guia.mjs) | Cómo conversa, qué pregunta, cuándo pasa a una persona y qué nunca afirma. Igual para todas las inmobiliarias |
| Datos propios | `agent_config` | Nombre, presentación, quién sigue la charla, localidad, tono, preguntas frecuentes e indicaciones. Se cargan en **WhatsApp → Ajustes del agente** y son opcionales |
| Lectura del chat | [conversacion.mjs](src/conversacion.mjs) | Antes del modelo: tope, zona, importes a medias, preguntas hechas, enlaces enviados, aviso de origen y mensaje citado |
| Herramientas | [property-tools.mjs](src/property-tools.mjs), [handoff-tool.mjs](src/handoff-tool.mjs), [alquileres-tool.mjs](src/alquileres-tool.mjs), [ficha-tool.mjs](src/ficha-tool.mjs) | Buscar, parecidas, identificar, ver, derivar, anotar pedidos y guardar la ficha. El tope, la zona y lo ya visto se aplican aunque el modelo no lo pida |
| Revisión | [revision.mjs](src/revision.mjs) | Después del modelo: saca promesas sin pase, preguntas y enlaces repetidos, y ofertas fuera del tope o de la zona |
| Adjuntos | [adjuntos.mjs](src/adjuntos.mjs) | `POST /adjunto` pasa a texto un audio, una imagen, un PDF o el texto de un archivo |
| Contratos | [contratos.mjs](src/contratos.mjs) | `POST /contrato` lee un contrato de alquiler en PDF, también escaneado, y devuelve sus datos con un formato fijo. Lo que no figura va en `null`. No depende de Martina |

La estructura viene de la Martina de Lamelas. Una regla que valga para todas va en la guía, sin nombres, barrios ni requisitos de una inmobiliaria; [guia.test.mjs](src/guia.test.mjs) lo comprueba.

`npm run evaluar` corre 22 conversaciones contra el modelo real con un catálogo inventado ([evaluar.mjs](src/evaluar.mjs)). No toca la base ni manda mensajes, pero consume la cuenta de OpenAI. Se puede elegir un caso: `npm run evaluar -- visita`. Conviene correrlo después de cambiar la guía o el modelo.

Los modelos están en [modelos.mjs](src/modelos.mjs) y se cambian con `OPENAI_MODEL` (Martina y adjuntos), `OPENAI_CONTRACT_MODEL` (contratos) y `OPENAI_TRANSCRIPTION_MODEL` (audios). OpenAI los retira con fecha anunciada: al iniciar, el servicio avisa en la terminal si alguno ya no está disponible o tiene fecha de apagado.

Las respuestas de `/turn`, `/preview`, `/simular`, `/adjunto` y `/contrato` incluyen `uso: [{ modelo, entrada, salida }]`, también cuando el turno falla. El backend lo suma al consumo de la inmobiliaria. De los audios solo se cuenta la cantidad: el SDK no informa sus tokens.

## Web pública de Cubiko

El contexto opcional `contexto_web` describe la pantalla al enviar. Nunca confirma una búsqueda. Usar `ver_propiedad` para verificar la ficha actual y `buscar_propiedades` con filtros confirmados y moneda explícita para presupuestos. El backend resuelve enlaces, privacidad y disponibilidad. Si falta información, pedir confirmación. Solicitar permiso antes de cambiar de canal.

En el backend, configurar `WEB_PUBLICA_URL`, conectar la cuenta web y habilitar Martina para esa inmobiliaria en la app de superadmin. Publicar la opción Martina de forma separada. Desactivar el widget corta la entrada gestionada. Pausar el bot mantiene la atención humana de los hilos tomados. Las pruebas locales se ejecutan con `npm test`, sin proveedor real.

## Evidencia de la ficha comercial

En un turno activo con ficha, `registrar_ficha` valida los cambios y las reacciones antes de enviarlos al backend. Si el contexto incluye búsquedas, `registrar_otra_busqueda` aplica el mismo control. Cada dato debe incluir un `mensaje_proveedor_id` que identifique un único mensaje del turno y una `cita` literal con contenido. Se rechazan las repeticiones de un mismo campo o reacción para la misma fuente y referencia dentro de la llamada.

La ficha confirmada prevalece sobre las inferencias del resumen. Martina registra novedades explícitas y evita volver a preguntar criterios ya confirmados o retirados. La API vuelve a comprobar turno, conversación, remitente y permisos antes de guardar. La elección de etapas y el cálculo de plazos corresponden al backend.

Ejecutar `npm test` para validar el motor con respuestas simuladas. Las pruebas de evidencia están en [ficha-tool.test.mjs](src/ficha-tool.test.mjs). El recorrido conjunto se ejecuta desde el backend con `npm run test:bandeja:e2e` en una base local de prueba.

## Inquilinos y propietarios

Si el contexto trae `alquileres`, Martina suma `registrar_pedido_alquiler` ([alquileres-tool.mjs](src/alquileres-tool.mjs)). Reconoce los contratos por el teléfono, anota consultas, reclamos y reparaciones, y sigue la conversación. La prioridad la fija el backend. No informa importes, deudas ni datos del contrato, y no promete plazos. La vista previa no ofrece esta herramienta.

## Motor en código: primer tramo

`src/turn.mjs` valida y normaliza una ráfaga de Zernio, abre la conversación con la API del tenant, registra cada mensaje con su ID de proveedor, obtiene el contexto y prepara la respuesta. `runTurn` usa `live: false` por defecto: devuelve una vista previa sin enviar mensajes. La vista previa **sí escribe** los mensajes entrantes si se conecta a un backend real. Para una simulación sin escrituras, pasar un backend falso como en las pruebas.

`src/generator.mjs` usa AI SDK y el proveedor directo `@ai-sdk/openai` con la API Responses de OpenAI. El modelo y las instrucciones se obtienen de `GET /v1/agent/config` usando la API key de la inmobiliaria. El identificador de modelo se guarda sin prefijo, por ejemplo `gpt-5.4-mini`. Se puede inyectar un generador falso para las pruebas. El agente tiene cuatro herramientas de lectura en `src/property-tools.mjs`: buscar propiedades, buscar parecidas, identificar una referencia y consultar el detalle actualizado. Las consultas pasan por el backend del tenant. La derivación a una persona está disponible sólo con `live: true`; usa `handoff:<turn_id>` y confirma el resultado antes de enviar un aviso canónico. El modelo y las instrucciones no se leen de los archivos históricos de n8n.

Las llamadas a OpenAI se envían con `store: false`; el historial persistente sigue en el backend de Lokation.

Un administrador puede guardar esos valores en **WhatsApp → Ajustes del agente → Comportamiento** del dashboard. La API valida ambos campos y los conserva en `tenants.agent_config`; la lectura con `agent:read` queda acotada al tenant de la clave. La clave de OpenAI se configura como `OPENAI_API_KEY` en el entorno del proceso del agente, según `.env.example`, y nunca se guarda en el dashboard ni en el repositorio. El módulo actual no carga archivos `.env` automáticamente.

`live: true` llama al despacho durable del backend por fragmento y se detiene ante una toma humana o un resultado incierto. El modo de vista previa no expone la herramienta de derivación. El servicio HTTP se inicia con `npm start` (`src/server.mjs`). La conexión del backend usa `AGENT_SERVICE_URL` y un `AGENT_SERVICE_SECRET` coincidente; la activación real del canal debe seguir el procedimiento del piloto. WhatsApp e Instagram usan la identidad de cuenta e hilo de Zernio. Web usa la sesión del visitante de Cubiko. El motor atiende texto, audios, imágenes, PDF, Word, planillas y archivos de texto. De un video o un formato que no se puede leer sabe que llegó y pide que se lo cuenten. Los chats nuevos conservan la versión de configuración con la que abrieron, y los turnos de texto persisten sus respuestas antes de despacharlas. El endpoint interno `/simular` usa solo las herramientas de lectura del catálogo y un historial separado del CRM.

Si se confirmó una derivación pero el proceso falló antes de avisar al lead, un reintento consulta `GET /v1/agent/conversations/:id/handoff?operation_key=handoff:<turn_id>` y reenvía sólo el aviso canónico con la misma clave durable. No vuelve a elegir vendedor ni ejecuta otra llamada al modelo.

Ejecutar `npm install` y `npm test` para validar el módulo nuevo y el contrato histórico. Las llamadas reales requieren una clave válida de OpenAI; las pruebas simulan la respuesta y no consumen API.

Para comprobar la conexión real sin WhatsApp ni datos de tenants, copiar `.env.example` a `.env`, completar `OPENAI_API_KEY` y ejecutar `npm run smoke:openai`. Se hace una sola consulta breve y paga al modelo indicado en `OPENAI_MODEL`; no se envía ningún mensaje a Zernio ni se escribe en la base de Lokation. Ejecutar esta prueba sólo con una clave destinada a pruebas.

## Estado operativo · 2026-10-01

El motor es OpenAI y la configuración del comportamiento se administra por inmobiliaria. La conexión de un número real de WhatsApp y el ensayo de Zernio se dejaron para el final por decisión del usuario; no se consideran verificados por las pruebas del dashboard.

El dashboard incorpora métricas del agente y derivaciones pendientes usando los registros del backend. Las mejoras visuales no cambian el contrato de ejecución ni habilitan envíos reales por sí solas.
