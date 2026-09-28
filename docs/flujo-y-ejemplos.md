# Recorrido del agente con un ejemplo

**Última revisión contra código:** 2026-09-13
**Contrato:** `contrato-agente-api.md` v3.0

## 1. Quién hace qué

| n8n | `back-lamelas` |
|---|---|
| Ejecuta el modelo y procesa audio/imagen | Verifica y agrupa eventos Zernio |
| Llama las cuatro tools HTTP | Crea lead y conversación |
| Parte y envía respuestas | Guarda historial, resumen y perfil |
| Revisa que el bot siga activo antes de enviar | Busca propiedades y decide asignaciones |

Zernio conecta WhatsApp. El probador web del panel entra por otro webhook
sincrónico. Los formularios del sitio no conversan con Sofía.

## 2. Marcela consulta por WhatsApp

Zernio entrega `message.received` al backend. El webhook verifica firma,
deduplica y encola; después de la ventana de buffer el worker entrega a n8n un
lote con la identidad del proveedor.

n8n abre o recupera la conversación:

```http
POST /v1/agent/conversations
X-Api-Key: ilk_...
```

```json
{
  "canal": "whatsapp",
  "canal_ref": "+5493815551234",
  "nombre": "Marcela Gómez",
  "channel_account_id": "account-uuid",
  "provider_conversation_id": "zernio-conversation-id"
}
```

La pareja `channel_account_id + provider_conversation_id` evita confundir
conversaciones de cuentas distintas. Si es nueva, el backend crea el lead sin
asignar y la conversación en estado `bot`. El lead ya aparece en el CRM.

n8n registra la entrada, pide el contexto y consulta una tool antes de hablar de
inventario. Por ejemplo:

```http
GET /v1/agent/properties?zona=Barrio%20Norte&tipo=departamento&operacion=venta
```

La respuesta contiene datos públicos, link y foto; nunca notas internas ni
usuario responsable. Si Marcela menciona un enlace o una dirección imprecisa, el
agente usa primero `identificar_propiedad`. Para una unidad ya conocida usa
`ver_propiedad`.

## 3. Calificación y resumen

A medida que conversa, Sofía guarda:

```json
{
  "resumen": {
    "nombre": "Marcela",
    "operacion": "comprar",
    "propiedades_interes": ["Departamento Barrio Norte"],
    "presupuesto": "hasta USD 90.000",
    "urgencia": "se muda en marzo",
    "detalles_importantes": ["necesita cochera"],
    "estado_conversacion": "pidió coordinar una visita",
    "proximo_paso_sugerido": "confirmar horario",
    "temperatura": "caliente",
    "clasificacion": "potencial",
    "perfil": {
      "tipo_propiedad": ["departamento"],
      "ciudad": "San Miguel de Tucumán",
      "zonas": ["Barrio Norte"],
      "presupuesto_max": 90000,
      "moneda": "USD",
      "dormitorios_min": 2
    }
  }
}
```

El JSON sirve como memoria y brief. El backend extrae además columnas
consultables y copia `clasificacion` al lead.

## 4. Marcela pide una visita

Sofía llama:

```http
POST /v1/agent/conversations/:id/handoff
```

```json
{
  "motivo": "visita",
  "resumen": {}
}
```

Dentro de la transacción, el backend elige un agente activo por turno, actualiza
lead y conversación, crea el handoff y la nota, y emite `lead.assigned`. El
evento sale por outbox; el email al vendedor se envía hoy dentro de la
transacción.

La respuesta incluye vendedor con `id`, `nombre` y `email`. Sofía anuncia
que continúa una persona, sin nombrarla, y deja la conversación en
`esperando_humano`.

Antes de enviar cualquier respuesta por Zernio, el workflow consulta otra vez el
estado. Si la derivación o una intervención humana ya apagaron el bot, descarta
esa salida.

## 5. El vendedor toma

Hay dos señales implementadas:

- toma desde el panel, por lead o conversación;
- mensaje enviado desde WhatsApp Business App, informado por Zernio como
  `message.sent` con `source = whatsapp_business_app`.

Ambas pasan la conversación a `humano`, cierran handoffs pendientes y guardan
la primera toma. El mensaje desde la app oficial también queda en el historial.
Una llamada telefónica o un mensaje desde un número personal siguen sin ser
observables por el backend.

## 6. Si nadie toma

El cron llama cada pocos minutos a
`POST /v1/agent/handoffs/vencidos`. A los 60 minutos hábiles, el backend marca
el intento vencido y elige al siguiente agente, excluyendo a todos los que ya lo
tuvieron.

Si no queda ningún candidato, responde `sin_vendedores_disponibles`. El código
todavía no escala a supervisor ni cambia el estado final. El nodo extra
`notificar_vendedor` del workflow es `noOp`; la nueva asignación sí dispara el
email del backend.

## 7. Formularios del sitio

Este recorrido no aplica a `lamelas-web`:

- formulario de una propiedad → usuario que cargó esa propiedad;
- formulario general → round-robin compartido;
- sin agentes disponibles → lead sin asignar y email a administradores.

Por eso una consulta web de formulario y una sesión del probador de Sofía no son
el mismo canal operativo.
