import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { createTextGenerator } from "./generator.mjs";
import { createBackendClient, runTurn } from "./turn.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function verifyServiceToken(token, secret, now = Date.now()) {
  if (typeof secret !== "string" || secret.length < 32 || typeof token !== "string") return null;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  const expected = Buffer.from(createHmac("sha256", secret).update(payload).digest("base64url"));
  const actual = Buffer.from(signature);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    const nowSeconds = Math.floor(now / 1000);
    if (claims.aud !== "ubikka-agent" || typeof claims.sub !== "string" || !UUID.test(claims.sub) ||
        !Number.isInteger(claims.exp) || claims.exp <= nowSeconds || claims.exp > nowSeconds + 300) return null;
    return claims.sub;
  } catch { return null; }
}

export function createAgentService({ secret, backendApiUrl, runTurnImpl = runTurn,
  backendFactory = createBackendClient, previewGenerator = createTextGenerator }) {
  if (typeof secret !== "string" || secret.length < 32 || !/^https?:\/\//.test(backendApiUrl)) {
    throw new Error("Servicio del agente sin configuración válida");
  }
  return createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" }).end('{"ok":true}');
      return;
    }
    if (req.method !== "POST" || !["/turn", "/preview", "/simular"].includes(req.url)) {
      res.writeHead(404).end();
      return;
    }
    const token = req.headers["x-agent-service-token"];
    const tenantId = verifyServiceToken(token, secret);
    if (!tenantId) { res.writeHead(401).end(); return; }
    let raw = "";
    try {
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 1_000_000) { res.writeHead(413).end(); return; }
      }
      const envelope = JSON.parse(raw);
      if (envelope?.tenant_id !== tenantId) { res.writeHead(403).end(); return; }
      const backend = backendFactory({ apiBaseUrl: backendApiUrl, serviceToken: token });
      if (req.url==="/simular") {
        if(!Array.isArray(envelope.mensajes) || envelope.mensajes.length>40 || !envelope.mensajes.length ||
          envelope.mensajes.some(m=>!["lead","agente","sistema"].includes(m?.rol) || typeof m.texto!=="string" || m.texto.length>10000)) { res.writeHead(422).end();return; }
        const settings=await backend.config();
        const generate=previewGenerator({...settings.config,backend});
        const mensajes=envelope.mensajes.map(m=>({rol:m.rol==="agente"?"agente_ia":m.rol,contenido:m.texto}));
        const replies=await generate({context:{conversation:{bot_activo:true},mensajes},turn:{messages:[{id:"prueba",content:mensajes.at(-1).contenido}]},live:false});
        res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({texto:replies.join("\n"),version:settings.version}));return;
      }
      const result = await runTurnImpl({ envelope, expectedTenantId: tenantId, backend,
        live: req.url === "/turn" });
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
    } catch (error) {
      // Evitar registrar texto del lead, prompts y credenciales en logs.
      const invalid = error instanceof SyntaxError || /Envelope inválido|Identidad del turno inválida|inválido|Adjuntos aún no soportados/.test(error?.message);
      res.writeHead(invalid ? 422 : 503, { "Content-Type": "application/json" })
        .end(JSON.stringify({ error: invalid ? "invalid_turn" : "agent_unavailable" }));
    }
  });
}
