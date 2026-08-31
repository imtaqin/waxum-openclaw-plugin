/**
 * HTTP + SSE client for the waxum REST API. No runtime dependency beyond
 * Node's built-in fetch — retries with capped exponential backoff + jitter
 * on transport errors and 5xx; 401/503 fail fast as typed errors.
 */

export interface WaxumConfig {
  baseUrl: string;
  token: string;
  sessionId: string;
  connectTimeoutMs?: number;
  maxRetries?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
}

export class WaxumAuthError extends Error {}
export class WaxumSessionUnavailable extends Error {}
export class WaxumRequestError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

export interface WaxumMessageEvent {
  session_id: string;
  event: string;
  timestamp: number;
  offline: boolean;
  data: {
    from: string;
    from_phone?: string;
    chat: string;
    message_id: string;
    is_from_me: boolean;
    push_name?: string;
    message_type: string;
    text?: string;
    caption?: string;
    is_group: boolean;
  };
}

export interface ButtonItem {
  id: string;
  text: string;
}

export interface ListSection {
  title: string;
  rows: { id: string; title: string; description?: string }[];
}

const DEFAULTS = {
  connectTimeoutMs: 15_000,
  maxRetries: 5,
  backoffBaseMs: 1_000,
  backoffMaxMs: 30_000,
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class WaxumClient {
  private readonly cfg: Required<WaxumConfig>;

  constructor(cfg: WaxumConfig) {
    if (!cfg.token || !cfg.sessionId) {
      throw new Error("WaxumClient: token and sessionId are required");
    }
    this.cfg = { ...DEFAULTS, ...cfg, baseUrl: cfg.baseUrl.replace(/\/$/, "") };
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.cfg.token}`,
      "Content-Type": "application/json",
    };
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const url = `${this.cfg.baseUrl}${path}`;
    let attempt = 0;
    for (;;) {
      attempt += 1;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.cfg.connectTimeoutMs);
      try {
        const res = await fetch(url, {
          method,
          headers: this.headers(),
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: controller.signal,
        });
        clearTimeout(timeout);

        if (res.status === 401) {
          throw new WaxumAuthError(`waxum rejected the bearer token (${method} ${path})`);
        }
        if (res.status === 503) {
          throw new WaxumSessionUnavailable(`session ${this.cfg.sessionId} has no live client`);
        }
        if (!res.ok) {
          if (res.status < 500 || attempt > this.cfg.maxRetries) {
            throw new WaxumRequestError(`${method} ${path} -> HTTP ${res.status}`, res.status);
          }
          await this.backoff(attempt);
          continue;
        }
        const text = await res.text();
        return (text ? JSON.parse(text) : {}) as T;
      } catch (e) {
        clearTimeout(timeout);
        if (e instanceof WaxumAuthError || e instanceof WaxumSessionUnavailable || e instanceof WaxumRequestError) {
          throw e;
        }
        if (attempt > this.cfg.maxRetries) {
          throw new WaxumRequestError(`${method} ${path} -> ${(e as Error).message}`);
        }
        await this.backoff(attempt);
      }
    }
  }

  private async backoff(attempt: number): Promise<void> {
    const delay = Math.min(this.cfg.backoffMaxMs, this.cfg.backoffBaseMs * 2 ** (attempt - 1));
    const jittered = delay * (0.5 + Math.random());
    await sleep(jittered);
  }

  sessionStatus(): Promise<{ status: string; reachability?: string }> {
    return this.request("GET", `/sessions/${this.cfg.sessionId}/status`);
  }

  sendText(to: string, text: string, replyTo?: string): Promise<{ message_id: string }> {
    return this.request("POST", `/sessions/${this.cfg.sessionId}/messages/text`, {
      to,
      text,
      ...(replyTo ? { reply_to: replyTo } : {}),
    });
  }

  sendButtons(to: string, body: string, buttons: ButtonItem[], footer?: string): Promise<{ message_id: string }> {
    return this.request("POST", `/sessions/${this.cfg.sessionId}/messages/buttons`, {
      to,
      body,
      buttons,
      ...(footer ? { footer } : {}),
    });
  }

  sendList(
    to: string,
    body: string,
    buttonText: string,
    sections: ListSection[],
    footer?: string,
  ): Promise<{ message_id: string }> {
    return this.request("POST", `/sessions/${this.cfg.sessionId}/messages/list`, {
      to,
      body,
      button_text: buttonText,
      sections,
      ...(footer ? { footer } : {}),
    });
  }

  sendCtaUrl(
    to: string,
    body: string,
    buttonText: string,
    url: string,
    header?: string,
  ): Promise<{ message_id: string }> {
    return this.request("POST", `/sessions/${this.cfg.sessionId}/messages/cta-url`, {
      to,
      body,
      button_text: buttonText,
      url,
      ...(header ? { header } : {}),
    });
  }

  sendMedia(
    to: string,
    kind: "image" | "video" | "audio" | "document" | "sticker",
    filePathOrUrl: string,
    caption?: string,
  ): Promise<{ message_id: string }> {
    return this.request("POST", `/sessions/${this.cfg.sessionId}/messages/${kind}`, {
      to,
      url: filePathOrUrl,
      ...(caption ? { caption } : {}),
    });
  }

  setTyping(to: string): Promise<void> {
    return this.request("POST", `/sessions/${this.cfg.sessionId}/chatstate/typing`, { to, state: "composing" });
  }

  /**
   * Streams parsed events from waxum's SSE tail forever, reconnecting with
   * backoff on any drop. Consume with `for await (const ev of ...)`; stop by
   * breaking the loop (aborts via the passed AbortSignal).
   */
  async *streamEvents(signal: AbortSignal): AsyncGenerator<WaxumMessageEvent> {
    let attempt = 0;
    while (!signal.aborted) {
      try {
        yield* this.streamOnce(signal);
        attempt = 0;
      } catch (e) {
        if (signal.aborted) return;
        attempt += 1;
        await this.backoff(attempt);
      }
    }
  }

  private async *streamOnce(signal: AbortSignal): AsyncGenerator<WaxumMessageEvent> {
    const url = `${this.cfg.baseUrl}/events/tail?session=${encodeURIComponent(this.cfg.sessionId)}&event=message`;
    const res = await fetch(url, { headers: this.headers(), signal });
    if (!res.ok || !res.body) {
      throw new WaxumRequestError(`SSE stream failed -> HTTP ${res.status}`, res.status);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let dataLine = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          const clean = line.replace(/\r$/, "");
          if (clean.startsWith("data:")) {
            dataLine = clean.slice(5).trim();
          } else if (clean === "" && dataLine) {
            try {
              yield JSON.parse(dataLine) as WaxumMessageEvent;
            } catch {
              /* malformed SSE line, skip */
            }
            dataLine = "";
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }
}
