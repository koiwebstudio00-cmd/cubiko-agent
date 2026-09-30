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

test("identificación y detalle usan únicamente endpoints del backend con la key del tenant", async () => {
  const urls = [];
  const backend = createBackendClient({ apiBaseUrl: "https://api.ubikka.test", apiKey: "key-a",
    fetchImpl: async (url, options) => { urls.push([String(url), options.headers["X-Api-Key"]]);
      return { ok: true, json: async () => ({ resultado: "no_identificada" }) }; } });
  const tools = createPropertyTools(backend);
  await tools.identificar_propiedad.execute({ referencia: "Calle 123" });
  await tools.ver_propiedad.execute({ idOrSlug: "casa-1" });
  assert.deepEqual(urls, [
    ["https://api.ubikka.test/v1/agent/properties/identify?referencia=Calle+123", "key-a"],
    ["https://api.ubikka.test/v1/agent/properties/casa-1", "key-a"]
  ]);
});
