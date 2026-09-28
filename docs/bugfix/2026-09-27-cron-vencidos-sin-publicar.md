# La reasignación por timeout no ocurría: el cron de vencidos no estaba publicado

- **Detectado:** 2026-09-20 (reportado por Cacho: "la reasignación no funciona")
- **Estado:** **resuelto 2026-09-27** (workflow activado en n8n) — en monitoreo
- **Repo/servicio afectado:** `lamelas-agent` (workflow de n8n). El código del
  backend no tenía nada que corregir.

## Síntoma

Los leads derivados por Sofía que ningún vendedor tomaba se quedaban asignados al
mismo vendedor para siempre. Nunca pasaban al siguiente del reparto y nadie
recibía aviso.

## Causa raíz

El backend **no tiene cron propio**. `procesarVencidos()`
(`back-lamelas/src/modules/agent/service.ts`) solo corre cuando alguien llama
`POST /v1/agent/handoffs/vencidos`, y quien debe llamarlo cada 5 minutos es el
workflow `n8n/lamelas-agente-vencidos.json`.

Ese workflow estaba versionado en el repo pero **no estaba publicado (activo) en
n8n**. Coincide con la instrucción de `importar-en-n8n.md`, que dice importar los
workflows desactivados: al parecer nunca se activó después de importarlo.

Con el cron parado, los handoffs quedaban en `resultado = 'pendiente'`
indefinidamente: el cronómetro arrancaba pero nadie lo miraba.

## Verificación hecha antes del fix (2026-09-20)

- `origin/main` de `back-lamelas` **sí** tiene `procesarVencidos()` y
  `assignment.repo` → el código de reasignación estaba desplegado.
- La ruta `POST /agent/handoffs/vencidos` exige `requireApiKey("agent:write")` y
  lee el header `x-api-key` (`src/middleware/apiKey.ts`).
- El JSON del workflow apunta a
  `https://api.inmobiliarialyc.com.ar/v1/agent/handoffs/vencidos` con
  `httpHeaderAuth`, schedule cada 5 minutos.

## Solución

Activar el workflow en n8n. Hecho por Cacho el 2026-09-27.

## Qué monitorear (pendiente)

1. Ejecuciones del workflow: cada 5 minutos, `200` con
   `{"revisados": N, "reasignados": [...]}`.
   - `401 "API key requerida"` → la credencial no manda el header como
     `x-api-key`.
   - `403 "falta: agent:write"` → la API key existe pero sin ese scope.
2. Que no queden handoffs pendientes viejos:
   ```sql
   select h.id, h.motivo, h.asignado_at, u.nombre
   from handoffs h join users u on u.id = h.vendedor_id
   where h.resultado = 'pendiente' order by h.asignado_at;
   ```
3. Preguntar a un vendedor si recibió algún mail de reasignación: es la única
   confirmación de punta a punta, porque el nodo `notificar_vendedor` del workflow
   es un `noOp` (ver [`../features.md`](../features.md) →
   `NOTIF-REASIGNACION-01`).

## Riesgo abierto que destapa este fix

Con el cron corriendo, el caso "se agotó la ronda" pasa a ser alcanzable: cuando
todos los vendedores ya tuvieron el lead, el backend cierra el handoff y deja la
conversación sin responsable y sin alerta. Es
`back-lamelas/docs/features.md` → `HANDOFF-EXHAUST-01`, marcado prioritario.

Además, si al activar el workflow había handoffs pendientes acumulados, la primera
pasada los procesa todos de golpe y varios pueden rebotar en cadena hasta quedarse
sin candidatos.

## Lección

Un workflow versionado en el repo **no** es un workflow corriendo. Cuando el
backend delega el reloj a n8n, el estado "activo/inactivo" del workflow es parte
de la configuración de producción y hay que verificarlo explícitamente en cada
deploy. Es el argumento más concreto a favor de
[`../features.md`](../features.md) → `F3-N8N` (Error Trigger y observabilidad).
