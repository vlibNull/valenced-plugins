import { Stores } from "@valenced/discord/flux";
import { lookupModule, waitForModules } from "@valenced/modules/finders";
import { withProps } from "@valenced/modules/finders/filters";
import { instead } from "@valenced/patcher";

const PLACEHOLDER_TEXT = "** **";
const SUPPRESS_NOTIFICATIONS = 1 << 12; // 4096 (@silent)
const STEP_DELAY_MS = 200;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const bypassIds = new Set<string>();

let unpatch: (() => void) | undefined;
let unsubActions: (() => void) | undefined;
let unsubRest: (() => void) | undefined;

interface MessageActionsModule {
  deleteMessage: (
    channelId: string,
    messageId: string,
    ...rest: unknown[]
  ) => Promise<unknown>;
  sendMessage: (
    channelId: string,
    message: Record<string, unknown>,
    promise?: unknown,
    options?: Record<string, unknown>
  ) => Promise<{ body?: { id?: string } }>;
}

interface RestAPIModule {
  get: (...args: unknown[]) => Promise<unknown>;
  post: (opts: {
    url: string;
    body: Record<string, unknown>;
  }) => Promise<{ body?: { id?: string } }>;
  patch: (...args: unknown[]) => Promise<unknown>;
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
    const restFilter = withProps<RestAPIModule>("get", "post", "patch", "del");
    let [restApi] = lookupModule(restFilter);

    if (!restApi) {
      unsubRest = waitForModules(restFilter, (mod) => {
        if (!restApi) restApi = mod;
      });
    }

    const hookMessageActions = (MessageActions: MessageActionsModule) => {
      if (unpatch) return;

      unpatch = instead(
        MessageActions,
        "deleteMessage",
        async (args, orig) => {
          const [channelId, originalId] = args as [
            string,
            string,
            ...unknown[],
          ];

          if (bypassIds.has(originalId)) {
            bypassIds.delete(originalId);
            return orig(...args);
          }

          const MessageStore = Stores.MessageStore as unknown as
            | MessageStoreInstance
            | undefined;
          const UserStore = Stores.UserStore as unknown as
            | UserStoreInstance
            | undefined;

          const msg = MessageStore?.getMessage(channelId, originalId);
          const me = UserStore?.getCurrentUser();

          if (!msg || !me || msg.author?.id !== me.id) {
            return orig(...args);
          }

          try {
            let placeholderId: string | undefined;

            if (restApi) {
              const res = await restApi.post({
                url: `/channels/${channelId}/messages`,
                body: {
                  content: PLACEHOLDER_TEXT,
                  nonce: originalId,
                  enforce_nonce: false,
                  flags: SUPPRESS_NOTIFICATIONS,
                },
              });
              placeholderId = res?.body?.id;
            } else {
              const res = await MessageActions.sendMessage(
                channelId,
                { content: PLACEHOLDER_TEXT, validNonShortcutEmojis: [] },
                undefined,
                { nonce: originalId }
              );
              placeholderId = res?.body?.id;
            }

            await sleep(STEP_DELAY_MS);

            if (placeholderId) {
              bypassIds.add(placeholderId);
              await orig(channelId, placeholderId);
              await sleep(STEP_DELAY_MS);
            }
          } catch (err) {
            console.warn(
              "[SilentDelete] Nonce replacement failed, deleting normally:",
              err
            );
          }

          bypassIds.add(originalId);
          return orig(...args);
        }
      );

      console.log("[SilentDelete] hooked MessageActions.deleteMessage");
    };

    const actionsFilter = withProps<MessageActionsModule>(
      "deleteMessage",
      "sendMessage"
    );
    const [existingActions] = lookupModule(actionsFilter);

    if (existingActions) {
      hookMessageActions(existingActions);
    } else {
      unsubActions = waitForModules(actionsFilter, hookMessageActions);
    }

    console.log("[SilentDelete] started");
  },

  stop() {
    unsubActions?.();
    unsubActions = undefined;
    unsubRest?.();
    unsubRest = undefined;
    unpatch?.();
    unpatch = undefined;
    bypassIds.clear();
    console.log("[SilentDelete] stopped");
  },
});

