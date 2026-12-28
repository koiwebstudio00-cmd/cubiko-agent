import assert from "node:assert/strict";
import test from "node:test";
import { modelos, revisarModelos } from "./modelos.mjs";

const responder = (fichas) => { const vistos = []; return { vistos, pedir: async (url) => { const id = url.split("/").at(-1); vistos.push(id);
  const [status, cuerpo] = fichas[id] ?? [200, { id, shutdown_date: null }]; return new Response(JSON.stringify(cuerpo), { status }); } }; };

test("al iniciar avisa qué modelo fue retirado o tiene fecha de apagado", async () => {
  const [martina, contratos, audios] = [modelos.martina(), modelos.contratos(), modelos.audios()];
  const bien = responder({});
  assert.deepEqual(await revisarModelos({ pedir: bien.pedir, clave: "x" }), []);
  assert.deepEqual(bien.vistos, [martina, contratos, audios]);
  const avisos = await revisarModelos({ clave: "x", pedir: responder({ [martina]: [404, { error: { code: "model_not_found" } }], [contratos]: [200, { shutdown_date: "2027-04-01" }], [audios]: [200, { shutdown_date: 1803600000 }] }).pedir });
  assert.match(avisos[0], new RegExp(`${martina} no existe`));
  assert.match(avisos[1], /el 2027-04-01/);
  assert.match(avisos[2], /el 2027-02-26/);
  assert.deepEqual(await revisarModelos({ clave: "x", pedir: responder({ [martina]: [401, { error: { code: "invalid_api_key" } }] }).pedir }), ["OpenAI rechazó OPENAI_API_KEY."]);
  assert.deepEqual(await revisarModelos({ clave: "x", pedir: async () => { throw new Error("red"); } }), ["No se pudo consultar a OpenAI."]);
  assert.deepEqual(await revisarModelos({ clave: "" }), ["Falta OPENAI_API_KEY."]);
});
