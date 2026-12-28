import assert from "node:assert/strict";
import test from "node:test";
import { MockLanguageModelV4 } from "ai/test";
import { createFichaTool, createBusquedaTool } from "./ficha-tool.mjs";
import { createTextGenerator } from "./generator.mjs";
import { createBackendClient } from "./turn.mjs";

const turno = { turnId: "a".repeat(64), messages: [{ id: "entrada-2", content: "Hasta 95000 USD" }] };
const contexto = { conversation: { bot_activo: true }, mensajes: [],
  ficha: { presupuesto_max: 90000 }, propiedades_compartidas: [{ titulo: "Casa ofrecida antes" }] };
const cambios = [{ campo: "presupuesto_max", valor: 95000, mensaje_proveedor_id: "entrada-2", cita: "Hasta 95000 USD" }];

function respuesta(content, motivo) {
  return { content, finishReason: { unified: motivo, raw: motivo },
    usage: { inputTokens: { total: 20 }, outputTokens: { total: 12 } }, warnings: [] };
}

function herramienta(toolName, input, toolCallId) {
  return respuesta([{ type: "tool-call", toolName, toolCallId, input: JSON.stringify(input) }], "tool-calls");
}

test("el bucle real guarda el cambio con evidencia antes de buscar y conserva las propiedades ya ofrecidas", async () => {
  const modelo = new MockLanguageModelV4({ doGenerate: [
    herramienta("registrar_ficha", { cambios }, "ficha"),
    herramienta("buscar_propiedades", { precio_max: 95000, moneda: "USD" }, "buscar"),
    respuesta([{ type: "text", text: "Puedo buscar otras zonas." }], "stop"),
  ] });
  const peticiones = [];
  const backend = createBackendClient({ apiBaseUrl: "https://crm.test", serviceToken: "token-de-prueba",
    fetchImpl: async (url, opciones) => {
      assert.equal(opciones.headers["X-Agent-Service-Token"], "token-de-prueba");
      peticiones.push(url.pathname);
      if (url.pathname.endsWith("/ficha")) {
        assert.deepEqual(JSON.parse(opciones.body), { turn_id: turno.turnId, cambios });
        return Response.json({ ficha: { presupuesto_max: 95000 } });
      }
      assert.equal(url.searchParams.get("precio_max"), "95000");
      return Response.json({ data: [], meta: { total: 0, advertencias: [] } });
    } });
  const generar = createTextGenerator({ model: "modelo", instructions: "Atendé las consultas.",
    modelFactory: () => modelo, backend });
  const salida = await generar({ context: contexto, turn: turno, conversationId: "chat", live: true });
  assert.deepEqual(salida, ["Puedo buscar otras zonas."]);
  assert.deepEqual(peticiones, ["/v1/agent/conversations/chat/ficha", "/v1/agent/properties"]);
  const [primera, segunda] = modelo.doGenerateCalls;
  assert.deepEqual(primera.toolChoice, { type: "tool", toolName: "registrar_ficha" });
  assert.deepEqual(primera.tools.map(t => t.name), ["registrar_ficha"]);
  assert.match(JSON.stringify(primera.prompt), /Casa ofrecida antes/);
  assert.match(JSON.stringify(primera.prompt), /entrada-2/);
  assert.equal(segunda.tools.some(t => t.name === "registrar_ficha"), false);
});

test("dos extracciones sin evidencia válida impiden una respuesta comercial y una derivación", async () => {
  const modelo = new MockLanguageModelV4({ doGenerate: [
    herramienta("registrar_ficha", { cambios }, "intento1"), herramienta("registrar_ficha", { cambios }, "intento2")
  ] });
  let intentos = 0;
  const generar = createTextGenerator({ model: "modelo", instructions: "Atendé las consultas.",
    modelFactory: () => modelo, backend: { saveFicha: async () => {
      intentos++;
      throw new Error("Cita desconocida");
    } } });
  await assert.rejects(generar({ context: contexto, turn: turno, conversationId: "chat", live: true }), /registrar la ficha/);
  assert.equal(intentos, 2);
});

test("descarta evidencia ambigua, repetida o de otro turno antes de persistir", async () => {
  const backend = { saveFicha: assert.fail, otraBusqueda: assert.fail };
  for (const datos of [turno, { ...turno, messages: [...turno.messages, ...turno.messages] }]) {
    const tool = createFichaTool(backend,"chat",datos,assert.fail);
    await assert.rejects(tool.execute({ cambios: [...cambios,...cambios] }), /mensaje/);
    await assert.rejects(createBusquedaTool(backend,"chat",datos).execute({
      nombre:"Inversión", cambios:[{...cambios[0],mensaje_proveedor_id:"ajeno"}]
    }), /mensaje/);
  }
});

test("un turno fallido se puede repetir con las mismas fuentes sin cambiar el contrato", async () => {
  const llamadas = [];
  let guardadas = 0;
  const backend = { saveFicha: async (...args) => {
    llamadas.push(args);
    if (llamadas.length === 1) throw new Error("Sin conexión");
    return { ficha: { presupuesto_max: 91000 } };
  }};
  const tool = createFichaTool(backend,"chat",turno,()=>guardadas++);
  await assert.rejects(tool.execute({ cambios }), /conexión/);
  assert.equal(guardadas,0);
  assert.equal((await tool.execute({ cambios })).ficha.presupuesto_max,91000);
  assert.deepEqual(llamadas[0], llamadas[1]);
  assert.equal(guardadas,1);
});

test("la vista previa lee la ficha sin activar su escritura", async () => {
  const modelo = new MockLanguageModelV4({ doGenerate: respuesta([{ type: "text", text: "Hola" }], "stop") });
  const generar = createTextGenerator({ model: "modelo", instructions: "Atendé las consultas.",
    modelFactory: () => modelo, backend: {} });
  await generar({ context: contexto, turn: turno, conversationId: "chat", live: false });
  assert.deepEqual(modelo.doGenerateCalls[0].tools.map(t => t.name),
    ["buscar_propiedades", "buscar_similares", "identificar_propiedad", "ver_propiedad"]);
});

test("guarda una reacción con su cita y busca con el hilo verificado aunque el modelo sólo envíe filtros", async () => {
  const cita = "La primera no me sirve por el ruido";
  const reacciones = [{ tipo: "descarte", mensaje_proveedor_id: "entrada-3", cita, referencia: "primera", motivo: "por el ruido" }];
  const modelo = new MockLanguageModelV4({ doGenerate: [
    herramienta("registrar_ficha", { cambios: [], reacciones }, "reaccion"),
    herramienta("buscar_propiedades", { tipo: "casa" }, "catalogo"),
    respuesta([{ type: "text", text: "Puedo mostrarte otra casa." }], "stop")
  ] });
  const backend = createBackendClient({ apiBaseUrl: "https://crm.test", serviceToken: "prueba",
    fetchImpl: async (url, opciones) => {
      if (url.pathname.endsWith("/ficha")) {
        assert.deepEqual(JSON.parse(opciones.body), { turn_id: turno.turnId, cambios: [], reacciones });
        return Response.json({ ficha: {}, aclarar_referencias: [] });
      }
      assert.equal(url.searchParams.get("conversacion_id"), "hilo-del-lead");
      return Response.json({ data: [], meta: { total: 0, advertencias: [] } });
    } });
  const generar = createTextGenerator({ model: "modelo", instructions: "Atendé las consultas.", backend, modelFactory: () => modelo });
  const salida = await generar({ context: { ...contexto, reacciones_propiedades: [] },
    turn: { turnId: turno.turnId, messages: [{ id: "entrada-3", content: cita }] },
    conversationId: "hilo-del-lead", live: true });
  assert.deepEqual(salida, ["Puedo mostrarte otra casa."]);
  assert.equal(modelo.doGenerateCalls.length, 3);
});
