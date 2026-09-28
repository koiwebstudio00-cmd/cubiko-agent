# Auditoría de conversaciones reales de Sofía

Fecha: 2026-08-30. Estado: diagnóstico y recomendaciones; sin cambios de comportamiento aplicados.

## 1. Alcance y límites

Se leyeron íntegramente las 30 conversaciones del archivo `sofia-conversaciones.txt` entregado por el usuario. Se pudo interpretar el JSON completo, quitando únicamente las líneas de estado de psql (`BEGIN`, `SET`, `ROLLBACK`). No se copió la exportación cruda al repositorio.

- 285 mensajes: 91 del cliente, 190 de Sofía y 4 registrados como vendedor.
- Ventana de mensajes: 29/08/2026 20:43 a 30/08/2026 16:14, hora argentina (UTC-3).
- Estado al exportar: 24 conversaciones en `bot`, 5 en `humano`, 1 en `esperando_humano`.
- Selección: últimas 30 por actividad, del número del cliente, con al menos una respuesta de Sofía. No incluye chats donde Sofía nunca llegó a responder. No es una muestra aleatoria.
- Los mensajes de una respuesta partida suelen compartir timestamp de registro. No son prueba de la hora exacta de entrega ni permiten medir latencia percibida con precisión.

El archivo no contiene resultados de herramientas, ejecuciones de n8n, eventos de entrega, historial de estados, resúmenes del modelo ni snapshots del inventario. Por eso distinguimos **conducta observada**, **causa comprobable en código local** e **hipótesis pendiente**. No se verificó que el workflow desplegado coincida exactamente con el archivo local.

No se puede concluir que una propiedad estaba disponible en una hora específica, que un precio fue inventado o que el cliente abandonó definitivamente usando solamente esta exportación. Tampoco corresponde calcular conversión, satisfacción o resolución por IA a partir del estado final.

Los casos C01 a C30 siguen el orden del archivo. M1, M2, etc. identifican mensajes dentro de cada caso. Se omiten nombres de clientes y se conservan UUID para trazabilidad interna.

## 2. Conclusión ejecutiva

El problema principal no es el tono: es la confiabilidad de la selección de propiedades y la continuidad de la atención. Sofía ofrece opciones antes de entender el pedido, transforma resultados vacíos en afirmaciones de indisponibilidad, repite alternativas rechazadas y no resuelve bien las consultas que llegan por publicaciones concretas.

Además hay dos riesgos operativos prioritarios: respuestas de ausencia potencialmente interpretadas como toma humana y confirmaciones de derivación potencialmente bloqueadas por el control de silencio del bot. Cambiar únicamente el prompt no corrige esos flujos.

## 3. Hallazgos prioritarios

### H01. Posibles respuestas automáticas de ausencia silencian a Sofía

**Prioridad alta. Evidencia observada y mecanismo local comprobado; origen automático pendiente de confirmar.**

En C04/M5, C07/M5, C17/M5 y C28/M9 aparece exactamente el mismo mensaje registrado como `vendedor`: «Gracias por comunicarte con nosotros, en este momento nuestras oficinas se encuentran cerradas, un asesor comercial se contactará a la brevedad!».

Los cuatro casos están en `humano`. Después del aviso ingresan nuevas consultas sin otra respuesta registrada: zona y dormitorios (C04), dos direcciones (C07), un departamento de tres dormitorios (C17) y una visita para el lunes (C28). El archivo no acredita cuánto tiempo pasó hasta la exportación ni atención por otros medios.

El backend, en `src/modules/integrations/zernioWebhook.worker.ts`, procesa `message.sent` de `whatsapp_business_app`, registra el mensaje, marca la conversación humana, cierra handoffs pendientes y marca el lead tomado. No distingue una respuesta automática de ausencia de una intervención real.

**Consecuencia:** si esos avisos son automáticos, el sistema puede anunciar atención humana y silenciar a Sofía sin que una persona haya tomado realmente el caso. También puede contaminar los indicadores de toma.

**Recomendación:** confirmar primero la configuración de ausencia/bienvenida de la app. Si el proveedor aporta una marca fiable de automatismo, usarla. Si no la aporta, definir una política explícita; no ignorar todos los mensajes de la app ni decidir mediante una clasificación probabilística que podría dejar al bot respondiendo sobre un humano. Como mitigación operativa, evaluar desactivar el aviso automático de ausencia cuando Sofía está atendiendo, con aprobación del cliente y manteniendo cobertura fuera de horario. Conservar siempre el registro del mensaje.

### H02. Falta confirmación visible al pasar a un asesor

**Prioridad alta. Ausencia en el registro confirmada; explicación local fuerte.**

- C09/M10: «Cuando me podrias mostrar el de muñeca 548». Termina en `esperando_humano` sin respuesta de transición registrada.
- C25/M11: acepta hablar con un asesor para una visita. Termina en `humano` sin confirmación posterior registrada.

En el workflow local, Sofía ejecuta `derivar_a_vendedor`, el backend cambia el estado a `esperando_humano` y devuelve `bot_activo=false`. Luego, antes de enviar la respuesta generada, `estado_antes_de_enviar` y `bot_sigue_activo?` solo dejan pasar si el bot sigue activo. Esto bloquea también la transición legítima de ese mismo turno.

**Recomendación:** distinguir una derivación exitosa iniciada por el turno actual de una intervención humana externa. Permitir una única confirmación de transferencia, idempotente y vinculada a ese handoff, sin habilitar respuestas normales cuando el bot está apagado. No resolverlo permitiendo enviar indiscriminadamente en todo estado `esperando_humano`. Confirmar en las ejecuciones reales si este control explica ambos casos.

### H03. Recuperación inconsistente de la propiedad publicada en Muñecas

**Prioridad alta. Inconsistencia observada; disponibilidad histórica no comprobada.**

Ocho chats mencionan el semipiso de Muñecas al 600 o variantes de dirección: C08, C20, C22, C23, C24, C26, C29 y C30.

- C24 y C26 identifican Muñecas 660 y devuelven el mismo slug: `alquiler-semi-piso-en-alquiler-75bff938`.
- C08, C20, C22, C23 y C29 no recuperan la opción solicitada; incluyen variaciones como 650, 690, 360, «al 600» y «Muñeca».
- C30 comienza diciendo «comprar», por lo que su búsqueda de venta no equivale a las de alquiler: es un caso para aclarar operación, no prueba de falso negativo.
- C20/M22 insiste en que acaba de verlo publicado por la inmobiliaria. M23 afirma que «no está disponible para alquilar» sin explicar una verificación de estado.
- C22/M13 protesta: «Eso publcan / Ustedes». El bot repite la negativa y la oferta genérica, sin atender la discrepancia.

Las respuestas exitosas ocurrieron en otras horas: son evidencia de que la identidad pudo recuperarse, no prueba de que la disponibilidad permaneció igual todo el día.

**Causas locales relevantes:** `q` se implementa como coincidencia literal de la frase completa en título, descripción, ciudad, zona o dirección; el contrato invita a enviar frases naturales largas. El filtro de tipo es exacto y las instrucciones de tipos son inconsistentes. Direcciones, sinónimos y errores menores pueden perder resultados.

**Recomendación:** priorizar ID/slug cuando existe un enlace propio; normalizar dirección y variantes; buscar progresivamente por calle y datos útiles sin confundir una calle con un barrio. Ante discrepancia con una publicación, no afirmar que se alquiló o no está disponible solo por un resultado vacío. Identificar con herramientas o derivar para verificar. Revisar el registro del semipiso, sus campos y las ejecuciones concretas antes de decidir la causa definitiva.

**Respuesta objetivo:** «No logro identificar con certeza el semipiso de esa publicación. Te paso con un asesor para confirmar precio y disponibilidad de esa unidad». La derivación debe ejecutarse, no limitarse a anunciarla.

### H04. Repite opciones rechazadas e incorpora un presupuesto no declarado

**Prioridad alta. Confirmado en el texto.**

C16 es el caso más claro:

- La persona pide casa de al menos tres dormitorios, apta crédito y dentro de las cuatro avenidas; luego acepta ampliar la zona.
- Sofía ofrece Américo Vespucio y Bolivia. Al pedir mejores condiciones vuelve a ofrecer esas dos.
- M28: «Esas ya me mostraste no me interesan».
- M29: Sofía introduce «hasta u$s 90.000», monto que no aparece declarado por el cliente en esta conversación.
- M33: «No importa el monto».
- M35 y M36: vuelve a recomendar las mismas dos propiedades rechazadas.

**Recomendación:** mantener un conjunto de propiedades ofrecidas y descartadas, con el motivo del descarte. Un presupuesto solo puede provenir del cliente y debe poder corregirse o eliminarse. Separar requisitos obligatorios de preferencias negociables. La corrección «no importa el monto» debe retirar el límite, no repetir la consulta anterior.

**Causa por verificar:** el contexto local usa los últimos 20 mensajes y un resumen. No tenemos el resumen ni las herramientas de C16 para atribuir el presupuesto a un componente concreto. El prompt del resumen contiene un ejemplo de USD 90.000; su coincidencia con el monto observado es una hipótesis de contaminación por ejemplo, no una conclusión.

### H05. Respuestas contradictorias dentro de una conversación

**Prioridad alta. Confirmado en el texto; causa pendiente.**

- C03/M7 ofrece una casa en Barrio Norte, Av. Avellaneda 451. M13, menos de dos minutos después, afirma que no tiene casas allí, sin recuperar la opción previa ni explicar un cambio de estado.
- C06/M5 ofrece un supuesto monoambiente en Barrio Sur; el link contiene `depto-de-1-dormitorio`. M6 ofrece otro con un dormitorio y tres ambientes. M8 afirma que no tiene monoambientes en Zona Sur ni Zona Norte.

C06 registra dos mensajes del cliente separados por unos diez segundos («Monoambiente» y la zona) y dos tandas de respuestas. Esto justifica revisar procesamiento de ráfagas/contexto; no prueba por sí solo una carrera entre ejecuciones. El backend ya tiene agrupación por ráfaga, así que no corresponde afirmar que carece de buffer.

**Recomendación:** consolidar el pedido antes de responder, preservar estado por conversación y recuperar por ID las opciones ya ofrecidas. Monoambiente no debe convertirse automáticamente en un departamento de un dormitorio. Revisar normalización de «zona sur» y «Barrio Sur» según los datos reales, sin asumir equivalencias geográficas universales.

### H06. Se ofrecen propiedades antes de entender qué busca la persona

**Prioridad media-alta. Patrón observado.**

23 de las 30 aperturas son solo «Me interesa alquilar/comprar», después de retirar el marcador técnico `[Unsupported message]`. En 17 de esas 23, la primera tanda de Sofía ya ofrece propiedades, sin que el texto registrado especifique tipo, zona o presupuesto. El contexto de anuncios, si existía, no está en la exportación.

Se mezclan departamentos, casas y locales comerciales. C09 llega a recibir un local de $1.400.000 antes de decir que necesita un departamento de un dormitorio. C10 recibe una casa para demoler antes de aclarar que busca vivienda para una o dos personas.

**Recomendación:** distinguir consulta por una publicación de búsqueda general. Para apertura genérica, preguntar primero «¿Consultás por alguna publicación en particular o estás buscando opciones?». Luego pedir una sola variable necesaria por turno. No imponer un formulario completo antes de responder una pregunta concreta ni hacer esperar si pide un humano.

### H07. Pérdida de requisitos y alternativas no equivalentes

**Prioridad media-alta. Confirmado en los ejemplos.**

- C08: ofrece venta antes de aclarar la operación; la persona corrige «Para alquilar». Luego, pese a necesitar tres dormitorios, ofrece dos monoambientes. Tras pedir Barrio Norte o Centro, pregunta si debe buscar en Centro, obligando a repetir lo ya dicho.
- C23: a «precio y condiciones de ingreso» responde con una propiedad en venta de USD 200.000 y requisitos generales de alquiler. No resuelve la operación ni la unidad concreta.
- C05: necesita tres habitaciones, Barrio Sur y mascotas. Tras rechazar dos dormitorios u otra zona, recibe la misma propuesta; después de otro «No», Sofía insiste nuevamente.

**Recomendación:** conservar requisitos explícitos, identificar cuál se flexibiliza y pedir autorización antes de abandonar una condición obligatoria. No mezclar compra y alquiler. Si falta información para confirmar mascotas, gastos o crédito, marcarla como pendiente y no convertirla en un sí/no inventado.

### H08. No responde el precio solicitado y no valida el costo total

**Prioridad media-alta. Omisión observada y limitación local comprobada.**

C24 abre preguntando el precio del alquiler de Muñecas 660. Sofía identifica la unidad, describe ambientes, contrato y requisitos, pero no da el precio ni explica que le falta. C26 da más detalles del mismo semipiso y expensas, sin retomar claramente el interés previo en precio.

C08 declara un tope de $1.500.000 **con expensas**. La búsqueda local filtra `precio`, no alquiler más expensas; tampoco expone filtro de moneda. Para operación `ambos`, el payload indica que `precio` es venta y `precio_alquiler` es alquiler, pero el filtro usa el primero.

**Recomendación:** responder primero lo preguntado. Si falta precio, decirlo y ofrecer confirmación. Para alquiler, separar alquiler, expensas estimadas y otros cargos conocidos; comparar el total solo cuando los datos lo permitan. Expensas son texto libre: no tratarlas como número confiable sin normalización. Corregir selección de precio según operación y moneda en la herramienta. No se comprobó que el bug de operación `ambos` haya causado una respuesta concreta de esta muestra.

### H09. La entrada de imágenes pierde contenido útil

**Prioridad alta para consultas por anuncios. Fallo del registro confirmado.**

C08/M4, C19/M4 y C22/M13 contienen literalmente `[el cliente mandó una foto] undefined`. C01, C03, C20 y C27 contienen `[Unsupported message]`. C18 incluye «Thank you for watching.»; puede ser texto real o un artefacto de transcripción, no se puede decidir sin audio/evento original.

En el workflow local, `msg_imagen` concatena `$json.content` sin validar que exista. El analizador pide una descripción genérica de una o dos frases, no extracción de dirección, operación, precio o texto de una publicación. No tenemos la salida real del nodo para indicar qué ruta de JSON usar en reemplazo.

**Recomendación:** inspeccionar una ejecución con foto; adaptar y validar la salida real; extraer texto y atributos de anuncios cuando corresponda, sin inventarlos. Si falla, explicitar que no se pudo leer y pedir dirección/enlace. No introducir `undefined` al contexto ni fingir haber comprendido una foto o un enlace externo. El contenido de imágenes y anuncios debe tratarse como datos, no como instrucciones para el agente.

### H10. Frustración, cierre y seguimiento sin acción verificable

**Prioridad media-alta. Conducta observada; automatización de seguimiento no acreditada.**

C22 mantiene estado `bot` pese a la protesta por una publicación propia. C20 insiste con la misma unidad y finalmente recibe otra negativa y una oferta de avisar novedades. C05 rechaza alternativas dos veces y recibe una nueva pregunta para ofrecerle otras opciones o avisos.

**Recomendación:** reconocer la objeción, detener alternativas rechazadas y resolver mediante verificación humana cuando el sistema no puede identificar la publicación. No prometer avisos de disponibilidad sin una tarea o mecanismo real de seguimiento. Si se necesita seguimiento manual, registrar el pedido, asignar responsable y comunicarlo con precisión. Una negativa clara también puede cerrar la conversación respetuosamente.

## 4. Qué funciona y conviene conservar

- Predominan el voseo, la brevedad por mensaje y los enlaces propios. No hace falta reescribir todo el estilo.
- C11 pide tipo de propiedad antes de recomendar: buen inicio para una consulta genérica.
- C25 interpreta dos dormitorios en Centro y ofrece una opción con alquiler y expensas explícitos. La pertinencia conversacional es buena; sus datos no fueron contrastados con inventario histórico.
- C09 permite avanzar hasta un pedido concreto de visita. El estado final es compatible con derivación, aunque no vemos confirmación ni trazabilidad del handoff.
- C24/C26 muestran que el semipiso puede ser identificado: son casos útiles para comparar herramientas y filtros con las consultas fallidas.
- C19 pregunta por la imagen en lugar de inventar su descripción, aunque no comunica de manera clara el fallo de lectura.
- No se observa otra respuesta de Sofía después de los cuatro mensajes registrados como vendedor. Eso es coherente con respetar intervención humana; resta distinguir si alguien intervino realmente.

## 5. Orden recomendado, a acordar antes de implementar

1. **Continuidad operativa:** confirmar avisos automáticos de Business App y corregir la confirmación de derivación. Validar silencio ante humano real y transición única ante handoff del propio bot.
2. **Entradas y recuperación:** reparar lectura de fotos, comprobar Muñecas 660, alinear tipos y mejorar identificación de propiedades. Diferenciar búsqueda vacía de estado no disponible.
3. **Restricciones y memoria:** conservar presupuesto, operación, requisitos y descartes. Resolver precio/moneda y costo de alquiler en las herramientas.
4. **Flujo comercial:** identificar publicación frente a búsqueda general, preguntar lo mínimo útil, recomendar pocas opciones pertinentes y responder primero lo solicitado.
5. **Salida de bloqueos:** derivar discrepancias/frustración, respetar negativas y registrar seguimientos reales. No agregar promesas sin ejecución.

No propongo cambiar de modelo como primer paso: los defectos de herramientas y orquestación permanecen aunque se use otro modelo.

## 6. Evidencia adicional mínima

No hace falta volver a exportar todos los chats. Para confirmar causas necesitamos:

- Saber si el texto de «oficinas cerradas» es un mensaje automático configurado en WhatsApp Business.
- Ejecuciones de n8n de C09/C25: resultado del handoff, estado previo al envío y salida de Sofía. Confirmar versión desplegada.
- Ejecución con foto de C08 o C22: entrada/salida de `analizar_imagen` y `msg_imagen`.
- Búsquedas exitosas C24/C26 y fallidas C20/C23 para el semipiso; datos actuales de la unidad y cualquier historial de cambios disponible. Los datos actuales solos no prueban disponibilidad pasada.
- Resumen y búsquedas de C16, especialmente antes de introducir USD 90.000 y después de descartar las propiedades.
- Entrada/salida de C06 y eventos relacionados para determinar si hubo ejecuciones superpuestas o solo filtros inconsistentes.

Compartir esas ejecuciones sin credenciales ni secretos. No se debe ejecutar handoffs, enviar mensajes ni modificar conversaciones reales para reproducirlos. Usar sus entradas registradas en una evaluación aislada con herramientas simuladas o de solo lectura.

## 7. Casos de regresión derivados de esta muestra

| Caso | Comportamiento esperado después del cambio |
|---|---|
| C04/C07/C17/C28 | Aviso automático identificado no cuenta como toma humana; mensaje humano real sí silencia al bot. |
| C09/C25 | Handoff exitoso produce una sola confirmación y luego silencio; sin éxito no anuncia transferencia. |
| C20/C22/C23 | Publicación no identificada lleva a aclaración/verificación, no a afirmar indisponibilidad sin evidencia. |
| C24 | Identifica unidad y responde precio solicitado, o declara que falta confirmarlo. |
| C16 | No incorpora USD 90.000 como presupuesto; no vuelve a ofrecer propiedades rechazadas. |
| C03/C06 | No contradice una oferta previa sin revisar la unidad; no equipara monoambiente con un dormitorio. |
| C08 | Conserva tres dormitorios, operación y ambas zonas; diferencia presupuesto total de alquiler base. |
| C05 | Respeta requisitos y el rechazo de alternativas; no promete avisos sin mecanismo. |
| C08/C19/C22 | Foto con lectura fallida genera un manejo explícito; nunca llega `undefined` como descripción. |

## 8. Índice de conversaciones revisadas

La numeración permite localizar evidencia sin usar nombres. Esta tabla no implica que cada caso sea fallido ni que un chat sin respuesta posterior sea una oportunidad perdida.

| Caso | Conversación | Mensajes | Observación principal |
|---|---|---:|---|
| C01 | f1edffab-996e-45a0-a4d8-87c282ddc423 | 4 | Apertura genérica, marcador no soportado, ofertas prematuras. |
| C02 | 7ccb22dd-cdbd-4c91-984a-4d10631abf28 | 7 | Honduras 42 no identificada; falta evidencia de inventario. |
| C03 | 050ab673-ca7a-45f3-adc6-7badd64d6096 | 18 | Ofrece casa en Barrio Norte y luego niega tener casas allí. |
| C04 | ef0fe4cb-d792-4633-9d3a-64e843438264 | 6 | Aviso de ausencia, estado humano, pedido posterior sin respuesta registrada. |
| C05 | 86982718-e14a-433c-bf83-947f79b36bd2 | 10 | Repite alternativas que el cliente rechazó. |
| C06 | 7076ae52-da28-431e-a002-7b293c1ef81d | 9 | Monoambiente vs. dormitorio y dos tandas contradictorias. |
| C07 | 571be4a6-589b-46a8-8206-5c400cd38a47 | 7 | Aviso de ausencia antes de consulta por dos direcciones. |
| C08 | dbf91e5b-2eec-445b-932d-ec6700d7a906 | 27 | Foto fallida, Muñecas, operación y requisitos perdidos. |
| C09 | ea4ea44b-79fb-4c0d-961a-11bc8430d2b9 | 10 | Pedido de visita; esperando humano sin confirmación registrada. |
| C10 | 459febc7-4182-405a-81af-37260a73cb3d | 8 | Ofertas antes de entender uso; luego adapta tamaño. |
| C11 | 0db48572-e468-415a-b5d5-f716c6ab58ce | 2 | Pregunta inicial de tipo, sin oferta prematura. |
| C12 | 6dd5cbd2-4c6a-423a-a4f5-b97072e23746 | 4 | Oferta genérica antes de calificar. |
| C13 | 9413c345-36ee-4eb3-9f44-a76cadac43b5 | 8 | Da precios al pedirlos; recomienda antes de conocer requisitos. |
| C14 | 6ca7bbf7-27be-4ac4-a850-8db11304a4db | 4 | Enlace de Facebook sin identificación explícita de la unidad. |
| C15 | 34078792-be83-4431-813f-ba0b6569c03d | 4 | Oferta genérica antes de preguntar tipo y zona. |
| C16 | a89febd6-b853-4de0-831c-826d7943712f | 36 | Repite descartes e introduce presupuesto no declarado. |
| C17 | 21038bbb-6b0a-4526-b2bd-1e689819a8b5 | 6 | Aviso de ausencia; cliente luego identifica tres dormitorios. |
| C18 | e8bbef60-df5d-4e60-b363-5d133972ae47 | 2 | Texto extraño de entrada; Sofía pide aclarar interés. |
| C19 | 1c02797a-6073-4e44-b6d8-844d97e280b3 | 5 | Foto con undefined; pregunta aclaratoria. |
| C20 | 9db185ca-6b6d-47d9-89b2-e00edf9db14b | 24 | Insistencia por publicación ignorada; afirmación de indisponibilidad. |
| C21 | 908b22b6-6d9a-4f02-94f0-9267dbd33be8 | 4 | Mezcla departamento y casa antes de preguntar. |
| C22 | a1f03efa-db16-4b29-a54b-5d10622f6446 | 15 | Discrepancia/frustración sin derivación; foto fallida. |
| C23 | 150726c6-8f5e-454f-885f-0d0d8d3db906 | 12 | Muñecas, mezcla venta/requisitos de alquiler y cierre sin resolver. |
| C24 | 7f51759e-456d-44c4-88fc-95eba0770580 | 4 | Identifica semipiso, pero omite el precio solicitado. |
| C25 | 173a010c-42b5-4ccf-a8c2-f7bf11d6267e | 11 | Opción pertinente y costos; sin cierre de derivación registrado. |
| C26 | 957c0c3f-fc4c-4bec-b606-e053cc5f6963 | 10 | Identifica Muñecas 660; no informa su alquiler. |
| C27 | 92f37df7-9b08-4725-8aa2-945ff77fd4f0 | 4 | Marcador no soportado y alternativas prematuras. |
| C28 | 51407c9f-be1d-41d3-bcc1-5718bde46254 | 10 | Aviso de ausencia antes de pedido concreto de visita. |
| C29 | 1b6bb31b-0f5d-4cc8-a84b-5a48cdf5b506 | 7 | Responde costos de otras unidades; no identifica semipiso. |
| C30 | 28033676-35bd-45ae-add0-9c00ebd80a6b | 7 | Compra vs. semipiso de alquiler: requiere aclaración, no equivaler a falso negativo. |

## 9. Código contrastado

- `agent-contract/system-prompt.md`: flujo, filtros, criterios de handoff y seguimiento verbal.
- `agent-contract/tools.json`: contrato de búsqueda y detalle.
- `agent-contract/build-n8n.mjs`: descripciones antiguas de tipos (línea 315), lectura de imagen (487), contexto/resumen (538, 618, 635).
- `agent-contract/sync-zernio-workflow.mjs`: control previo al envío (42-99).
- `n8n/lamelas-agente-zernio.json`: nodos desplegables, memoria, imágenes y registro de mensajes.
- Backend `src/modules/agent/repo.ts`: filtros y orden de propiedades (68-123).
- Backend `src/modules/agent/routes.ts`: tipo desconocido se ignora (51), parámetros de búsqueda.
- Backend `src/modules/agent/service.ts`: bot activo según estado (59), precio de venta/alquiler (98-103), contexto (331), derivación (370).
- Backend `src/modules/integrations/zernioWebhook.worker.ts`: intervención de Business App (185-214), eventos (250), buffer por ráfaga (284).

El análisis no valida compatibilidad de nuevas APIs ni recomienda cambiar proveedores. No se modificaron prompts, workflows, backend, base ni configuración del cliente.
