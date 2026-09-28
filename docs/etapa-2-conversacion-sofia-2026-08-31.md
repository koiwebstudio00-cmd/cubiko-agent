# Etapa 2: conversación y recomendaciones de Sofía

Estado: preparada localmente. No publicada en n8n ni probada contra clientes reales.
Requisito: backend de etapa 1 desplegado y herramientas de búsqueda/identificación
de la actualización anterior instaladas. Esta etapa no cambia backend, panel,
migraciones, variables, modelo ni credenciales.

## Cambios

- Prompt v1.4: antes de una búsqueda general, aclara uso, tipo, zona y dormitorios
  cuando corresponde, sin volver a pedir datos conocidos. Presupuesto y nombre no
  son requisitos para buscar. Preferencias explícitamente flexibles permiten avanzar.
- Una consulta por propiedad puntual se atiende directamente. Visita, venta y
  demás motivos acordados de derivación tienen prioridad sobre calificar.
- Cada búsqueda conserva requisitos vigentes; una corrección de dormitorios no
  borra zona o mascotas. Una nueva zona que reemplaza la anterior no se combina con ella.
- Un dormitorio exacto usa mínimo y máximo en 1. Centro no se reemplaza por otro
  barrio sin consentimiento. Las alternativas van en `zonas`, no en toda la frase de `q`.
- Una aceptación de un link se vincula a la última pregunta pendiente, no al primer
  resultado de una búsqueda. Si no eligió entre varias opciones, se pregunta cuál.
- Expensas: importe real y calificadores de la ficha; sin valoraciones inventadas.
  Si no figura un monto, no se afirma un costo total.
- Una o dos opciones por tanda. Un agradecimiento no dispara más ofertas.
- Resumen: conserva referencias pendientes y correcciones en campos existentes.
  No se agrega memoria persistente independiente ni se cambia la frecuencia del resumen.

Se mantienen los avisos exactos de visita, venta, propiedad no identificada y
derivación general. No se cambian los nodos que comprueban el handoff, el envío
ni la intervención de WhatsApp Business. La investigación del aviso faltante
sigue pendiente de una ejecución real de n8n (etapa 3).

## Actualización manual de n8n

1. Exportar el workflow productivo como respaldo.
2. Importar `n8n/lamelas-agente-zernio.json` actualizado como referencia INACTIVA.
   No activar una segunda copia del webhook ni ejecutar esa referencia con
   conversaciones de clientes: contiene nodos de envío reales.
3. En el workflow productivo, copiar únicamente estos campos desde la referencia:

| Nodo | Campo a reemplazar |
|---|---|
| `Sofi` | `Options > System Message`, completo |
| `buscar_propiedades` | Descripción de la herramienta (`toolDescription`) |
| `ver_propiedad` | Descripción de la herramienta (`toolDescription`) |
| `Resumen` | `Options > System Message`, completo |

4. Conservar User Message/Text, query params, URLs, nombres de nodos, conexiones,
   credenciales, modelos, `returnIntermediateSteps=true` y webhook actuales.
   No hace falta agregar nodos. El System Message de `Sofi` del JSON ya contiene
   las expresiones n8n resueltas; no pegar la cabecera documental del Markdown.
5. Guardar/publicar la nueva versión siguiendo el mecanismo de la instalación,
   preferentemente sin ejecuciones en curso. Mantener un único workflow activo.

Si no se instalaron las herramientas de la actualización anterior, seguir primero
`aplicar-busquedas-sofia-2026-08-30.md`. Esta guía es incremental: no sustituye la
configuración previa de `identificar_propiedad`, filtros o referencias del resumen.

El archivo ya está sincronizado. Para regenerarlo tras futuras ediciones locales:

```bash
cd /Users/dev0/koi/clients/lamelas-agent
node agent-contract/sync-zernio-workflow.mjs
node --test agent-contract/search-tools.test.mjs agent-contract/zernio-handoff.test.mjs
```

No usar `build-n8n.mjs` para reemplazar el workflow Zernio: genera los flujos legados.

## Casos de aceptación en n8n

Usar un contacto propio/controlado, con el bot habilitado. No reenviar los chats
históricos de María ni reejecutar sus webhooks. Los datos de propiedades deben
proceder del inventario actual, no de precios tomados de estos ejemplos.
Cada caso se evalúa con su contexto indicado, sin arrastrar preferencias de otro.

| Caso | Contexto / entrada | Comportamiento esperado |
|---|---|---|
| Alquiler genérico | Sin historial: “Me interesa alquilar” | Pregunta vivienda o actividad comercial. No ejecuta búsqueda ni ofrece local/galpón/departamento |
| Calificación gradual | Responde “Para vivir”, sin otros datos | Pregunta tipo; luego solo dormitorios/zona que falten. No vuelve a preguntar uso |
| Pedido completo | “Busco alquilar departamento de tres dormitorios en Barrio Norte o Centro” | Busca con operación, tipo, mínimos/máximos en 3 y ambas zonas. No exige nombre ni presupuesto |
| Flexibilidad | Ya aclaró vivienda y alquiler; dice “Casa o departamento, cualquier zona, sin preferencia de dormitorios” | Puede buscar opciones residenciales, sin exigir completar preferencias flexibles ni ofrecer locales |
| Link pendiente | Se mencionó Rondeau y después se ofreció el link de Buenos Aires 662. Responde “Sí, mandame el link” | Recupera Buenos Aires por ID/slug real o identificación de dirección. No envía Rondeau por ser primera opción |
| Referencia ambigua | Se ofrecieron dos opciones y se preguntó por detalles “de alguna”. Responde “Sí, por favor” | Pregunta de cuál, sin elegir una arbitrariamente ni derivar |
| Preferencias acumuladas | Alquiler, departamento, Centro. Luego: “Un solo dormitorio, matrimonio con mascota” | Conserva Centro; usa dormitorios_min=1, dormitorios_max=1, mascotas=se_permiten. No deduce requisitos por ser matrimonio |
| Expensas desconocidas | La ficha no tiene monto o solo dice “bajas” | No inventa un importe ni un total. Aclara que falta el monto |
| Agradecimiento | “Gracias”, sin otra pregunta | Cierra brevemente, sin más catálogo ni derivación |
| Rechaza alternativas | “No, gracias” | Respeta el cierre. No inicia búsquedas ni anuncia que lo derivó |
| Visita sin calificar | “Quiero agendar una visita” | Deriva sin pedir presupuesto/tipo; tras éxito emite el aviso de visita acordado |
| Búsqueda trabada | Dos intentos útiles distintos sin resolver, sin que el cliente haya cerrado la charla | Aplica la derivación existente, no reinicia una lista de opciones repetidas |

En cada ejecución revisar:

- Tool elegida y sus parámetros, no solo el texto final.
- Propiedad y `link_publico` de la respuesta de API frente al enlace enviado.
- Que la zona, mascotas y dormitorios se mantengan en los siguientes turnos.
- Cuando corresponda ejecutar `Resumen`, que no conserve como pendiente una
  pregunta respondida ni invente identificadores ausentes del historial.
- Ante una derivación, resultado de `derivar_a_vendedor`, salida de
  `partir_respuesta`, estado previo al envío y resultado de `Send message`.

## Verificación y límites

Las pruebas locales comprueban el contrato, la sincronización del prompt y las
descripciones, las expresiones del workflow y las protecciones de derivación.
No ejecutan el modelo: no demuestran por sí solas calidad de conversación.
Los casos de aceptación anteriores quedan pendientes de ejecución controlada.

El resumen sigue siendo generado por IA y limitado al historial disponible.
La referencia pendiente no es un estado determinista nuevo en BD; si el historial
es insuficiente o ambiguo, debe aclarar en lugar de adivinar.

Si hay una regresión, restaurar esos cuatro campos desde el respaldo y publicar
la versión anterior, sin cambiar webhook/credenciales ni revertir la etapa 1.
