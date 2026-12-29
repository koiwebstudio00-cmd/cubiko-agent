import assert from "node:assert/strict";
import test from "node:test";
import { createTextGenerator } from "./generator.mjs";

test("usa modelo e instrucciones configurados y contexto del tenant", async () => {
  let call;
  const generate = createTextGenerator({ model: "gpt-5.4-mini", instructions: "Sos el asistente de Inmobiliaria Ejemplo.",
    generateTextImpl: async (args) => { call = args; return { text: "  Hola, ¿en qué puedo ayudarte?  " }; } });
  const result = await generate({ context: { conversation: { bot_activo: true }, resumen: { intencion: "alquiler" },
    mensajes: [{ rol: "lead", contenido: "Hola" }] } });
  assert.deepEqual(result, ["Hola, ¿en qué puedo ayudarte?"]);
  assert.equal(call.model.provider, "openai.responses");
  assert.equal(call.model.modelId, "gpt-5.4-mini");
  assert.deepEqual(call.providerOptions, { openai: { store: false } });
  assert.match(call.instructions, /Inmobiliaria Ejemplo/);
  assert.match(call.prompt, /"Hola"/);
  assert.match(call.prompt, /alquiler/);
});

test("distingue la ficha en pantalla de una preferencia confirmada",async()=>{
 let prompt;
 const generate=createTextGenerator({model:"gpt-5.4-mini",instructions:"Atendé la consulta.",
   generateTextImpl:async(args)=>{prompt=args.prompt;return {text:"Lo verifico."};}});
 await generate({context:{conversation:{bot_activo:true},contexto_web:{propiedad:"p04",op:"alquiler"},mensajes:[]}});
 assert.match(prompt,/p04/);assert.match(prompt,/ver_propiedad/);
 assert.match(prompt,/No guardes filtros de pantalla sin confirmación/);
});
test("atiende sin configuración propia, rechaza un modelo inválido y una respuesta vacía", async () => {
  let call;
  const base = createTextGenerator({ inmobiliaria: "Ejemplo Propiedades",
    generateTextImpl: async (args) => { call = args; return { text: "Hola" }; } });
  assert.deepEqual(await base({ context: { conversation: { bot_activo: true }, mensajes: [] } }), ["Hola"]);
  assert.match(call.instructions, /Sos Martina, asistente virtual de Ejemplo Propiedades/);
  assert.throws(() => createTextGenerator({ model: "openai/gpt-5.4-mini" }), /inválido/);
  const generate = createTextGenerator({ model: "gpt-5.4-mini", instructions: "Instrucciones",
    generateTextImpl: async () => ({ text: " " }) });
  await assert.rejects(generate({ context: { conversation: { bot_activo: true }, mensajes: [] } }), /no devolvió texto/);
});

test("con backend usa un agente con herramientas de lectura acotadas", async () => {
  let options;
  const generate = createTextGenerator({ model: "gpt-5.4-mini", instructions: "Atendé a la inmobiliaria.",
    backend: { searchProperties: async () => ({ data: [], meta: { total: 0, advertencias: [] } }) },
    agentFactory: (input) => { options = input; return { generate: async () => ({ text: "Te ayudo." }) }; } });
  const result = await generate({ context: { conversation: { bot_activo: true }, mensajes: [] } });
  assert.deepEqual(result, ["Te ayudo."]);
  assert.deepEqual(Object.keys(options.tools), ["buscar_propiedades", "buscar_similares", "identificar_propiedad", "ver_propiedad"]);
  assert.equal(options.model.provider, "openai.responses");
  assert.equal(options.model.modelId, "gpt-5.4-mini");
  assert.deepEqual(options.providerOptions, { openai: { store: false } });
});
