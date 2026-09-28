import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSummary, SUMMARY_NORMALIZER_CODE } from "./summary-tools.mjs";
import { readFileSync } from "node:fs";

test("summary normalizer caps and deduplicates every bounded array", () => {
  const result = normalizeSummary({
    detalles_importantes: [
      ...Array.from({ length: 21 }, (_, index) => `Detalle ${index + 1}`),
      " detalle 1 "
    ],
    propiedades_interes: Array.from({ length: 12 }, (_, index) => `Propiedad ${index + 1}`),
    perfil: {
      tipo_propiedad: ["casa", "departamento", "duplex", "oficina", "terreno", "galpon"],
      zonas: Array.from({ length: 12 }, (_, index) => `Zona ${index + 1}`)
    }
  });

  assert.equal(result.detalles_importantes.length, 20);
  assert.equal(result.propiedades_interes.length, 10);
  assert.equal(result.perfil.tipo_propiedad.length, 5);
  assert.equal(result.perfil.zonas.length, 10);
  assert.equal(new Set(result.detalles_importantes.map((item) => item.toLowerCase())).size, 20);
});

test("summary normalizer removes nulls, trims text and enforces string limits", () => {
  const result = normalizeSummary({
    nombre: `  ${"a".repeat(220)}  `,
    presupuesto: null,
    detalles_importantes: ["", null, "x".repeat(350)],
    perfil: { ciudad: ` ${"T".repeat(140)} `, zonas: [] }
  });

  assert.equal(result.nombre.length, 200);
  assert.equal(result.detalles_importantes[0].length, 300);
  assert.equal(result.perfil.ciudad.length, 120);
  assert.ok(!("presupuesto" in result));
  assert.ok(!("zonas" in result.perfil));
});

test("summary normalizer accepts fenced JSON and rejects invalid output", () => {
  assert.deepEqual(normalizeSummary('```json\n{"nombre":" Ana "}\n```'), { nombre: "Ana" });
  assert.equal(normalizeSummary("esto no es JSON"), null);

  const execute = new Function("$json", SUMMARY_NORMALIZER_CODE);
  assert.deepEqual(execute({ output: { detalles_importantes: Array(21).fill("repetido") } }), [
    { json: { resumen: { detalles_importantes: ["repetido"] } } }
  ]);
});

test("summary JSON Schema exposes the same hard limits as the backend", () => {
  const contract = JSON.parse(readFileSync(new URL("./resumen.schema.json", import.meta.url))).schema;
  assert.equal(contract.properties.detalles_importantes.maxItems, 20);
  assert.equal(contract.properties.detalles_importantes.items.maxLength, 300);
  assert.equal(contract.properties.propiedades_interes.maxItems, 10);
  assert.equal(contract.properties.perfil.properties.tipo_propiedad.maxItems, 5);
  assert.equal(contract.properties.perfil.properties.zonas.maxItems, 10);
});
