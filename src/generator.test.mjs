import assert from "node:assert/strict";
import test from "node:test";
import { createTextGenerator } from "./generator.mjs";

test("usa modelo e instrucciones configurados y contexto del tenant", async () => {
  let call;
  const generate = createTextGenerator({ model: "modelo/de-prueba", instructions: "Sos el asistente de Inmobiliaria Ejemplo.",
    generateTextImpl: async (args) => { call = args; return { text: "  Hola, ¿en qué puedo ayudarte?  " }; } });
  const result = await generate({ context: { conversation: { bot_activo: true }, resumen: { intencion: "alquiler" },
    mensajes: [{ rol: "lead", contenido: "Hola" }] } });
  assert.deepEqual(result, ["Hola, ¿en qué puedo ayudarte?"]);
  assert.equal(call.model, "modelo/de-prueba");
  assert.match(call.instructions, /Inmobiliaria Ejemplo/);
  assert.match(call.prompt, /lead: Hola/);
  assert.match(call.prompt, /alquiler/);
});

test("rechaza configuración global incompleta y respuesta vacía", async () => {
  assert.throws(() => createTextGenerator({ model: "", instructions: "x" }), /obligatorios/);
  const generate = createTextGenerator({ model: "modelo/de-prueba", instructions: "Instrucciones",
    generateTextImpl: async () => ({ text: " " }) });
  await assert.rejects(generate({ context: { conversation: { bot_activo: true }, mensajes: [] } }), /no devolvió texto/);
});
