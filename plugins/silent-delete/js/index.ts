import { ToastActionCreators } from "@valenced/discord/actions";
import { Stores } from "@valenced/discord/flux";
import {
  lookupModule,
  lookupModules,
} from "@valenced/modules/finders";
import { withProps } from "@valenced/modules/finders/filters";
import { instead } from "@valenced/patcher";

interface Message {
  id: string;
  channel_id: string;
  author?: {
    id: string;
  };
}

interface MessageStore {
  getMessage(channelId: string, messageId: string): Message | undefined;
}

interface AuthenticationStore {
  getId(): string;
}

interface MessageActionsModule {
  deleteMessage: (
    channelId: string,
    messageId: string,
    ...rest: unknown[]
  ) => unknown;
}

interface RestResponse<T = unknown> {
  body: T;
}

interface RestAPI {
  post(options: {
    url: string;
    body: Record<string, unknown>;
  }): Promise<RestResponse<{ id: string }>>;

  del(options: {
    url: string;
  }): Promise<unknown>;
}

type Unpatch = () => void;

// Configuration
const SCAN_INTERVAL_MS = 1500;
const REPLACEMENT_TEXT = "** **";
const DELETE_DELAY_MS = 200;
const ORIGINAL_DELETE_DELAY_MS = 100;
const SUPPRESS_NOTIFICATIONS = true;

const unpatches = new Map<object, Unpatch>();
const activeDeletes = new Set<string>();

let scanTimer: ReturnType<typeof setInterval> | undefined;
let started = false;
let restAPI: RestAPI | undefined;

const messageStore = Stores.MessageStore as unknown as MessageStore;
const authenticationStore =
  Stores.AuthenticationStore as unknown as AuthenticationStore;

function log(message: string, ...details: unknown[]) {
  console.log("[SilentDelete]", message, ...details);
}

function toast(message: string) {
  try {
    ToastActionCreators.open("silent-delete-status", {
      text: message,
    });
  } catch {
    log(message);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function getRestAPI(): RestAPI | undefined {
  if (
    restAPI &&
    typeof restAPI.post === "function" &&
    typeof restAPI.del === "function"
  ) {
    return restAPI;
  }

  try {
    const candidate = lookupModule(
      withProps<RestAPI>("post", "del")
    ) as RestAPI | undefined;

    if (
      candidate &&
      typeof candidate.post === "function" &&
      typeof candidate.del === "function"
    ) {
      restAPI = candidate;
      return candidate;
    }
  } catch (error) {
    log("REST API lookup failed", error);
  }
  return undefined;
}

function isOwnMessage(
  channelId: string,
  messageId: string
): boolean {
  try {
    const message = messageStore.getMessage(channelId, messageId);
    const currentUserId = authenticationStore.getId();
    return Boolean(
      message &&
      message.author?.id &&
      currentUserId &&
      message.author.id === currentUserId
    );
  } catch (error) {
    log("Could not verify message ownership", error);
    return false;
  }
}

async function silentDeleteMessage(
  channelId: string,
  messageId: string
): Promise<boolean> {
  const operationKey = `${channelId}:${messageId}`;

  if (activeDeletes.has(operationKey)) {
    log("Deletion already in progress", operationKey);
    return true;
  }

  activeDeletes.add(operationKey);

  let replacementId: string | undefined;
  let originalDeleted = false;

  try {
    const api = getRestAPI();

    if (!api) {
      throw new Error("REST API unavailable");
    }

    // Send the replacement using the original message ID as its nonce.
    const response = await api.post({
      url: `/channels/${channelId}/messages`,
      body: {
        content: REPLACEMENT_TEXT,
        flags: SUPPRESS_NOTIFICATIONS ? 4096 : 0,
        mobile_network_type: "unknown",
        nonce: messageId,
        tts: false,
      },
    });

    replacementId = response?.body?.id;

    if (!replacementId) {
      throw new Error("Replacement message response did not contain an ID");
    }

    log("Replacement sent", {
      channelId,
      originalId: messageId,
      replacementId,
    });

    // Allow Discord to process the nonce collision.
    await sleep(DELETE_DELAY_MS);

    // Delete the replacement first.
    await api.del({
      url: `/channels/${channelId}/messages/${replacementId}`,
    });

    log("Replacement deleted", replacementId);

    // Then delete the original server-side message.
    await sleep(ORIGINAL_DELETE_DELAY_MS);

    await api.del({
      url: `/channels/${channelId}/messages/${messageId}`,
    });

    originalDeleted = true;

    log("Original message deleted", messageId);

    return true;
  } catch (error) {
    log("Silent deletion failed", {
      channelId,
      messageId,
      replacementId,
      error,
    });

    // If the replacement was created but the operation failed,
    // make a best effort to remove it.
    if (replacementId && !originalDeleted) {
      try {
        const api = getRestAPI();
        await api?.del({
          url: `/channels/${channelId}/messages/${replacementId}`,
        });
        log("Cleaned up replacement after failure", replacementId);
      } catch (cleanupError) {
        log("Replacement cleanup failed", cleanupError);
      }
    }

    return false;
  } finally {
    activeDeletes.delete(operationKey);
  }
}

function scanAndPatch(): number {
  let found = 0;
  let newlyPatched = 0;

  try {
    const matches = lookupModules(
      withProps<MessageActionsModule>("deleteMessage")
    );

    for (const [mod, moduleId] of matches) {
      if (!mod || typeof mod !== "object") continue;

      // Determine which object actually holds deleteMessage.
      // Discord often puts action functions on the default export.
      let target: any = mod;
      let actions = mod as Partial<MessageActionsModule>;

      if (typeof actions.deleteMessage !== "function") {
        const defaultExport = (mod as { default?: unknown }).default;
        if (
          defaultExport &&
          typeof (defaultExport as Partial<MessageActionsModule>)
            .deleteMessage === "function"
        ) {
          target = defaultExport;
          actions = defaultExport as Partial<MessageActionsModule>;
        } else {
          continue; // No deleteMessage found on this module.
        }
      }

      found++;

      if (unpatches.has(target)) continue;

      try {
        const unpatch = instead(
          target,
          "deleteMessage",
          async (args, original) => {
            const [channelId, messageId] = args;

            if (
              typeof channelId !== "string" ||
              typeof messageId !== "string"
            ) {
              return original(...args);
            }

            // Only apply the behavior to messages authored by us.
            if (!isOwnMessage(channelId, messageId)) {
              return original(...args);
            }

            log("Intercepted own-message deletion", {
              moduleId,
              channelId,
              messageId,
            });

            const success = await silentDeleteMessage(
              channelId,
              messageId
            );

            if (success) {
              return;
            }

            // Preserve normal deletion if the replacement sequence fails.
            log("Falling back to normal deletion", messageId);
            return original(...args);
          }
        );

        unpatches.set(target, unpatch);
        newlyPatched++;

        log("Patched deleteMessage module", moduleId);
      } catch (error) {
        log("Could not patch module", moduleId, error);
      }
    }
  } catch (error) {
    log("Module scan failed", error);
  }

  if (newlyPatched > 0) {
    toast(`SilentDelete: patched ${newlyPatched} module(s)`);
  }

  log(
    `Scan complete: matches=${found}, totalPatched=${unpatches.size}`
  );

  return found;
}

export default plugin({
  start() {
    if (started) {
      log("Already started");
      return;
    }

    started = true;

    scanAndPatch();

    scanTimer = setInterval(() => {
      scanAndPatch();
    }, SCAN_INTERVAL_MS);

    toast("SilentDelete: running");
  },

  stop() {
    if (!started) return;

    started = false;

    if (scanTimer !== undefined) {
      clearInterval(scanTimer);
      scanTimer = undefined;
    }

    for (const [mod, unpatch] of unpatches) {
      try {
        unpatch();
      } catch (error) {
        log("Unpatch failed", error);
      }
    }

    const count = unpatches.size;

    unpatches.clear();
    activeDeletes.clear();
    restAPI = undefined;

    toast(`SilentDelete: stopped; removed ${count} hook(s)`);
  },
});
