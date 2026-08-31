import { defineChannelPluginEntry } from "openclaw/plugin-sdk/channel";
import { waxumChatPlugin } from "./src/channel.js";

export default defineChannelPluginEntry({
  id: "waxum",
  plugin: waxumChatPlugin,
  registerCliMetadata(api) {
    api.describeChannel({
      id: "waxum",
      label: "WhatsApp (waxum)",
      blurb: "Self-hosted WhatsApp via waxum — real buttons/lists/CTA-url.",
    });
  },
  registerFull(api) {
    api.registerChannel(waxumChatPlugin);
  },
});
