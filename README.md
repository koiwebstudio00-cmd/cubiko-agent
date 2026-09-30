# Ubikka · agent-ia

Agente de IA de Ubikka. Este repositorio Git local se creó a partir del estado de trabajo de un prototipo técnico y no tiene remoto configurado.

El contrato y los flujos n8n importados son referencia para migrar la ejecución a código. El motor debe acotar tools, estado, configuración y consumo al tenant. No cargar un prompt o credencial global de un cliente.

El documento [README.legacy.md](README.legacy.md) y los documentos importados describen el prototipo original y se conservan solo como referencia técnica. Plan vigente: [PLAN_IMPLEMENTACION.md](../docs/PLAN_IMPLEMENTACION.md).

## Motor en código: primer tramo

`src/turn.mjs` valida y normaliza una ráfaga de Zernio, abre la conversación con la API del tenant, registra cada mensaje con su ID de proveedor, obtiene el contexto y prepara la respuesta. `runTurn` usa `live: false` por defecto: devuelve una vista previa sin enviar mensajes. La vista previa **sí escribe** los mensajes entrantes si se conecta a un backend real. Para una simulación sin escrituras, pasar un backend falso como en las pruebas.

`src/generator.mjs` usa AI SDK con un modelo e instrucciones suministrados para cada inmobiliaria. En este tramo sólo genera texto: todavía no tiene herramientas de propiedades ni derivación. Por eso añade una restricción para no afirmar disponibilidad, precios o condiciones concretas. El modelo y las instrucciones no se leen de los archivos históricos de n8n.

`live: true` llama al despacho durable del backend por fragmento y se detiene ante una toma humana o un resultado incierto. Todavía no existe un servidor HTTP, configuración persistida por inmobiliaria ni conmutación del worker hacia este motor; por lo tanto el flujo histórico no se sustituye automáticamente.

Ejecutar `npm install` y `npm test` para validar el módulo nuevo y el contrato histórico. Las llamadas reales al modelo requieren una credencial del proveedor elegido y las pruebas usan un generador simulado.
