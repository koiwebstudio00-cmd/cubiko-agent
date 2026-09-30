import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { createAgentService, verifyServiceToken } from "./service.mjs";

const secret = "test-agent-service-secret-32-characters-long";
const tenantId = "11111111-1111-4111-8111-111111111111";
const otherId = "22222222-2222-4222-8222-222222222222";
function sign(sub, exp = Math.floor(Date.now() / 1000) + 300) {
  const payload = Buffer.from(JSON.stringify({ aud: "ubikka-agent", sub, exp })).toString("base64url");
  return `${payload}.${createHmac("sha256", secret).update(payload).digest("base64url")}`;
}

test("verifica firma, tenant y vencimiento de la credencial interna", () => {
  const token = sign(tenantId);
  assert.equal(verifyServiceToken(token, secret), tenantId);
  assert.equal(verifyServiceToken(`${token.slice(0, -1)}x`, secret), null);
  assert.equal(verifyServiceToken(sign(tenantId, 1), secret), null);
  assert.equal(verifyServiceToken(sign("otro"), secret), null);
});

test("el servicio exige tenant firmado y ejecuta sólo turnos reales", async () => {
  const calls = [];
  const server = createAgentService({ secret, backendApiUrl: "http://127.0.0.1:3001",
    backendFactory: (options) => { calls.push(options); return {}; },
    runTurnImpl: async (options) => {
      calls.push(options);
      return { status: "sent", sends: ["sent"] };
    } });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}/turn`;
  try {
    const token = sign(tenantId);
    const noAuth = await fetch(url, { method: "POST", body: "{}" });
    assert.equal(noAuth.status, 401);
    const mismatch = await fetch(url, { method: "POST", headers: { "x-agent-service-token": token },
      body: JSON.stringify({ tenant_id: otherId }) });
    assert.equal(mismatch.status, 403);
    const valid = await fetch(url, { method: "POST", headers: { "x-agent-service-token": token },
      body: JSON.stringify({ tenant_id: tenantId }) });
    assert.equal(valid.status, 200);
    assert.equal((await valid.json()).status, "sent");
    assert.equal(calls[0].serviceToken, token);
    assert.equal(calls[1].expectedTenantId, tenantId);
    assert.equal(calls[1].live, true);
    const preview = await fetch(url.replace("/turn", "/preview"), { method: "POST",
      headers: { "x-agent-service-token": token }, body: JSON.stringify({ tenant_id: tenantId }) });
    assert.equal(preview.status, 200);
    assert.equal(calls[3].live, false);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});
