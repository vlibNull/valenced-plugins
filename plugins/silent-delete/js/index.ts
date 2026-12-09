import { getStore } from "@valenced/discord/flux";
import { lookupModule } from "@valenced/modules/finders";
import { withProps } from "@valenced/modules/finders/filters";
import { instead } from "@valenced/patcher";

const PLACEHOLDER_TEXT = "** **";
const SUPPRESS_NOTIFICATIONS = 1 << 12; // 4096 (@silent)
const STEP_DELAY_MS = 150;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const bypassIds = new Set<string>();

let unpatch: (() => void) | undefined;

interface MessageActionsModule {
  deleteMessage: (
    channelId: string,
    messageId: string,
    ...rest: unknown[]
  ) => Promise<unknown>;
  sendMessage: (...args: unknown[]) => Promise<unknown>;
}

interface RestAPIModule {
  get: (...args: unknown[]) => Promise<unknown>;
  post: (opts: {
    url: string;
    body: Record<string, unknown>;
  }) => Promise<{ body?: { id?: string } }>;
  del: (...args: unknown[]) => Promise<unknown>;
}

interface MessageStoreInstance {
  getMessage: (
    channelId: string,
    messageId: string
  ) => { id: string; author?: { id: string } } | undefined;
}

interface UserStoreInstance {
  getCurrentUser: () => { id: string } | undefined;
}

export default plugin({
  start() {
    const [MessageActions] = lookupModule(
      withProps<MessageActionsModule>("deleteMessage", "sendMessage")
    );
    const [RestAPI] = lookupModule(
      withProps<RestAPIModule>("get", "post", "del")
    );
    const MessageStore = getStore("MessageStore") as
      | MessageStoreInstance
      | undefined;
    const UserStore = getStore("UserStore") as UserStoreInstance | undefined;

    if (!MessageActions || !RestAPI || !MessageStore || !UserStore) {
      console.error("[SilentDelete] Missing required Discord modules/stores");
      return;
    }

    unpatch = instead(
      MessageActions,
      "deleteMessage",
      async (args, orig) => {
        const [channelId, originalId] = args as [string, string, ...unknown[]];

        if (bypassIds.has(originalId)) {
          bypassIds.delete(originalId);
          return orig(...args);
        }

        const msg = MessageStore.getMessage(channelId, originalId);
        const me = UserStore.getCurrentUser();

        if (!msg || !me || msg.author?.id !== me.id) {
          return orig(...args);
        }

        try {
          // 1. Send placeholder with nonce = originalId to overwrite client cache
          const res = await RestAPI.post({
            url: `/channels/${channelId}/messages`,
            body: {
              content: PLACEHOLDER_TEXT,
              nonce: originalId,
              enforce_nonce: false,
              flags: SUPPRESS_NOTIFICATIONS,
            },
          });

          const placeholderId = res?.body?.id;
          await sleep(STEP_DELAY_MS);

          // 2. Delete the placeholder message
          if (placeholderId) {
            bypassIds.add(placeholderId);
            await orig(channelId, placeholderId);
            await sleep(STEP_DELAY_MS);
          }
        } catch (err) {
          console.warn("[SilentDelete] Nonce replacement failed, deleting normally:", err);
        }

        // 3. Delete the original server-side message
        bypassIds.add(originalId);
        return orig(...args);
      }
    );

    console.log("[SilentDelete] started");
  },

  stop() {
    unpatch?.();
    unpatch = undefined;
    bypassIds.clear();
    console.log("[SilentDelete] stopped");
  },
});


