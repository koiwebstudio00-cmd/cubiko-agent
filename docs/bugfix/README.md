# docs/bugfix — lamelas-agent (Sofía y n8n)

Registro de bugs y mejoras pendientes **de este repo**: el contrato de Sofía y los
workflows de n8n. Los de la API van en `back-lamelas/docs/bugfix/`, los del panel
en `lamelas/docs/bugfix/` y los del sitio público en `lamelas-web/docs/bugfix/`.

Convención: un archivo por bug con nombre `AAAA-MM-DD-descripcion-corta.md`
(síntoma, causa raíz, solución, verificación, estado). Los items chicos van inline
en "Mejoras pendientes".

## Índice

- [2026-09-27 — La reasignación por timeout no ocurría: el cron de vencidos no estaba publicado](./2026-09-27-cron-vencidos-sin-publicar.md) — **resuelto, en monitoreo**

## Mejoras pendientes

### El workflow de vencidos no notifica (2026-09-27)

`notificar_vendedor` es un `noOp`: el único aviso de una reasignación es el mail
del backend. Detalle en [`../features.md`](../features.md) →
`NOTIF-REASIGNACION-01`.

### El probador web no replica las guardas de Zernio (2026-09-27)

Verificado comparando los dos JSON: las cuatro tools ya están, pero faltan la
guarda de estado posterior a la generación, el resumen periódico y el manejo de
media. Detalle en [`../features.md`](../features.md) → `WF-PARITY-01`.
