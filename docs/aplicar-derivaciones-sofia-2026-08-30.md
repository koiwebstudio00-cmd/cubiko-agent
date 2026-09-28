# Derivaciones de Sofía: reglas y aplicación en n8n

Estado: implementado y verificado localmente. Pendiente de aplicar y comprobar en el workflow activo de n8n. No se envió ningún mensaje real ni se modificó la base de producción.

## Reglas acordadas

La derivación tiene prioridad sobre seguir calificando o buscar alternativas. No exige nombre, presupuesto ni completar un formulario.

| Situación | Motivo existente en la API |
|---|---|
| Pide una persona o se muestra molesta | `pedido_humano` |
| Quiere coordinar una visita | `visita` |
| Quiere vender/tasar o indica que tiene una propiedad para vender | `tasacion` |
| No logra identificar la propiedad consultada, cualquiera sea el medio de la publicación | `fuera_de_alcance` |
| Dos intentos útiles sin resolver; conversación repetitiva; no sabe responder con datos confiables | `fuera_de_alcance` |
| Quiere reservar, señar u ofertar | `reserva` (se conserva) |

Las consultas de negociación, reclamos y asuntos fuera del alcance siguen derivándose. Ante frustración no se espera a agotar dos intentos.

Una publicación externa no deriva por su origen. Sofía intenta identificar la propiedad con las herramientas y la información disponible; si la identifica, atiende normalmente. Si no puede identificarla, deriva, sin negar disponibilidad ni cambiar la consulta por alternativas. Si falta una referencia útil, puede pedir una aclaración, sin superar dos intentos útiles sin resolver. Una visita o pedido humano siguen teniendo prioridad aunque la propiedad esté identificada. «Tengo una casa para vender para comprar otra» también deriva, sin esperar un pedido explícito de tasación.

Un humano puede devolver el chat al bot y este puede hacer otra derivación cuando corresponda. No se mantiene la prohibición antigua de derivar una sola vez durante toda la vida del chat.

## Mensaje al cliente

Solo después de que la API confirme una derivación exitosa se envía un único aviso según el caso:

| Caso | Aviso |
|---|---|
| Visita | Bien, un agente de ventas se va a comunicar con vos para que coordinen mejor |
| Venta/tasación de una propiedad propia | Bien, te voy a derivar con un agente especializado |
| Propiedad no identificada | Te derivé con un agente de ventas para que tome tu consulta |

Para los demás motivos se conserva:

> Te derivé al equipo de ventas. Un agente de ventas se va a comunicar con vos por acá para brindarte una mejor atención.

No se promete un horario, no se nombra un vendedor y no se afirma que una visita ya quedó agendada. El workflow prepara un solo mensaje de confirmación por ejecución, aunque el modelo genere más texto.

Visita y venta usan `action.toolInput.motivo` de la llamada confirmada para elegir el aviso. Como `fuera_de_alcance` también se usa para otros problemas, la propiedad no identificada se distingue por el texto exacto aprobado que devuelve Sofía según el prompt; no se acepta otro texto libre del modelo como confirmación. Si no coincide, se conserva el aviso general. No se agregaron enums ni un criterio de asignación por especialidad: el reparto entre vendedores sigue igual.

Si hay error, respuesta inválida o no hay vendedores, no se anuncia éxito. Si el chat aún está en bot, se informa que no se pudo confirmar el pase. Si pasó a humano o quedó esperando sin una confirmación verificable, el control de envío permanece cerrado. Si la ejecución se interrumpe antes de devolver una salida de Sofía, se debe revisar el error en n8n; este cambio no incorpora una política general de reintentos.

## El aviso de oficinas cerradas no cambia

Por decisión del usuario, se mantiene que cualquier intervención desde WhatsApp Business, incluido su aviso automático de ausencia, corte a Sofía y deje el chat en humano. No se modificó el backend que marca la toma. Sigue siendo una limitación conocida hasta revisarla con el cliente.

El permiso especial de envío es solo para la confirmación de una derivación exitosa del turno actual y mientras la conversación continúe en `esperando_humano`. No habilita respuestas comunes en ese estado, ni mensajes en `humano` o `cerrada`.

## Archivos y alcance

- `agent-contract/system-prompt.md`: prioridades y ejemplos de derivación.
- `agent-contract/tools.json`: descripción de la herramienta y motivos, sin nuevos enums.
- `agent-contract/zernio-handoff.mjs`: preparación de la respuesta y condición de envío, utilizadas también por los tests.
- `agent-contract/sync-zernio-workflow.mjs`: aplica prompt, descripción, preparación y condición al JSON de Zernio.
- `n8n/lamelas-agente-zernio.json`: workflow listo para llevar a n8n.
- `agent-contract/build-n8n.mjs`: evita volver a generar la descripción vieja de handoff.

No hay migraciones, variables de entorno nuevas ni cambios que desplegar en backend o panel. Los JSON de los workflows web, Kapso y vencidos no se regeneraron en esta etapa. El cambio operativo está acotado a Zernio.

## Aplicación manual en el workflow activo

1. Exportar una copia del workflow activo antes de editarlo. Conservar credenciales, modelo, URL del webhook e identidad del número.
2. Usar `n8n/lamelas-agente-zernio.json` local como fuente de los valores de los cuatro nodos siguientes. No activar otra copia con el mismo webhook en paralelo.
3. En `Sofi`, reemplazar el System Message con `parameters.options.systemMessage` del JSON actualizado, en modo expresión. Mantener activado Return Intermediate Steps.
4. En `derivar_a_vendedor`, reemplazar Tool Description y JSON Body con los valores actualizados. Mantener método POST, URL y credenciales.
5. En `partir_respuesta`, reemplazar todo JavaScript Code con `parameters.jsCode`. Mantener el nodo en Run Once for All Items. Este código produce un solo aviso cuando confirma un handoff; para mensajes normales conserva la separación de hasta tres partes.
6. En `bot_sigue_activo?`, reemplazar la expresión del valor izquierdo de su condición por `parameters.conditions.conditions[0].leftValue`. Mantener Boolean / is true. La rama falsa debe seguir yendo a `fin_intervencion_humana`.
7. Verificar que `ritmo` siga pasando por `estado_antes_de_enviar` y luego por `bot_sigue_activo?` antes de `Send message`. Guardar/publicar los cambios según la versión de n8n.

Para imprimir los valores sin los escapes del archivo JSON, ejecutar en la terminal local del repo `lamelas-agent`:

```bash
node --input-type=module -e 'import fs from "node:fs"; const w = JSON.parse(fs.readFileSync("n8n/lamelas-agente-zernio.json", "utf8")); for (const name of ["Sofi", "derivar_a_vendedor", "partir_respuesta", "bot_sigue_activo?"]) { const p = w.nodes.find(n => n.name === name).parameters; console.log("\n### " + name + "\n"); if (name === "Sofi") console.log(p.options.systemMessage); if (name === "derivar_a_vendedor") { console.log(p.toolDescription); console.log("\nJSON Body:\n" + p.jsonBody); } if (name === "partir_respuesta") console.log(p.jsCode); if (name === "bot_sigue_activo?") console.log(p.conditions.conditions[0].leftValue); }'
```

Si la terminal recorta texto, inspeccionar los campos directamente en el archivo local, o importar el JSON como copia inactiva para obtener los valores desde el editor. No sustituir el workflow activo completo sin revisar diferencias con los ajustes que existan en producción.

## Verificación gradual

Pruebas locales, sin llamadas al modelo ni mensajes reales:

```bash
node agent-contract/sync-zernio-workflow.mjs
node --test agent-contract/zernio-handoff.test.mjs
node agent-contract/verificar-n8n.mjs
```

La suite verifica el aviso único por ejecución, errores, formatos de respuesta, correspondencia de conversación, silencio humano, nueva derivación tras devolver al bot y consistencia del JSON generado. No demuestra por sí sola que el modelo elija siempre el motivo correcto.

Antes de activar para todos, comprobar en un contexto de prueba aislado:

| Entrada o situación | Resultado esperado |
|---|---|
| «Quiero hablar con alguien» | Handoff `pedido_humano`, aviso y silencio posterior. |
| «¿Puedo verlo el lunes?» | Handoff `visita`, sin prometer una cita confirmada. |
| «Tengo mi casa para vender y quiero comprar» | Handoff `tasacion`, sin seguir calificando. |
| «Vi en Instagram el de Muñecas 660», con coincidencia inequívoca | Responde normalmente con datos del inventario, salvo otro motivo de derivación. |
| No logra identificar la propiedad referida tras los intentos útiles | Handoff `fuera_de_alcance` y aviso «Te derivé con un agente de ventas para que tome tu consulta». |
| Enlace propio sin otro motivo de derivación | Atención normal; no deriva solo por ser un enlace. |
| Dos búsquedas útiles fallidas o no puede responder confiablemente | Handoff `fuera_de_alcance`, sin más bucles. |
| Cliente molesto | Handoff inmediato `pedido_humano`, sin esperar otro intento. |
| No hay vendedores o herramienta falla | No anuncia que un agente lo contactará como si hubiera sido asignado. |
| Entra aviso de ausencia o mensaje humano antes del envío | Se bloquea el envío y se mantiene modo humano. |
| Humano devuelve al bot y se pide una nueva visita | Puede derivar de nuevo y confirmar esa derivación. |

En la ejecución revisar `Sofi.intermediateSteps`: la observación de `derivar_a_vendedor` debe contener `handoff.id`, `handoff.resultado=pendiente`, la misma `conversation.id`, `estado=esperando_humano` y `bot_activo=false`. Se aceptan respuestas JSON y envolturas de un único resultado/texto. Una forma desconocida no habilita el envío: inspeccionarla antes de adaptar el parser, sin sustituir esta comprobación por buscar palabras como «éxito» en la respuesta del modelo.

## Límites que permanecen

La elección de derivar y el umbral de dos intentos se expresan en el prompt; no se agregó un contador persistente al backend. El control revisa el estado antes del envío, pero no hace una operación atómica entre la base y Zernio ni garantiza entrega exactamente una vez ante reejecuciones completas o reintentos del proveedor. No se desactivaron las protecciones existentes para resolver esas limitaciones.

No se corrigieron todavía fotos, filtros de propiedades, presupuesto, memoria de descartes ni el tratamiento de mensajes automáticos de ausencia. Esas mejoras siguen separadas para poder verificarlas gradualmente.
