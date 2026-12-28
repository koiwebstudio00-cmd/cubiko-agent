import assert from "node:assert/strict";
import test from "node:test";
import { CASOS, evaluarCaso } from "./evaluar.mjs";

// Con un modelo simulado se prueba el evaluador; la calidad se mide con el real.
const caso = (nombre) => CASOS.find((c) => c.caso === nombre);
const conAgente = (accion) => ({ agentFactory: ({ tools }) => ({ generate: async () => {
  await tools.registrar_ficha.execute({ cambios: [], reacciones: [] });
  return { text: await accion(tools) };
} }) });

test("el evaluador distingue una buena atención de una mala", async () => {
  const bien = await evaluarCaso(caso("visita"), conAgente(async (t) => { await t.derivar_a_vendedor.execute({ motivo: "visita" }); return ""; }));
  assert.deepEqual(bien.fallas, []);
  const mal = await evaluarCaso(caso("visita"), conAgente(async () => "Te puedo ofrecer otra casa."));
  assert.match(mal.fallas.join(), /esperaba visita/);
  const reclamo = await evaluarCaso(caso("reclamo"), conAgente(async (t) => {
    await t.registrar_pedido_alquiler.execute({ tipo: "reparacion", titulo: "Termotanque roto", detalle: "Sin agua caliente", contrato_id: null, nombre: null, direccion: null });
    return "Listo, ya quedó anotado."; }));
  assert.deepEqual(reclamo.fallas, []);
});

test("el catálogo de prueba respeta el tope y lo ya enviado", async () => {
  const otra = await evaluarCaso(caso("otras-opciones"), conAgente(async (t) =>
    (await t.buscar_propiedades.execute({ operacion: "alquiler", tipo: "casa" })).data.map((p) => p.link_publico).join("\n")));
  assert.deepEqual(otra.fallas, []);
  const tope = await evaluarCaso(caso("busqueda-con-tope"), conAgente(async (t) =>
    (await t.buscar_propiedades.execute({ operacion: "alquiler", tipo: "departamento", dormitorios_min: 2, dormitorios_max: 2, precio_max: 900000, moneda: "ARS" })).data.map((p) => p.link_publico).join("\n")));
  assert.deepEqual(tope.fallas, []);
});
