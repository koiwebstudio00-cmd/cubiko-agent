import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { MockLanguageModelV4, MockTranscriptionModelV4 } from "ai/test";
import { createLectorDeAdjuntos, describir } from "./adjuntos.mjs";
import { createAgentService } from "./service.mjs";

test("la lectura queda marcada y no copia datos de documentación personal", () => {
  assert.equal(describir('```json\n{"clase":"captura_red_social","red_social":"Instagram","descripcion":"Aviso de una casa.","referencias":["El Tala 865","USD 90.000"]}\n```'),
    "[Imagen, sin verificar] Captura de red social (Instagram). Aviso de una casa. Se lee: El Tala 865 · USD 90.000");
  assert.equal(describir('{"clase":"recibo_sueldo","descripcion":"Recibo de sueldo de un mes","referencias":["Ana Pérez 20-12345678-9"]}', "Archivo"),
    "[Archivo, sin verificar] Recibo de sueldo. Recibo de sueldo de un mes.");
  for (const nada of ['{"clase":"no_legible"}', "no es un json", "null"]) assert.equal(describir(nada), null);
});

test("manda el audio y la imagen al modelo que corresponde", async () => {
  let pedido;
  const lector = createLectorDeAdjuntos({
    modeloAudio: () => new MockTranscriptionModelV4({ doGenerate: async () => ({ text: "Busco una casa con patio", segments: [], warnings: [],
      response: { timestamp: new Date(), modelId: "audio" } }) }),
    modeloLectura: () => new MockLanguageModelV4({ doGenerate: async (opciones) => { pedido = opciones;
      return { content: [{ type: "text", text: '{"clase":"desperfecto","descripcion":"Una pérdida bajo la pileta","referencias":[]}' }],
        finishReason: { unified: "stop", raw: "stop" }, usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } }, warnings: [] }; } })
  });
  // Encabezado OGG: el SDK reconoce el formato por los bytes.
  assert.equal(await lector(Buffer.from("OggS0000"), "audio/ogg"), "[Audio] Busco una casa con patio");
  assert.equal(await lector(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), "image/jpeg"), "[Imagen, sin verificar] Foto de un desperfecto. Una pérdida bajo la pileta.");
  assert.match(JSON.stringify(pedido.prompt), /image\/jpeg/);
  assert.match(await lector(Buffer.from("%PDF-1.7"), "application/pdf"), /^\[Archivo, sin verificar\]/);
  assert.match(JSON.stringify(pedido.prompt), /application\/pdf/);
  assert.match(await lector(Buffer.from("Busco casa con patio"), "text/plain"), /^\[Archivo, sin verificar\]/);
  assert.match(JSON.stringify(pedido.prompt), /Busco casa con patio/);
});

test("el servicio exige credencial y formato, y no rompe si la lectura falla", async (t) => {
  const secret = "s".repeat(32);
  const tenant = "11111111-1111-4111-8111-111111111111";
  const cuerpo = Buffer.from(JSON.stringify({ aud: "ubikka-agent", sub: tenant, exp: Math.floor(Date.now() / 1000) + 60 })).toString("base64url");
  const token = `${cuerpo}.${createHmac("sha256", secret).update(cuerpo).digest("base64url")}`;
  let leer = async (datos, mime) => `${mime}:${datos.length}`;
  const server = createAgentService({ secret, backendApiUrl: "http://backend.test", leerAdjunto: (...a) => leer(...a) });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const pedir = (headers) => fetch(`http://127.0.0.1:${server.address().port}/adjunto`, { method: "POST", headers, body: Buffer.alloc(2_000_000) });
  assert.equal((await pedir({ "Content-Type": "audio/ogg" })).status, 401);
  assert.equal((await pedir({ "Content-Type": "application/zip", "X-Agent-Service-Token": token })).status, 415);
  const ok = await pedir({ "Content-Type": "audio/ogg; codecs=opus", "X-Agent-Service-Token": token });
  assert.deepEqual(await ok.json(), { texto: "audio/ogg:2000000", uso: [] });
  leer = async () => { throw new Error("sin modelo"); };
  assert.equal((await pedir({ "Content-Type": "audio/ogg", "X-Agent-Service-Token": token })).status, 503);
});
