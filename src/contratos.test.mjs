import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { createLectorDeContratos } from "./contratos.mjs";
import { createAgentService } from "./service.mjs";

const lectura = { es_contrato: true, propiedad: { direccion: "San Martín 1250", unidad: "3 B", localidad: "San Miguel de Tucumán", barrio: null, tipo: "departamento" },
  personas: [{ rol: "propietario", nombre: "Laura Gómez", dni: "20111222", cuit: null, telefono: null, email: null, porcentaje: null, representa: null }],
  inicio: "2026-03-01", fin: "2028-02-29", alquiler: { importe: 420000, moneda: "ARS" }, primer_mes: null, vencimiento_dia: 10,
  deposito: { importe: null, moneda: null }, actualizacion: { metodo: "ICL", frecuencia_meses: 4, porcentaje: null, primer_ajuste: "2026-07" }, adendas: [], avisos: [] };
const modelo = (texto, ver = () => {}) => () => new MockLanguageModelV4({ modelId: "gpt-contrato", doGenerate: async (opciones) => { ver(opciones);
  return { content: [{ type: "text", text: texto }], finishReason: { unified: "stop", raw: "stop" }, usage: { inputTokens: { total: 9000 }, outputTokens: { total: 700 } }, warnings: [] }; } });

test("manda el PDF entero, pide un formato fijo y devuelve los datos", async () => {
  let pedido; const usos = [];
  const leer = createLectorDeContratos({ modelo: modelo(JSON.stringify(lectura), (o) => { pedido = o; }) });
  assert.deepEqual(await leer(Buffer.from("%PDF-1.7 contrato"), (...u) => usos.push(u)), lectura);
  assert.equal(pedido.responseFormat.type, "json");
  assert.ok(pedido.responseFormat.schema.properties.actualizacion);
  assert.match(JSON.stringify(pedido.prompt), /application\/pdf/);
  assert.equal(pedido.providerOptions.openai.store, false);
  assert.equal(usos[0][0], "gpt-contrato");
  assert.equal(usos[0][1].inputTokens, 9000);
});

test("el servicio informa el consumo aunque la respuesta no sirva", async (t) => {
  const secret = "s".repeat(32), tenant = "11111111-1111-4111-8111-111111111111";
  const cuerpo = Buffer.from(JSON.stringify({ aud: "ubikka-agent", sub: tenant, exp: Math.floor(Date.now() / 1000) + 60 })).toString("base64url");
  const token = `${cuerpo}.${createHmac("sha256", secret).update(cuerpo).digest("base64url")}`;
  let respuesta = JSON.stringify(lectura), falla;
  const server = createAgentService({ secret, backendApiUrl: "http://backend.test",
    leerContrato: (...a) => { if (falla) throw falla; return createLectorDeContratos({ modelo: modelo(respuesta) })(...a); } });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const pedir = (headers) => fetch(`http://127.0.0.1:${server.address().port}/contrato`, { method: "POST", headers, body: "%PDF-1.7" });
  assert.equal((await pedir({ "Content-Type": "application/pdf" })).status, 401);
  assert.equal((await pedir({ "Content-Type": "image/png", "X-Agent-Service-Token": token })).status, 415);
  const uso = [{ modelo: "gpt-contrato", entrada: 9000, salida: 700 }];
  const ok = await pedir({ "Content-Type": "application/pdf", "X-Agent-Service-Token": token });
  assert.deepEqual([ok.status, await ok.json()], [200, { lectura, uso }]);
  respuesta = "No puedo leerlo";
  const mal = await pedir({ "Content-Type": "application/pdf", "X-Agent-Service-Token": token });
  assert.deepEqual([mal.status, await mal.json()], [503, { uso }]);
  // Sin clave, sin crédito o con el proveedor caído se avisa aparte: el archivo no tiene la culpa.
  for (const [statusCode, data, esperado, motivo] of [[401, undefined, 502, "401"], [429, { error: { code: "insufficient_quota" } }, 502, "insufficient_quota"],
    [undefined, undefined, 502, "sin_conexion"], [400, undefined, 503, undefined]]) {
    falla = new APICallError({ message: "x", url: "http://proveedor.test", requestBodyValues: {}, statusCode, data, isRetryable: false });
    const res = await pedir({ "Content-Type": "application/pdf", "X-Agent-Service-Token": token });
    assert.deepEqual([res.status, (await res.json()).motivo], [esperado, motivo]);
  }
});
