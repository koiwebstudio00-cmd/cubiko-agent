# Plan de implementación — seguimiento de leads por WhatsApp

**Fecha:** 2026-09-14  
**Estado:** implementado y verificado localmente

## Objetivo

Cuando Sofía responde y el lead no vuelve a escribir, enviar dos seguimientos
automáticos separados por dos horas. Dos horas después del segundo, clasificar
el lead como `fantasma`, apagar a Sofía y asignarlo definitivamente a un
vendedor. El reloj corre en tiempo real, sin pausarse fuera del horario laboral.

## Secuencia

1. La respuesta normal de Sofía programa el primer seguimiento a `+2 h`.
2. Si el lead no respondió, se envía el mensaje configurable 1 y se programa
   el segundo a `+2 h` desde el envío exitoso.
3. Si todavía no respondió, se envía el mensaje configurable 2 y se programa
   la finalización a `+2 h` desde el envío exitoso.
4. Sin respuesta, el backend marca `clasificacion=fantasma`, elige un vendedor
   activo por el reparto actual, pasa la conversación a `esperando_humano` y
   crea un handoff no reasignable.

Cualquier mensaje nuevo del lead cancela la etapa pendiente. Si una persona
marca el lead como fantasma desde el panel, también cancela el seguimiento y
pasa la conversación a `humano`, pero conserva el responsable actual y no crea
una asignación.

## Decisiones técnicas

- El estado vive en `conversations`: paso, vencimiento, claim y último mensaje
  del lead.
- Los dos textos configurables viven en `tenants`; el intervalo inicial queda
  fijo en 120 minutos.
- El interruptor global `agente_activo` también vive en `tenants` y es
  independiente de `seguimiento_activo`. Al apagarlo, `bot_activo=false` para
  todas las conversaciones y se cancelan los vencimientos pendientes.
- Un worker interno del backend reclama vencidos atómicamente y envía por
  Zernio fuera de la transacción.
- Los mensajes se registran con `meta.automatic_followup=true` y
  `meta.followup_step`.
- Los handoffs automáticos por falta de respuesta llevan
  `reasignable=false`; el cron actual solo procesa los reasignables.
- `guardarResumen()` no persiste una clasificación automática `fantasma` antes
  de completar la secuencia. La clasificación manual sigue permitida.
- Si no hay vendedor disponible, la finalización no se confirma: conserva a
  Sofía y reintenta después, sin dejar el lead varado.
- Si una caída prolongada deja la conversación fuera de la ventana de 24 horas
  desde el último mensaje del lead, no se mandan seguimientos atrasados y se
  avanza a la finalización.

## Orden de entrega

1. Sacar SMTP de las transacciones de handoff.
2. Migración, modelo y contrato API.
3. Programación/cancelación al registrar mensajes.
4. Worker, envío y finalización idempotente.
5. Configuración administrativa en el panel.
6. Tests unitarios, de integración, RLS y concurrencia; verificación real con
   una cuenta controlada.

## Criterios de aceptación

- Ningún seguimiento sale antes de dos horas desde el mensaje anterior de
  Sofía.
- Una respuesta del lead impide el próximo envío y la clasificación automática.
- Cada etapa se ejecuta una sola vez aunque se solapen pasadas del worker.
- Tras seis horas sin respuesta, el lead queda fantasma, asignado y con Sofía
  apagada.
- Ese handoff no entra en la reasignación por timeout.
- Marcar fantasma manualmente apaga a Sofía y cancela seguimientos, sin repartir
  el lead.
- Solo un admin puede editar los textos y la configuración de seguimiento de su
  tenant.
- Los fallos de Zernio no adelantan el estado ni pierden la posibilidad de
  reintentar.
- Apagar globalmente a Sofía detiene respuestas y seguimientos sin convertir
  conversaciones `bot` en conversaciones humanas ni borrar su historial.
