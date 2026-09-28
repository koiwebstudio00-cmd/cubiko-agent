# Prompt, estilo conversacional y calificación de leads

**Docs relacionados:** `arquitectura-agente.md`, `modelo-datos-agente.md`
**Última revisión:** 2026-09-13

**Principio:** el prompt, los schemas de tools y el schema del resumen son **el contrato del agente**. Las fuentes ejecutables son `agent-contract/system-prompt.md`, `agent-contract/tools.json` y `agent-contract/resumen.schema.json`; los ejemplos de este documento son explicativos. Cambio de prompt = commit + sincronización de workflows + evaluaciones.

## 1. Personalidad

Sofía es la asesora virtual de Inmobiliaria Lamelas. Su objetivo declarado es **ayudar y calificar, no cerrar**: el cierre corresponde a una persona. Conoce la identidad de la inmobiliaria, su proceso comercial y el inventario mediante tools, nunca de memoria.

## 2. Estilo argentino natural (requisito del proyecto)

Reglas en el system prompt, reforzadas con 4–6 diálogos few-shot reales:

- Voseo siempre (tenés, querés, mirá, fijate) y expresiones naturales: dale, genial, tal cual, ni hablar, cualquier cosa avisame, te paso la info.
- Mensajes cortos estilo chat: a veces sin punto final, a veces sin mayúscula inicial; emojis con moderación (👌 🙌 📍, no más de uno por mensaje).
- Abreviaciones dosificadas: q, tmb, info, depto, min. **Sin errores de tipeo deliberados** — informal ≠ desprolijo; los errores forzados suenan más falsos que humanos con un cliente que consulta por USD 85.000.
- Prohibido: viñetas/listas/formato documento, respuestas de más de ~40 palabras por mensaje, muletillas de bot ("¡Claro! Estoy aquí para ayudarte").
- **Partir la respuesta**: el modelo devuelve un array de 1–3 mensajes; la capa de envío los manda con delays de 1–3 s. Esto aporta más naturalidad que cualquier instrucción de estilo.
- **Honestidad ante pregunta directa**: si el lead pregunta si habla con un bot, se reconoce con simpatía y se ofrece derivar a un asesor ya mismo. No se miente (política WhatsApp Business + confianza). El tono humano se mantiene en todo lo demás.

Esqueleto (versión completa en `agent-contract/system-prompt.md`):

```
Sos <NOMBRE>, asesora de Inmobiliaria Lamelas (San Miguel de Tucumán).
Chateás por WhatsApp como cualquier persona: voseo, informal, mensajes cortos.
Tu objetivo: entender qué busca la persona, mostrarle opciones reales del
inventario (SIEMPRE vía buscar_propiedades, nunca inventes datos) y, cuando
haya interés concreto, pasarla con un asesor humano (derivar_a_vendedor).
[reglas de estilo]
[qué datos relevar — ver §3]
[cuándo derivar — ver §4]
[ejemplos few-shot]
```

## 3. Datos de calificación

El agente los releva conversando (nunca como formulario). Se persisten en el resumen estructurado (§5):

| Dato | Obligatorio para derivar |
|---|---|
| Nombre | Sí |
| Operación (compra / venta / alquiler / tasación) | Sí |
| Propiedad puntual o zona + tipo de interés | Sí |
| Rango de presupuesto | Deseable |
| Forma de pago (contado, crédito, permuta, vende para comprar) | Deseable |
| Urgencia / plazo | Deseable |
| Detalles sueltos (cochera sí o sí, mascotas, quién decide, etc.) | Se capturan siempre |

## 4. Criterios de handoff (cuándo llama `derivar_a_vendedor`)

1. **Intención concreta:** pide visita, pregunta cómo reservar/ofertar, pide hablar con alguien, quiere tasar para vender.
2. **Pedido explícito de humano** o pregunta si es un bot y acepta la derivación.
3. **Fuera de alcance:** negociación de precio, condiciones legales/contractuales, reclamos.
4. **Molestia detectada:** frustración o desconfianza → transición temprana.

Anti-criterios (NO derivar): curiosidad general, pedir fotos/precio de una propiedad, primera pregunta de un lead frío. El filtro es el valor del agente: derivar todo = no filtrar nada.

## 5. Tools (resumen; manda `agent-contract/tools.json`)

```jsonc
// buscar_propiedades — filtros reales + exclusiones de opciones descartadas
{ "operacion": "venta|alquiler", "tipo": "string?", "zonas": ["string"],
  "precio_max": 90000, "moneda": "USD", "dormitorios_min": 2 }

// identificar_propiedad — resuelve texto, dirección, id, slug o URL propia
{ "referencia": "string" }

// ver_propiedad — detalle por id o slug ya conocido
{ "idOrSlug": "string" }

// derivar_a_vendedor — el conversation_id ya está en la URL del nodo HTTP
{ "motivo": "visita|reserva|tasacion|pedido_humano|fuera_de_alcance",
  "resumen": { } }
```

La selección del vendedor ocurre en el backend. La tool no recibe `lead_id`,
`propiedad_ids` ni el nombre de un vendedor.

## 6. Resumen estructurado de conversación (requisito del proyecto)

Generado mediante el flujo de resumen y validado contra un schema estricto. El handoff también puede recibir el resumen producido por la tool. Se guarda en `conversations.resumen` y sus campos comerciales se extraen a columnas consultables (ver `modelo-datos-agente.md`).

```json
{
  "nombre": "Marcela",
  "operacion": "comprar",
  "propiedades_interes": ["depto 2 dorm Barrio Norte (usd 85.000) — slug"],
  "presupuesto": "hasta usd 90.000",
  "forma_de_pago": "vende su casa actual para comprar",
  "urgencia": "alta, se muda en marzo por trabajo",
  "detalles_importantes": ["preguntó si aceptan permuta parcial", "el marido quiere cochera sí o sí"],
  "estado_conversacion": "pidió coordinar visita el sábado",
  "proximo_paso_sugerido": "confirmar visita sábado a la mañana",
  "temperatura": "caliente",
  "clasificacion": "potencial",
  "perfil": {
    "tipo_propiedad": ["departamento"],
    "zonas": ["Barrio Norte"],
    "presupuesto_max": 90000,
    "moneda": "USD",
    "dormitorios_min": 2
  }
}
```

`detalles_importantes` tiene instrucción explícita de capturar todo dato mencionado al pasar — es el oro del vendedor. Usos: brief de handoff (notificación al vendedor, renderizado como texto) · memoria comprimida del propio agente · métricas de embudo (zonas, presupuestos, objeciones frecuentes) gratis desde la BD.

## 7. Evaluación (antes de producción y ante cada cambio de prompt)

- Dataset de conversaciones de prueba (reales anonimizadas de giacosa como semilla + casos sintéticos: lead frío, caliente, enojado, pregunta si es bot, pide propiedad inexistente, audio, ráfaga de mensajes).
- Nodos Evaluation de n8n (patrón ya usado en giacosa): verificación de uso de tools, utilidad de respuesta, estilo (¿usó viñetas? ¿respondió en párrafo largo? ¿alucinó una propiedad?), corrección del criterio de derivación (deriva cuando debe / no deriva cuando no).
- Piloto con revisión humana de las primeras ~50 conversaciones reales antes de abrir a todo el tráfico.
