// Verify exact import paths against node_modules/@valenced/types after `bun install`
// Core logic for intercepting MessageActions.deleteMessage:

const ZERO_WIDTH = "\u200b";
const EDIT_DELAY_MS = 120;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let unpatch: (() => void) | undefined;

export function installSilentDelete(
  patcher: { instead: Function },
  MessageActions: {
    deleteMessage: (channelId: string, messageId: string, ...rest: unknown[]) => Promise<unknown>;
    editMessage: (channelId: string, messageId: string, message: { content: string }) => Promise<unknown>;
  },
  MessageStore: {
    getMessage: (channelId: string, messageId: string) => { author?: { id: string }; content?: string } | undefined;
  },
  UserStore: {
    getCurrentUser: () => { id: string } | undefined;
  }
) {
  unpatch = patcher.instead(
    "deleteMessage",
    MessageActions,
    async (args: [string, string, ...unknown[]], orig: Function) => {
      const [channelId, messageId] = args;
      const msg = MessageStore.getMessage(channelId, messageId);
      const me = UserStore.getCurrentUser();

      // Only attempt overwrite if it is your own message and isn't already scrubbed
      if (msg && me && msg.author?.id === me.id && msg.content !== ZERO_WIDTH) {
        try {
          await MessageActions.editMessage(channelId, messageId, { content: ZERO_WIDTH });
          await sleep(EDIT_DELAY_MS);
        } catch {
          // Proceed to delete even if edit fails (e.g. system message or rate limit)
        }
      }

      return orig(...args);
    }
  );
}

export function uninstallSilentDelete() {
  unpatch?.();
  unpatch = undefined;
}


export default plugin({
        start() {
		installSilentDelete()
                console.log('[js-plugin] started')
        },
        stop() {
		uninstallSilentDelete()
                console.log('[js-plugin] stopped')
        },
})


