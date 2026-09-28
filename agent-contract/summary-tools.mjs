// Normalizacion defensiva del resumen antes de enviarlo al backend.
//
// El modelo recibe estos limites en el prompt y en el JSON Schema, pero sigue
// siendo una entrada no confiable. Este ultimo guard evita que una salida
// demasiado larga haga fallar el PUT /resumen completo.
export function normalizeSummary(input) {
  let raw = input;
  if (typeof raw === "string") {
    const text = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    try {
      raw = JSON.parse(text);
    } catch {
      return null;
    }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;

  const clean = (value) => {
    if (Array.isArray(value)) {
      const array = value.map(clean).filter((item) => item !== undefined);
      return array.length ? array : undefined;
    }
    if (value && typeof value === "object") {
      const object = Object.fromEntries(
        Object.entries(value)
          .map(([key, item]) => [key, clean(item)])
          .filter(([, item]) => item !== undefined)
      );
      return Object.keys(object).length ? object : undefined;
    }
    if (typeof value === "string") {
      const text = value.trim();
      return text ? text : undefined;
    }
    return value === null ? undefined : value;
  };

  const text = (value, max) => {
    if (value === undefined || value === null || typeof value === "object") return undefined;
    const result = String(value).trim().slice(0, max);
    return result || undefined;
  };

  const uniqueStrings = (value, maxItems, maxLength) => {
    const source = value === undefined || value === null ? [] : Array.isArray(value) ? value : [value];
    const result = [];
    const seen = new Set();
    for (const item of source) {
      const normalized = text(item, maxLength);
      if (!normalized) continue;
      const key = normalized.toLocaleLowerCase("es-AR").replace(/\s+/g, " ");
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(normalized);
      if (result.length === maxItems) break;
    }
    return result.length ? result : undefined;
  };

  const result = clean(structuredClone(raw)) ?? {};
  const stringLimits = {
    nombre: 200,
    presupuesto: 200,
    forma_de_pago: 300,
    urgencia: 300,
    estado_conversacion: 300,
    proximo_paso_sugerido: 300
  };
  for (const [key, max] of Object.entries(stringLimits)) {
    if (key in result) result[key] = text(result[key], max);
    if (result[key] === undefined) delete result[key];
  }

  result.propiedades_interes = uniqueStrings(result.propiedades_interes, 10, 300);
  result.detalles_importantes = uniqueStrings(result.detalles_importantes, 20, 300);
  if (result.propiedades_interes === undefined) delete result.propiedades_interes;
  if (result.detalles_importantes === undefined) delete result.detalles_importantes;

  if (result.perfil && typeof result.perfil === "object" && !Array.isArray(result.perfil)) {
    result.perfil.tipo_propiedad = uniqueStrings(result.perfil.tipo_propiedad, 5, 80);
    result.perfil.zonas = uniqueStrings(result.perfil.zonas, 10, 120);
    result.perfil.ciudad = text(result.perfil.ciudad, 120);
    for (const key of ["tipo_propiedad", "zonas", "ciudad"]) {
      if (result.perfil[key] === undefined) delete result.perfil[key];
    }
  }

  return clean(result) ?? {};
}

// n8n ejecuta el Code node sin imports. Incrustar la misma funcion mantiene el
// comportamiento testeable sin duplicar a mano la implementacion en el JSON.
export const SUMMARY_NORMALIZER_CODE = `const normalizeSummary = ${normalizeSummary.toString()};
const resumen = normalizeSummary($json.output);
if (resumen === null) return [];
return [{ json: { resumen } }];`;

