import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { WaxumClient, WaxumAuthError, WaxumSessionUnavailable, WaxumRequestError } from "./client.ts";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status });
}

function client(overrides: Partial<{ maxRetries: number; backoffBaseMs: number; backoffMaxMs: number }> = {}) {
  return new WaxumClient({
    baseUrl: "http://waxum.local",
    token: "tok",
    sessionId: "s1",
    maxRetries: 2,
    backoffBaseMs: 1,
    backoffMaxMs: 2,
    ...overrides,
  });
}

test("sessionStatus resolves on 200", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async () => jsonResponse(200, { status: "connected" }));
  try {
    const result = await client().sessionStatus();
    assert.equal(result.status, "connected");
    assert.equal(fetchMock.mock.callCount(), 1);
  } finally {
    fetchMock.mock.restore();
  }
});

test("401 raises WaxumAuthError with no retry", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async () => jsonResponse(401, {}));
  try {
    await assert.rejects(() => client().sessionStatus(), WaxumAuthError);
    assert.equal(fetchMock.mock.callCount(), 1);
  } finally {
    fetchMock.mock.restore();
  }
});

test("503 raises WaxumSessionUnavailable", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async () => jsonResponse(503, {}));
  try {
    await assert.rejects(() => client().sessionStatus(), WaxumSessionUnavailable);
  } finally {
    fetchMock.mock.restore();
  }
});

test("5xx retries maxRetries+1 times then raises", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async () => jsonResponse(500, {}));
  try {
    await assert.rejects(() => client({ maxRetries: 2 }).sessionStatus(), WaxumRequestError);
    assert.equal(fetchMock.mock.callCount(), 3);
  } finally {
    fetchMock.mock.restore();
  }
});

test("sendButtons posts the expected payload", async () => {
  let captured: { url: string; body: unknown } | undefined;
  const fetchMock = mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    captured = { url, body: JSON.parse(init.body as string) };
    return jsonResponse(200, { message_id: "m1" });
  });
  try {
    const result = await client().sendButtons("123@s.whatsapp.net", "pick one", [{ id: "a", text: "A" }]);
    assert.equal(result.message_id, "m1");
    assert.ok(captured?.url.endsWith("/sessions/s1/messages/buttons"));
    assert.deepEqual((captured?.body as any).buttons, [{ id: "a", text: "A" }]);
  } finally {
    fetchMock.mock.restore();
  }
});
