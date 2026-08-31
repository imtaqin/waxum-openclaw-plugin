/**
 * Bridges waxum's SSE event tail into OpenClaw's inbound dispatch. One
 * bridge per resolved account (i.e. per waxum session), started by the
 * channel plugin's `runtime.start` hook and torn down on gateway shutdown.
 */

import type { ResolvedWaxumAccount } from "./channel.js";

// ponytail: unbounded within one gateway process lifetime is fine for a
// single WhatsApp session's volume; swap for an LRU if that stops being true.
const DEDUPE_MAX = 10_000;

export interface InboundRuntimeApi {
  account: ResolvedWaxumAccount;
  dispatchInbound(event: {
    channel: "waxum";
    accountId: string;
    from: string;
    fromPhone?: string;
    chatId: string;
    text: string;
    messageId: string;
    isGroup: boolean;
    pushName?: string;
    metadata: Record<string, unknown>;
  }): Promise<void>;
  logger: { info: (msg: string, meta?: unknown) => void; warn: (msg: string, meta?: unknown) => void; error: (msg: string, meta?: unknown) => void };
}

export function startInboundBridge(api: InboundRuntimeApi): { stop(): void } {
  const controller = new AbortController();
  const seen = new Set<string>();
  const seenOrder: string[] = [];

  const markSeen = (id: string): boolean => {
    if (seen.has(id)) return true;
    seen.add(id);
    seenOrder.push(id);
    if (seenOrder.length > DEDUPE_MAX) {
      const stale = seenOrder.shift();
      if (stale) seen.delete(stale);
    }
    return false;
  };

  (async () => {
    api.logger.info(`waxum: starting event bridge for session ${api.account.config.sessionId}`);
    try {
      for await (const ev of api.account.client.streamEvents(controller.signal)) {
        const data = ev.data;
        if (!data?.message_id || data.is_from_me || markSeen(data.message_id)) continue;

        try {
          await api.dispatchInbound({
            channel: "waxum",
            accountId: api.account.accountId,
            from: data.from,
            fromPhone: data.from_phone,
            chatId: data.chat,
            text: data.text ?? data.caption ?? "",
            messageId: data.message_id,
            isGroup: data.is_group,
            pushName: data.push_name,
            metadata: { waxumMessageType: data.message_type },
          });
        } catch (e) {
          api.logger.error(`waxum: failed dispatching message ${data.message_id}`, e);
        }
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        api.logger.error("waxum: event bridge crashed", e);
      }
    }
  })();

  return {
    stop() {
      controller.abort();
    },
  };
}
