import assert from "node:assert/strict";
import test from "node:test";
import { dispatchReply } from "./dispatch.mjs";

const turnId = "a".repeat(64);
const base = {
  apiBaseUrl: "https://api.ubikka.test",
  apiKey: "test-agent-key",
  conversationId: "conversation-1",
  turnId,
  index: 1,
  content: "Sí, está disponible."
};

test("usa la misma clave por turno y fragmento en un reintento", async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    return { ok: true, status: 200, json: async () => ({ status: calls.length === 1 ? "sent" : "replayed" }) };
  };
  await dispatchReply({ ...base, fetchImpl });
  await dispatchReply({ ...base, fetchImpl });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "https://api.ubikka.test/v1/agent/conversations/conversation-1/send");
  assert.equal(calls[0].options.headers["X-Api-Key"], base.apiKey);
  assert.equal(JSON.parse(calls[0].options.body).operation_key, `reply:${turnId}:1`);
  assert.equal(calls[0].options.body, calls[1].options.body);
});

test("una toma humana se comunica como cancelación, sin reintento", async () => {
  const result = await dispatchReply({
    ...base,
    handoffId: "handoff-1",
    fetchImpl: async (_url, options) => {
      assert.equal(JSON.parse(options.body).handoff_id, "handoff-1");
      return { ok: false, status: 409, json: async () => ({ status: "cancelled" }) };
    }
  });
  assert.equal(result.status, "cancelled");
});

test("un conflicto de resultado incierto detiene el turno", async () => {
  await assert.rejects(dispatchReply({
    ...base,
    fetchImpl: async () => ({ ok: false, status: 409, json: async () => ({ error: { code: "CONFLICT" } }) })
  }), /respondió 409/);
});

test("el servicio despacha con credencial firmada sin API key de tenant", async () => {
  await dispatchReply({ ...base, apiKey: undefined, serviceToken: "signed-token",
    fetchImpl: async (_url, options) => {
      assert.equal(options.headers["X-Agent-Service-Token"], "signed-token");
      assert.equal(options.headers["X-Api-Key"], undefined);
      return { ok: true, status: 200, json: async () => ({ status: "sent" }) };
    } });
});
