import { ToastActionCreators } from "@valenced/discord/actions";
import { Stores } from "@valenced/discord/flux";
import { lookupModule, lookupModules } from "@valenced/modules/finders";
import { withProps } from "@valenced/modules/finders/filters";
import { instead } from "@valenced/patcher";

const PLACEHOLDER_TEXT = "\u200B";
const SUPPRESS_NOTIFICATIONS = 1 << 12;
const STEP_DELAY_MS = 200;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const toast = (text: string) => {
  try {
    ToastActionCreators.open("silent-delete-status", { text });
  } catch {
    console.log("[SilentDelete]", text);
  }
};

const unpatches: Array<() => void> = [];

interface MessageActionsModule {
  deleteMessage: (
    channelId: string,
    messageId: string,
    ...rest: unknown[]
  ) => Promise<unknown>;
  sendMessage: (...args: unknown[]) => unknown;
  editMessage: (...args: unknown[]) => unknown;
}

interface RestAPIModule {
  get: (...args: unknown[]) => Promise<unknown>;
  post: (opts: {
    url: string;
    body: Record<string, unknown>;
  }) => Promise<{ body?: { id?: string } }>;
  del: (opts: { url: string }) => Promise<unknown>;
}

export default plugin({
  start() {
    let hookedCount = 0;

    for (const [mod] of lookupModules(
      withProps<MessageActionsModule>("deleteMessage")
    )) {
      if (typeof mod?.deleteMessage !== "function") continue;

      const unpatch = instead(mod, "deleteMessage", async (args, orig) => {
        const [channelId, originalId] = args as [string, string, ...unknown[]];
        const [RestAPI] = lookupModule(
          withProps<RestAPIModule>("get", "post", "del")
        );

        const MessageStore = Stores.MessageStore as
          | {
              getMessage?: (
                chId: string,
                msgId: string
              ) => { id: string; author?: { id: string } } | undefined;
            }
          | undefined;
        const AuthStore = Stores.AuthenticationStore as
          | { getId?: () => string | undefined }
          | undefined;

        const msg = MessageStore?.getMessage?.(channelId, originalId);
        const myId = AuthStore?.getId?.();

        if (!RestAPI || !msg || !myId || msg.author?.id !== myId) {
          toast(
            `SD skip: api=${Boolean(RestAPI)} msg=${Boolean(msg)} me=${Boolean(myId)}`
          );
          return orig(...args);
        }

        try {
          const res = await RestAPI.post({
            url: `/channels/${channelId}/messages`,
            body: {
              content: PLACEHOLDER_TEXT,
              nonce: originalId,
              flags: SUPPRESS_NOTIFICATIONS,
            },
          });

          const placeholderId = res?.body?.id;
          const afterPostMsg = MessageStore?.getMessage?.(channelId, originalId);
          toast(
            `SD post: ph=${placeholderId ?? "none"} sameId=${afterPostMsg?.id === originalId}`
          );

          await sleep(STEP_DELAY_MS);

          if (placeholderId && placeholderId !== originalId) {
            await RestAPI.del({
              url: `/channels/${channelId}/messages/${placeholderId}`,
            });
            await sleep(STEP_DELAY_MS);
          }

          await RestAPI.del({
            url: `/channels/${channelId}/messages/${originalId}`,
          });
          return;
        } catch (err) {
          toast(`SD err: ${err instanceof Error ? err.message : String(err)}`);
          return orig(...args);
        }
      });

      unpatches.push(unpatch);
      hookedCount++;
    }

//    toast(`SD start: hooked=${hookedCount}`);
    let count = 0;

    for (const [mod, id] of lookupModules(
      withProps("deleteMessage")
    )) {
      count++;
      console.log("[SilentDelete] Found:", id, Object.keys(mod ?? {}));
    }

    toast(`Diagnostic: matches=${count}`);
  },

  stop() {
    while (unpatches.length > 0) {
      unpatches.pop()?.();
    }
  },
});

