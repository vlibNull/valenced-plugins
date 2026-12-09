import { ToastActionCreators } from "@valenced/discord/actions";
import { Stores } from "@valenced/discord/flux";
import {
  lookupModule,
  lookupModules,
} from "@valenced/modules/finders";
import {
  withProps,
  withDefaultExport,
} from "@valenced/modules/finders/filters";
import { instead } from "@valenced/patcher";

/* -------------------------------------------------------------------------- */
/*                                  Types                                     */
/* -------------------------------------------------------------------------- */

interface Message {
  id: string;
  channel_id: string;
  author?: { id: string };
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

  del(options: { url: string }): Promise<unknown>;
}

type Unpatch = () => void;

/* -------------------------------------------------------------------------- */
/*                                Configuration                               */
/* -------------------------------------------------------------------------- */

const SCAN_INTERVAL_MS = 1500;
const REPLACEMENT_TEXT = "** **";
const DELETE_DELAY_MS = 200;
const ORIGINAL_DELETE_DELAY_MS = 100;
const SUPPRESS_NOTIFICATIONS = true;

/** Set to `true` to see detailed logs, `false` in production. */
const DEBUG = true;

const unpatches = new Map<object, Unpatch>();
const activeDeletes = new Set<string>();

let scanTimer: ReturnType<typeof setInterval> | undefined;
let started = false;
let restAPI: RestAPI | undefined;

const messageStore = Stores.MessageStore as unknown as MessageStore;
const authenticationStore =
  Stores.AuthenticationStore as unknown as AuthenticationStore;

/* -------------------------------------------------------------------------- */
/*                                 Helpers                                    */
/* -------------------------------------------------------------------------- */

function log(message: string, ...details: unknown[]) {
  if (DEBUG) console.log("[SilentDelete]", message, ...details);
}

function toast(message: string) {
  try {
    ToastActionCreators.open("silent-delete-status", { text: message });
  } catch {
    log(message);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Try to locate the REST API object.
 * It checks both direct exports and the default export of each candidate.
 */
function getRestAPI(): RestAPI | undefined {
  if (
    restAPI &&
    typeof restAPI.post === "function" &&
    typeof restAPI.del === "function"
  ) {
    return restAPI;
  }

  // Try a few common property combinations that the REST module might have.
  const candidates = [
    withProps<RestAPI>("post", "del"),
    withProps<RestAPI>("post", "del", "get"),
    withDefaultExport(withProps<RestAPI>("post", "del")),
    withDefaultExport(withProps<RestAPI>("post", "del", "get")),
  ];

  for (const filter of candidates) {
    try {
      const found = lookupModule(filter);
      if (found && typeof (found as RestAPI).post === "function" && typeof (found as RestAPI).del === "function") {
        restAPI = found as RestAPI;
        log("Found REST API via filter:", filter);
        return restAPI;
      }
    } catch (e) {
      // ignore and try next filter
    }
  }

  // Fallback: scan all modules for one that looks like the REST client.
  try {
    const all = lookupModules(withProps("post")); // too broad, but worth a shot
    for (const [mod] of all) {
      const m = mod as any;
      if (typeof m.post === "function" && typeof m.del === "function") {
        restAPI = m as RestAPI;
        log("Found REST API via broad scan");
        return restAPI;
      }
      if (m.default && typeof m.default.post === "function" && typeof m.default.del === "function") {
        restAPI = m.default as RestAPI;
        log("Found REST API on default export via broad scan");
        return restAPI;
      }
    }
  } catch {
    // ignore
  }

  log("REST API not found");
  return undefined;
}

function isOwnMessage(channelId: string, messageId: string): boolean {
  try {
    const message = messageStore.getMessage(channelId, messageId);
    const currentUserId = authenticationStore.getId();
    const own = Boolean(
      message &&
        message.author?.id &&
        currentUserId &&
        message.author.id === currentUserId
    );
    log("isOwnMessage", { channelId, messageId, own, currentUserId, authorId: message?.author?.id });
    return own;
  } catch (error) {
    log("Could not verify message ownership", error);
    return false;
  }
}

/* -------------------------------------------------------------------------- */
/*                            Silent-delete core                              */
/* -------------------------------------------------------------------------- */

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
    if (!api) throw new Error("REST API unavailable");

    log("Sending replacement via nonce", { channelId, originalId: messageId });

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

    log("Replacement sent", { channelId, originalId: messageId, replacementId });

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

    // Best-effort cleanup of the replacement if it was created.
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

/* -------------------------------------------------------------------------- */
/*                          Module discovery & patching                        */
/* -------------------------------------------------------------------------- */

function scanAndPatch(): number {
  let found = 0;
  let newlyPatched = 0;

  try {
    // Find modules where `deleteMessage` is either a direct property or on the default export.
    const filter = withProps<MessageActionsModule>("deleteMessage").or(
      withDefaultExport(withProps<MessageActionsModule>("deleteMessage"))
    );

    const matches = lookupModules(filter);

    for (const [mod, moduleId] of matches) {
      if (!mod || typeof mod !== "object") continue;

      // Determine the object that actually owns `deleteMessage`.
      let target: any = mod;
      let actions = mod as Partial<MessageActionsModule>;

      if (typeof actions.deleteMessage !== "function") {
        const defaultExport = (mod as { default?: unknown }).default;
        if (
          defaultExport &&
          typeof (defaultExport as Partial<MessageActionsModule>).deleteMessage ===
            "function"
        ) {
          target = defaultExport;
          actions = defaultExport as Partial<MessageActionsModule>;
        } else {
          continue;
        }
      }

      found++;

      if (unpatches.has(target)) continue;

      try {
        const unpatch = instead(
          target,
          "deleteMessage",
          async (args, original) => {
            log("HOOK REACHED", { moduleId, args });

            const [channelId, messageId] = args;

            if (
              typeof channelId !== "string" ||
              typeof messageId !== "string"
            ) {
              log("Invalid args, falling back", args);
              return original(...args);
            }

            if (!isOwnMessage(channelId, messageId)) {
              log("Not our message, falling back");
              return original(...args);
            }

            log("Intercepted own-message deletion", {
              moduleId,
              channelId,
              messageId,
            });

            const success = await silentDeleteMessage(channelId, messageId);

            if (success) {
              log("Silent deletion succeeded, suppressing original delete");
              return;
            }

            // ----------------------------------------------------------------
            // FALLBACK DISABLED FOR DEBUGGING
            // ----------------------------------------------------------------
            // The line below is intentionally commented out so you can see
            // exactly which error prevented the silent-delete sequence.
            // Re-enable it once the exploit is working.
            //
            // log("Falling back to normal deletion", messageId);
            // return original(...args);

            log(
              "Silent deletion FAILED and fallback is disabled. " +
                "The message will remain visible."
            );
            // Returning nothing leaves the original message intact.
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

/* -------------------------------------------------------------------------- */
/*                                  Plugin                                    */
/* -------------------------------------------------------------------------- */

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

    for (const [, unpatch] of unpatches) {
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
