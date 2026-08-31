/**
 * OpenClaw channel plugin: WhatsApp via waxum.
 *
 * Owns: account resolution, DM security, session/thread mapping, outbound
 * sending (text + interactive), typing indicators. Core owns the shared
 * `message` tool, approval payloads, and dispatch — see
 * https://docs.openclaw.ai/plugins/sdk-channel-plugins
 */

import {
  createChatChannelPlugin,
  createChannelPluginBase,
} from "openclaw/plugin-sdk/channel";
import { defineChannelMessageAdapter } from "openclaw/plugin-sdk/channel-outbound";

import { WaxumClient, WaxumSessionUnavailable, type ButtonItem, type ListSection } from "./client.js";
import { startInboundBridge } from "./inbound.js";

export interface WaxumAccountConfig {
  baseUrl: string;
  token: string;
  sessionId: string;
  dmPolicy: "allowlist" | "pairing" | "open";
  allowFrom: string[];
}

export interface ResolvedWaxumAccount {
  accountId: string;
  config: WaxumAccountConfig;
  client: WaxumClient;
}

const clientCache = new Map<string, WaxumClient>();

function clientFor(config: WaxumAccountConfig): WaxumClient {
  const key = `${config.baseUrl}:${config.sessionId}`;
  let client = clientCache.get(key);
  if (!client) {
    client = new WaxumClient({ baseUrl: config.baseUrl, token: config.token, sessionId: config.sessionId });
    clientCache.set(key, client);
  }
  return client;
}

const messageAdapter = defineChannelMessageAdapter({
  live: { capabilities: ["progressUpdates"] },
  send: async (params: { account: ResolvedWaxumAccount; to: string; text: string; replyToId?: string }) => {
    const result = await params.account.client.sendText(params.to, params.text, params.replyToId);
    return { messageId: result.message_id, platformIds: [result.message_id] };
  },
});

export const waxumChatPlugin = createChatChannelPlugin<ResolvedWaxumAccount>({
  base: createChannelPluginBase({
    id: "waxum",
    config: {
      listAccountIds: (cfg) => (cfg.channels?.waxum?.accounts ? Object.keys(cfg.channels.waxum.accounts) : ["default"]),
      resolveAccount(cfg, accountId): ResolvedWaxumAccount {
        const raw = cfg.channels?.waxum?.accounts?.[accountId] ?? cfg.channels?.waxum ?? {};
        const config: WaxumAccountConfig = {
          baseUrl: raw.baseUrl ?? "http://127.0.0.1:3451",
          token: raw.token,
          sessionId: raw.sessionId,
          dmPolicy: raw.dmPolicy ?? "allowlist",
          allowFrom: raw.allowFrom ?? [],
        };
        return { accountId, config, client: clientFor(config) };
      },
      inspectAccount(cfg, accountId) {
        const raw = cfg.channels?.waxum?.accounts?.[accountId] ?? cfg.channels?.waxum ?? {};
        return {
          enabled: Boolean(raw.token && raw.sessionId),
          configured: Boolean(raw.token && raw.sessionId),
          tokenStatus: raw.token ? "set" : "missing",
        };
      },
    },
    setup: {
      applyAccountConfig: ({ cfg, input }) => ({
        ...cfg,
        channels: { ...cfg.channels, waxum: { ...cfg.channels?.waxum, ...input } },
      }),
    },
  }),

  security: {
    dm: {
      channelKey: "waxum",
      resolvePolicy: (account) => account.config.dmPolicy,
      resolveAllowFrom: (account) => account.config.allowFrom,
      defaultPolicy: "allowlist",
    },
  },

  threading: { topLevelReplyToMode: "reply" },

  outbound: {
    attachedResults: {
      channel: "waxum",
      sendText: async (params: { account: ResolvedWaxumAccount; to: string; text: string; replyToId?: string }) => {
        const result = await params.account.client.sendText(params.to, params.text, params.replyToId);
        return { messageId: result.message_id };
      },
      sendMedia: async (params: {
        account: ResolvedWaxumAccount;
        to: string;
        filePath: string;
        mediaType?: string;
      }) => {
        const kind = (params.mediaType?.split("/")[0] as "image" | "video" | "audio") ?? "document";
        const result = await params.account.client.sendMedia(params.to, kind, params.filePath);
        return { messageId: result.message_id };
      },
    },
  },

  message: messageAdapter,

  /** waxum-specific interactive sends, callable by the agent's tool loop
   * beyond core's plain-text `message` tool — buttons, lists, CTA-url. */
  extraActions: {
    sendButtons: async (params: {
      account: ResolvedWaxumAccount;
      to: string;
      body: string;
      buttons: ButtonItem[];
      footer?: string;
    }) => {
      try {
        const result = await params.account.client.sendButtons(params.to, params.body, params.buttons, params.footer);
        return { success: true, messageId: result.message_id };
      } catch (e) {
        return { success: false, error: (e as Error).message, sessionNotConnected: e instanceof WaxumSessionUnavailable };
      }
    },
    sendList: async (params: {
      account: ResolvedWaxumAccount;
      to: string;
      body: string;
      buttonText: string;
      sections: ListSection[];
      footer?: string;
    }) => {
      try {
        const result = await params.account.client.sendList(
          params.to,
          params.body,
          params.buttonText,
          params.sections,
          params.footer,
        );
        return { success: true, messageId: result.message_id };
      } catch (e) {
        return { success: false, error: (e as Error).message, sessionNotConnected: e instanceof WaxumSessionUnavailable };
      }
    },
    sendCtaUrl: async (params: {
      account: ResolvedWaxumAccount;
      to: string;
      body: string;
      buttonText: string;
      url: string;
      header?: string;
    }) => {
      try {
        const result = await params.account.client.sendCtaUrl(
          params.to,
          params.body,
          params.buttonText,
          params.url,
          params.header,
        );
        return { success: true, messageId: result.message_id };
      } catch (e) {
        return { success: false, error: (e as Error).message, sessionNotConnected: e instanceof WaxumSessionUnavailable };
      }
    },
  },

  runtime: {
    start: (api) => startInboundBridge(api),
  },
});
