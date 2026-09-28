#!/usr/bin/env node
// Chequeos estructurales de los workflows generados. No reemplaza a probarlos
// en n8n, pero atrapa lo que rompe silencioso al importar: nodos huérfanos,
// conexiones a nodos que no existen, expresiones mal armadas.
//
//   node verificar-n8n.mjs
//
// Cada chequeo está acá porque algo se rompió así de verdad. El de expresiones
// desbalanceadas, por ejemplo, salió de un `jsonBody` que quedó con el `}}` de
// cierre pero sin el `{{` de apertura: n8n lo importa contento y el error
// aparece recién cuando el modelo llama a la tool.

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "n8n");

let fallos = 0;
const err = (m) => (console.log("  ✗ " + m), fallos++);

for (const archivo of readdirSync(DIR).filter((f) => f.endsWith(".json")).sort()) {
  const wf = JSON.parse(readFileSync(join(DIR, archivo), "utf8"));
  const antes = fallos;
  console.log(`\n${archivo} — ${wf.nodes.length} nodos`);

  const nombres = new Set(wf.nodes.map((n) => n.name));
  if (nombres.size !== wf.nodes.length) err("hay nombres de nodo duplicados");
  if (new Set(wf.nodes.map((n) => n.id)).size !== wf.nodes.length) err("hay ids duplicados");

  for (const [origen, salidas] of Object.entries(wf.connections)) {
    if (!nombres.has(origen)) err(`conexión desde un nodo inexistente: ${origen}`);
    for (const ramas of Object.values(salidas))
      for (const rama of ramas)
        for (const c of rama)
          if (!nombres.has(c.node)) err(`${origen} → nodo inexistente: ${c.node}`);
  }

  const destinos = new Set();
  for (const salidas of Object.values(wf.connections))
    for (const ramas of Object.values(salidas))
      for (const rama of ramas) for (const c of rama) destinos.add(c.node);
  for (const nd of wf.nodes) {
    const esEntrada = /trigger|webhook$/i.test(nd.type);
    const esSubnodo = /lmChat|Tool$/.test(nd.type);
    if (!esEntrada && !esSubnodo && !destinos.has(nd.name)) err(`nodo huérfano: ${nd.name}`);
  }

  const crudo = JSON.stringify(wf);
  for (const m of crudo.matchAll(/\$\('([^']+)'\)/g))
    if (!nombres.has(m[1])) err(`una expresión referencia un nodo inexistente: $('${m[1]}')`);

  const revisar = (v, ruta) => {
    if (typeof v === "string") {
      const abre = (v.match(/\{\{/g) ?? []).length;
      const cierra = (v.match(/\}\}/g) ?? []).length;
      if (abre && !v.startsWith("=")) err(`expresión sin "=" adelante en ${ruta}`);
      if (cierra && !abre) err(`cierre "}}" sin apertura "{{" en ${ruta}: ${v.slice(0, 70)}`);
      if (abre > cierra) err(`apertura "{{" sin cierre en ${ruta}: ${v.slice(0, 70)}`);
    } else if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) revisar(x, `${ruta}.${k}`);
    }
  };
  for (const nd of wf.nodes) revisar(nd.parameters, nd.name);

  for (const nd of wf.nodes.filter((n) => n.type.endsWith("langchain.agent"))) {
    const conModelo = Object.values(wf.connections).some((s) =>
      (s.ai_languageModel ?? []).some((r) => r.some((c) => c.node === nd.name))
    );
    if (!conModelo) err(`el agente "${nd.name}" no tiene modelo conectado`);
  }

  // El prompt tiene que haber quedado embebido de verdad, no vacío.
  for (const nd of wf.nodes.filter((n) => n.name === "Sofi")) {
    const sm = nd.parameters?.options?.systemMessage ?? "";
    if (sm.length < 5000) err(`el system prompt de "${nd.name}" quedó corto (${sm.length} caracteres)`);
    if (/\{\{[A-Z_]+\}\}/.test(sm)) err(`quedó un placeholder sin resolver en el prompt de "${nd.name}"`);
  }

  if (fallos === antes) console.log("  ✓ estructura OK");
}

console.log(fallos === 0 ? "\nTodo OK" : `\n${fallos} problema(s)`);
process.exit(fallos === 0 ? 0 : 1);
