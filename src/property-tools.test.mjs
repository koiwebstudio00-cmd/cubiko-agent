import assert from "node:assert/strict";
import test from "node:test";
import { createPropertyTools } from "./property-tools.mjs";
import { createBackendClient } from "./turn.mjs";

test("la búsqueda usa sólo filtros confirmados y reduce los datos para el modelo", async () => {
  let query;
  const tools = createPropertyTools({ searchProperties: async (filters) => {
    query = filters;
    return { data: [{ id: "1", slug: "casa-1", titulo: "Casa", precio_consulta: 100,
      moneda_consulta: "USD", notas: "Dato privado", estado: "disponible" }],
      meta: { total: 1, advertencias: [] } };
  } });
  const missingCurrency = await tools.buscar_propiedades.execute({ precio_max: 200 });
  assert.match(missingCurrency.error, /moneda/);
  assert.equal(query, undefined);
  const result = await tools.buscar_propiedades.execute({ operacion: "venta", precio_max: 200, moneda: "USD" });
  assert.equal(query.limit, "5");
  assert.equal(result.data[0].precio, 100);
  assert.equal("notas" in result.data[0], false);
});

test("conserva presupuesto, mascotas y expensas del catálogo sin completar datos ausentes",async()=>{
 const tools=createPropertyTools({searchProperties:async params=>{
  assert.equal(params.mascotas,"se_permiten");
  assert.equal(params.precio_max,400000);
  return {data:[{slug:"p04",mascotas:"se_permiten",expensas:"ARS 32000",link_publico:"https://demo.test/s/a/propiedades/p04"}],meta:{total:1}};
 }});
 const result=await tools.buscar_propiedades.execute({mascotas:"se_permiten",moneda:"ARS",precio_max:400000});
 assert.equal(result.data[0].expensas,"ARS 32000");
 assert.equal(result.data[0].precio,undefined);
});
test("identificación y detalle usan únicamente endpoints del backend con la key del tenant", async () => {
  const urls = [];
  const backend = createBackendClient({ apiBaseUrl: "https://api.ubikka.test", apiKey: "key-a",
    fetchImpl: async (url, options) => { urls.push([String(url), options.headers["X-Api-Key"]]);
      return { ok: true, json: async () => ({ resultado: "no_identificada" }) }; } });
  const tools = createPropertyTools(backend);
  await tools.identificar_propiedad.execute({ referencia: "Calle 123" });
  await tools.ver_propiedad.execute({ idOrSlug: "casa-1" });
  assert.deepEqual(urls, [
    ["https://api.ubikka.test/v1/agent/properties/identify?referencia=Calle+123&direccion_estricta=true", "key-a"],
    ["https://api.ubikka.test/v1/agent/properties/casa-1", "key-a"]
  ]);
});

const url = (slug) => `https://demo.test/s/a/propiedades/${slug}`;
const casa = (slug, precio_consulta) => ({ id: slug, slug, titulo: slug, operacion: "venta", tipo: "casa", estado: "disponible",
  precio_consulta, moneda_consulta: "USD", link_publico: url(slug) });

test("aplica el tope, la zona y lo ya visto aunque el modelo no lo pida", async () => {
  const consultas = [], pasos = [];
  const turno = { ficha: { operacion: "comprar" }, tope: { max: 90000, moneda: "USD" }, criterios: { zona: "norte", sin_mascotas: true },
    enviados: ["casa-1"], descartados: ["casa-2"] };
  const tools = createPropertyTools({
    searchProperties: async (q) => { consultas.push(q); return { data: [casa("casa-3", 80000)], meta: { total: 1 }, alternativas_mas_dormitorios: [{ ...casa("casa-4", 95000), diferencias: ["1 dormitorio más"] }] }; },
    similarProperties: async (id, q) => { consultas.push({ id, ...q }); return { data: [], meta: { total: 0, referencia: {} } }; }
  }, "hilo", { turno, registrar: (p) => pasos.push(p) });

  const salida = await tools.buscar_propiedades.execute({ operacion: "venta", tipo: "casa", zonas: ["Barrio Sur"], mascotas: "no_se_permiten", precio_max: 120000, moneda: "USD" });
  assert.deepEqual([consultas[0].precio_max, consultas[0].moneda, consultas[0].zonas, consultas[0].mascotas, consultas[0].excluir_slugs],
    [90000, "USD", "Barrio Norte,Zona Norte", undefined, "casa-2,casa-1"]);
  assert.deepEqual(salida.ya_vistas_omitidas, ["casa-2", "casa-1"]);
  assert.deepEqual(salida.alternativas_mas_dormitorios[0].diferencias, ["1 dormitorio más"]);
  assert.deepEqual(pasos[0].propiedades.map((p) => [p.slug, p.precio, p.moneda]), [["casa-3", 80000, "USD"], ["casa-4", 95000, "USD"]]);

  // El tope de compra no limita una búsqueda de alquiler del mismo lead.
  await tools.buscar_propiedades.execute({ operacion: "alquiler", tipo: "local_comercial" });
  assert.equal(consultas[1].precio_max, undefined);
  await tools.buscar_similares.execute({ idOrSlug: "casa-1" });
  assert.deepEqual([consultas[2].id, consultas[2].precio_max, consultas[2].moneda, consultas[2].conversacion_id], ["casa-1", 90000, "USD", "hilo"]);

  turno.reenvio_solicitado = true;
  await tools.buscar_propiedades.execute({ operacion: "venta", tipo: "casa" });
  assert.equal(consultas[3].excluir_slugs, undefined);
});

test("un importe sin escala no llega como filtro y una falla queda registrada", async () => {
  const pasos = [];
  let consulta;
  const turno = { ficha: {}, tope: null, criterios: { importe_pendiente: { valor: 185, moneda: null } }, enviados: [], descartados: [] };
  const tools = createPropertyTools({ searchProperties: async (q) => { consulta = q; return { data: [], meta: { total: 0 } }; },
    getProperty: async () => { throw new Error("sin conexión"); } }, undefined, { turno, registrar: (p) => pasos.push(p) });
  await tools.buscar_propiedades.execute({ operacion: "venta", tipo: "casa", precio_max: 185, moneda: "USD" });
  assert.equal(consulta.precio_max, undefined);
  await assert.rejects(tools.ver_propiedad.execute({ idOrSlug: "casa-1" }), /sin conexión/);
  assert.equal(pasos.at(-1).fallo, true);
});

test("los requisitos para alquilar llegan desde cada propiedad", async () => {
  const alquiler = { ...casa("casa-9", 500000), operacion: "alquiler", garantia: "recibo_sueldo", deposito: "un_mes", requisitos: "Sin mascotas grandes", plazo_contrato: "meses_24" };
  const tools = createPropertyTools({ searchProperties: async () => ({ data: [alquiler, casa("casa-10", 1)], meta: { total: 2 } }) });
  const { data } = await tools.buscar_propiedades.execute({ operacion: "alquiler", tipo: "casa" });
  assert.deepEqual([data[0].garantia, data[0].deposito, data[0].requisitos, data[0].plazo], ["recibo_sueldo", "un_mes", "Sin mascotas grandes", "meses_24"]);
  assert.equal("garantia" in data[1], false);
});
