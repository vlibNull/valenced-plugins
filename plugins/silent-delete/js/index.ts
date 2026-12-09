import { ToastActionCreators } from "@valenced/discord/actions";
import { Stores } from "@valenced/discord/flux";
import { lookupModule, lookupModules } from "@valenced/modules/finders";
import { withProps } from "@valenced/modules/finders/filters";
import { instead } from "@valenced/patcher";

const PLACEHOLDER_TEXT = "** **";
const SUPPRESS_NOTIFICATIONS = 1 << 12; // 4096 (@silent)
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

interface DeleteModule {
  deleteMessage: (
    channelId: string,
    messageId: string,
    ...rest: unknown[]
  ) => Promise<unknown>;
}

interface RestAPIModule {
  get: (...args: unknown[]) => Promise<unknown>;
  post: (opts: {
    url: string;
    body: Record<string, unknown>;
  }) => Promise<{ body?: { id?: string } }>;
  del: (opts: { url: string }) => Promise<unknown>;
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
    const [RestAPI] = lookupModule(
      withProps<RestAPIModule>("get", "post", "del")
    );

    let hookedCount = 0;

    if (RestAPI) {
      for (const [mod] of lookupModules(
        withProps<DeleteModule>("deleteMessage")
      )) {
        if (typeof mod?.deleteMessage !== "function") continue;

        const unpatch = instead(mod, "deleteMessage", async (args, orig) => {
          const [channelId, originalId] = args as [
            string,
            string,
            ...unknown[],
          ];

          const MessageStore = Stores.MessageStore as unknown as
            | MessageStoreInstance
            | undefined;
          const UserStore = Stores.UserStore as unknown as
            | UserStoreInstance
            | undefined;

          const msg = MessageStore?.getMessage(channelId, originalId);
          const me = UserStore?.getCurrentUser();

          if (!msg || !me || msg.author?.id !== me.id) {
            toast(`SD skip: ch=${typeof channelId} msg=${Boolean(msg)} me=${Boolean(me)}`);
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
            toast(`SD post OK: ph=${placeholderId ?? "none"}`);
            await sleep(STEP_DELAY_MS);

            if (placeholderId) {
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
    }

    toast(`SD start: RestAPI=${Boolean(RestAPI)} hooked=${hookedCount}`);
  },

  stop() {
    while (unpatches.length > 0) {
      unpatches.pop()?.();
    }
  },
});

