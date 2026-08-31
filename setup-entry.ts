import { defineSetupPluginEntry } from "openclaw/plugin-sdk/setup";

/**
 * Interactive `openclaw setup` wizard step for the waxum channel: prompts
 * for baseUrl/token/sessionId and validates the session is actually
 * connected before writing openclaw.json, so a bad token fails setup
 * instead of failing silently at gateway start.
 */
export default defineSetupPluginEntry({
  id: "waxum",
  async run({ prompt, cfg }) {
    const baseUrl = await prompt.text({
      message: "waxum base URL",
      default: "http://127.0.0.1:3451",
    });
    const token = await prompt.secret({ message: "waxum bearer token" });
    const sessionId = await prompt.text({ message: "waxum session id (already paired)" });

    const res = await fetch(`${baseUrl.replace(/\/$/, "")}/sessions/${sessionId}/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      throw new Error(`Could not verify waxum session (HTTP ${res.status}) — check base URL/token/session id`);
    }
    const status = (await res.json()) as { status?: string };
    if (status.status !== "connected") {
      prompt.warn(`waxum session ${sessionId} is not connected yet (status=${status.status}) — pair it in waxum first`);
    }

    return {
      ...cfg,
      channels: {
        ...cfg.channels,
        waxum: { baseUrl, token, sessionId, dmPolicy: "allowlist", allowFrom: [] },
      },
    };
  },
});
