# Actualizar las búsquedas de Sofía en n8n

Fecha: 2026-08-30. Alcance: backend y workflow Zernio con coexistence.
No requiere cambios en el panel, nuevas variables, reconectar WhatsApp ni
modificar el perfil/cuenta adoptados. Sí requiere una migración RLS del backend.
Estos cambios están preparados en los repositorios, no desplegados por Codex.

## 1. Qué cambia

- Búsqueda por palabras sin acentos y alias comunes. Los tipos coinciden con
  el sistema: monoambiente, duplex, oficina, galpon y local_comercial no se
  convierten arbitrariamente en departamento/casa/local.
- Filtros de moneda, varias zonas alternativas, mascotas, amoblado, máximo de
  dormitorios y ambientes exactos. Orden y límite efectivamente conectados a n8n.
- Para una propiedad en venta y alquiler, el presupuesto de alquiler se compara
  con el precio de alquiler. No se convierte moneda ni se suman expensas.
- Exclusión de propiedades ya rechazadas o mostradas cuando pide otras opciones.
- Nueva tool `identificar_propiedad`: dirección, título, ID/slug o link oficial.
  Distingue identificada, ambigua y no identificada. No confunde 660 con 6600 ni
  cambia una altura incorrecta por la de otra propiedad sin aclaración.
- El contexto incluye tipos válidos y ubicaciones reales del inventario del tenant.
- Imágenes: extracción de texto visible y salida explícita si no pudo leerse,
  evitando el mensaje `undefined`. No identifica una propiedad solo por la fachada.
- Resumen: instrucciones para conservar descartes con slugs y correcciones;
  incorpora mensajes salientes del turno para conservar referencias ofrecidas.

Se mantienen las reglas y avisos de derivación por visita, venta, pedido humano,
consulta trabada y propiedad no identificada. Una publicación externa identificada
se atiende normalmente. La intervención desde WhatsApp Business, incluido el aviso
automático acordado, sigue silenciando a Sofía.

## 2. Primero: desplegar backend

1. Revisar y guardar los cambios del backend mediante el flujo habitual dev/main.
2. Desplegar la nueva imagen del backend.
3. Confirmar en logs la migración `20260830230000_agent_tenant_site_read`.
   El `docker-entrypoint.sh` actual ejecuta `prisma migrate deploy` usando
   `DATABASE_URL_MIGRATE` antes de iniciar la API. Con ese entrypoint no hace falta
   ejecutar el comando manualmente: comprobar el resultado del despliegue.
4. No actualizar todavía las herramientas n8n si el backend no está listo.

La migración permite que el contexto interno `agent` lea solo su propio tenant
para obtener `config_sitio.url_publica`. Antes esa consulta quedaba oculta por RLS
y podía usarse únicamente el dominio por defecto. No autoriza escritura ni lectura
de otro tenant. No cambia columnas, leads, asignaciones ni conexiones.

En psql de la base correspondiente, verificar sin modificar datos:

```sql
SELECT migration_name, finished_at, rolled_back_at
FROM _prisma_migrations
WHERE migration_name = '20260830230000_agent_tenant_site_read';
```

Debe tener `finished_at` y no `rolled_back_at`.
Si el despliegue no usa el entrypoint del repositorio, ejecutar desde `/app`
en la terminal del contenedor backend (no dentro de psql):

```bash
cd /app
DATABASE_URL="$DATABASE_URL_MIGRATE" ./node_modules/.bin/prisma migrate deploy
```

No usar `migrate dev` en producción ni asignar el rol owner a la API en ejecución.

## 3. Preparar n8n sin reemplazar configuración productiva

1. Exportar el workflow activo de Zernio como respaldo. No compartir su export
   públicamente: puede incluir identificadores y configuración interna.
2. Usar como referencia `n8n/lamelas-agente-zernio.json` de este repositorio.
   Ya está sincronizado. Si se modificó el contrato después, regenerarlo localmente:

   ```bash
   cd /Users/dev0/koi/clients/lamelas-agent
   node agent-contract/sync-zernio-workflow.mjs
   node --test agent-contract/search-tools.test.mjs agent-contract/zernio-handoff.test.mjs
   ```

3. Importar ese JSON en un workflow de referencia que permanezca INACTIVO.
   No activar dos workflows con el mismo webhook ni sustituir el webhook configurado
   en Zernio por el de prueba. No ejecutar una conversación real desde el editor
   del workflow de referencia: también contiene nodos que envían mensajes.
4. En el workflow productivo, copiar solo los campos detallados abajo. Mantener
   credenciales, modelo elegido, URL de entrada, IDs de cuenta y reglas de envío.
   Hacer el cambio en una ventana controlada, sin ejecuciones en curso. Según la
   versión de n8n, guardar/publicar puede ser necesario para actualizar el activo.

No importar el workflow legado `lamelas-agente.json` de Kapso ni regenerarlo para
actualizar Zernio. Tampoco hace falta modificar el workflow de cron.

## 4. Cambios manuales nodo por nodo

### A. `buscar_propiedades`

Mantener el nodo y su credencial Header Auth actual (`X-Api-Key` del backend).
Copiar desde el workflow de referencia la descripción de la tool y TODOS los
Query Parameters, reemplazando la lista anterior, sin duplicar nombres.

GET a `https://api.inmobiliarialyc.com.ar/v1/agent/properties`.
Parámetros del contrato:

| Grupo | Nombres |
|---|---|
| Búsqueda | `q`, `operacion`, `tipo`, `ciudad`, `zona`, `zonas` |
| Precio | `precio_min`, `precio_max`, `moneda` |
| Características | `dormitorios_min`, `dormitorios_max`, `ambientes`, `ambientes_exactos`, `mascotas`, `amoblado` |
| Descartes | `excluir_ids`, `excluir_slugs` |
| Resultado | `sort`, `limit` |

Las expresiones usan `$fromAI` con tipo `string`: el backend valida y convierte
números. Todos son opcionales con default vacío salvo `limit`, cuyo default es
`"5"`. `zonas` y exclusiones se envían como texto separado por comas. No agregar
`estado`, `tenant_id`, `page` ni IDs de conversación como parámetros del modelo.

### B. Nueva tool `identificar_propiedad`

Copiar este nodo del workflow de referencia o crear un HTTP Request Tool:

- Nombre exacto: `identificar_propiedad`.
- GET: `https://api.inmobiliarialyc.com.ar/v1/agent/properties/identify`.
- Generic Credential Type > Header Auth: misma credencial que buscar propiedades.
- Activar envío de Query Parameters; único parámetro `referencia`.
- Copiar descripción y expresión completas del nodo de referencia. Es obligatoria,
  sin default vacío. Ejemplo equivalente:

```javascript
={{ $fromAI('referencia', 'Direccion literal con altura, titulo, slug, UUID o URL de la web oficial. No agregar presupuesto ni cambiar la altura.', 'string') }}
```

Conectar su salida **AI Tool** al puerto **Tool** de `Sofi`, igual que las demás.
No insertarla como nodo secuencial en el camino del webhook. Sofía decide cuándo usarla.

### C. `Sofi`

Copiar **Options > System Message** completo desde el workflow de referencia.
No pegar el Markdown sin resolver los placeholders: la versión del JSON ya tiene
las expresiones correctas para `fecha_hora` y `abrir_conversacion`.

Mantener el User Message que incluye `JSON.stringify($json)` del nodo `contexto`;
así Sofía recibe `catalogo_propiedades`. Mantener `returnIntermediateSteps=true`
para verificar derivaciones exitosas. No cambiar la credencial ni el modelo.

### D. `analizar_imagen`

Copiar solo el campo **Text** (instrucciones de análisis) del nodo de referencia.
Mantener el modelo, credencial OpenAI, entrada base64 y conexión al nodo que
descarga la imagen. Ahora pide texto literal de avisos y distingue ilegible de conocido.

### E. `msg_imagen`

En el campo `texto_media`, reemplazar **Value** con la expresión completa del
nodo de referencia. No cambiar el nombre del campo ni su tipo string.
Esta expresión reconoce varias estructuras de salida y, si no reconoce ninguna,
indica que no se pudo leer la imagen. No concatenar nuevamente `$json.content`.

### F. `Resumen`

Copiar los campos **Text** y **Options > System Message** del nodo de referencia.
El nuevo Text incluye `fin_envio.mensajes`, además del historial y entrada actual.
No cambiar la credencial, el modelo, `limpiar_nulls` ni `guardar_resumen`.

Los descartes se conservan en el campo existente `detalles_importantes`; no hay
una nueva tabla de memoria. Se mantiene la frecuencia actual de resumen.

### G. Nodos que se conservan

`ver_propiedad`, `derivar_a_vendedor`, `normalizar`, `abrir_conversacion`,
`registrar_entrante`, `partir_respuesta`, `ritmo`, `estado_antes_de_enviar`,
`bot_sigue_activo?`, `Send message`, registro de salientes y la cuenta coexistence.

Los avisos de derivación y la protección antes de enviar deben estar ya actualizados
según `aplicar-derivaciones-sofia-2026-08-30.md`. No borrar esas conexiones.

## 5. Publicar y probar en orden

Después de guardar/publicar el workflow actualizado, probar con un contacto
controlado que no esté actualmente tomado por un humano:

1. Consulta general con operación, moneda y tipo. En la ejecución de n8n confirmar
   los query params reales y `meta.filtros_aplicados`. No debe mandar todo el pedido en `q`.
2. Referencia conocida como Muñecas 660: comprobar que utiliza `identificar_propiedad`.
   Si el inventario tiene varias unidades, debe pedir aclaración, no elegir la primera.
3. Referencia aproximada/incorrecta: no debe convertirla automáticamente en otra altura.
4. Rechazar una opción y pedir otra: verificar `excluir_slugs`/`excluir_ids` y que no se repita.
5. Alquiler con mascotas y tope en ARS: verificar filtros, precio de alquiler y tratamiento
   explícito de expensas. No debe ofrecer USD como si fueran pesos.
6. Captura de publicación: comprobar la salida de `analizar_imagen` y `msg_imagen`.
   No debe aparecer `undefined`; si no lee, debe pedir una referencia escrita.
7. Pedir visita/venta/humano: confirmar el aviso acordado, derivación exitosa y silencio posterior.
8. Intervenir desde WhatsApp Business: registrar el mensaje sin ejecutar al agente.

No reenviar en masa conversaciones históricas ni disparar webhooks antiguos para
probar: podrían contactar clientes o generar nuevas derivaciones.

## 6. Límites y reversión

- No incluye búsqueda vectorial, geográfica, navegación de Instagram/Facebook ni
  reconocimiento visual de unidades. Las imágenes pueden leerse incorrectamente;
  siempre se contrastan contra el inventario y, ante duda, se pide aclaración.
- La memoria de descartes sigue dependiendo del historial/resumen y del modelo.
  No es un bloqueo persistente independiente en BD. El backend sí excluye de forma
  determinista los IDs/slugs que recibe.
- Una corrección de presupuesto se conserva en texto y tiene prioridad en el prompt;
  no se cambió la semántica de limpieza de nulls ni de columnas del perfil histórico.
- No cambia los anuncios de ausencia ni la intervención humana de coexistence.
- Si el workflow falla, restaurar los campos/nodos desde el respaldo anterior y
  volver a publicar, manteniendo un único webhook activo. El backend es aditivo y
  puede quedar desplegado con el workflow anterior. No revertir RLS con SQL manual.

## 7. Verificación local

Backend: lint, TypeScript, build y suite completa, incluida búsqueda con dos
tenants y pruebas de RLS de lectura/escritura del tenant. Agente: pruebas de
herramientas, expresiones de imágenes, workflow versionado y derivaciones.
Esto no sustituye la prueba del modelo y las credenciales dentro de tu n8n activo.
