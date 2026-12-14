import { ToastActionCreators } from '@valenced/discord/actions'
import { Stores } from '@valenced/discord/flux'
import { getModules } from '@valenced/modules/finders'
import { withProps } from '@valenced/modules/finders/filters'
import { instead } from '@valenced/patcher'
import SettingsComponent from './settings'
import { DefaultSettings } from './shared'
import type { DiscordModules } from '@valenced/discord/types'
import type { Settings } from './shared'
import { patchMessageActionSheet } from './actionsheet'

interface HttpRequest {
	url: string
	body?: unknown
	query?: Record<string, unknown>
}

interface HTTP {
	post(request: HttpRequest): Promise<{ body?: { id?: string } }>
	del(request: HttpRequest, callback?: unknown): Promise<unknown>
}

interface MessageRecord {
	id: string
	state: string
	author?: { id: string }
}

const MessageStore = () =>
	Stores.MessageStore as DiscordModules.Flux.Store<{
		getMessage(channelId: string, messageId: string): MessageRecord | undefined
	}>

const AuthenticationStore = () =>
	Stores.AuthenticationStore as DiscordModules.Flux.Store<{ getId(): string }>

/** DELETE /channels/:channel/messages/:message, and nothing deeper (reactions, etc.). */
const DELETE_MESSAGE_URL = /\/channels\/(\d+)\/messages\/(\d+)\/?(?:\?.*)?$/

/** Discord's SUPPRESS_NOTIFICATIONS message flag. */
const SUPPRESS_NOTIFICATIONS_FLAG = 1 << 12

const REPLACEMENT_WAIT_TIMEOUT = 3000
const REPLACEMENT_POLL_INTERVAL = 50
const ORIGINAL_DELETE_DELAY = 50

const sleep = (ms: number) =>
	new Promise<void>(resolve => setTimeout(resolve, ms))

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Resolves once the message is in the store, or `false` after the timeout. */
async function waitForMessage(channelId: string, messageId: string) {
	const deadline = Date.now() + REPLACEMENT_WAIT_TIMEOUT
	while (Date.now() < deadline) {
		if (MessageStore().getMessage(channelId, messageId)) return true
		await sleep(REPLACEMENT_POLL_INTERVAL)
	}
	return false
}

/** Only our own, fully sent messages are handled; everything else deletes normally. */
function isOwnSentMessage(channelId: string, messageId: string) {
	const record = MessageStore().getMessage(channelId, messageId)
	const me = AuthenticationStore().getId()
	return !!record && !!me && record.state === 'SENT' && record.author?.id === me
}

export default plugin<{ jsonStorage: Settings }>({
	jsonStorage: { load: true, default: DefaultSettings },
	start({ cleanup, jsonStorage: storage, plugin }) {
		let stopped = false
		const patched = new WeakSet<object>()
		/** Deletions in progress, so a double tap shares one silent delete. */
		const inFlight = new Map<string, Promise<unknown>>()
		const forcedSilentDeletes = new Set<string>()
		const normalDeleteRequests = new Set<string>()
		let httpModule: HTTP | undefined

		const deleteKey = (channelId: string, messageId: string) =>
    			`${channelId}:${messageId}`

		const settings = (): Settings => ({
			...DefaultSettings,
			...(storage.cache as Partial<Settings> | undefined),
		})
		const log = (...details: unknown[]) => {
			if (settings().debug) console.log('[SilentDelete]', ...details)
		}

		cleanup(() => {
			stopped = true
			inFlight.clear()
			forcedSilentDeletes.clear()
			normalDeleteRequests.clear()
		})

		cleanup(
 		   patchMessageActionSheet(
		        (channelId, messageId) => {
		            if (!httpModule) {
		                log('HTTP module not available for Silent Delete')
		                return
		            }

		            const key = deleteKey(channelId, messageId)

		            forcedSilentDeletes.add(key)

		            void httpModule
		                .del({
		                    url: `/channels/${channelId}/messages/${messageId}`,
		                })
		                .catch(error => {
		                    forcedSilentDeletes.delete(key)
		                    log('Long-press Silent Delete failed', error)
		                })
		        },
		        (channelId, messageId) => {
		            normalDeleteRequests.add(deleteKey(channelId, messageId))
		        },
		    ),
		)

		cleanup(
			getModules(withProps<{ HTTP: HTTP }>('HTTP'), ({ HTTP: http }) => {
				httpModule = http
				if (patched.has(http)) return
				patched.add(http)

				cleanup(
					instead(http, 'del', function (args, original) {
						const [request] = args
						const match =
						    !stopped &&
						    typeof request?.url === 'string' &&
						    DELETE_MESSAGE_URL.exec(request.url)

						if (!match) return Reflect.apply(original, this, args)

						const [, channelId, messageId] = match
						const key = deleteKey(channelId, messageId)

						if (normalDeleteRequests.delete(key)) {
						    log('Regular Delete - allowing normal deletion')
						    return Reflect.apply(original, this, args)
						}

						const forcedSilentDelete = forcedSilentDeletes.delete(
						    key,
						)

						if (!settings().pluginEnabled && !forcedSilentDelete) {
						    log('Plugin disabled - allowing normal deletion')
						    return Reflect.apply(original, this, args)
						}
						try {
							if (!isOwnSentMessage(channelId, messageId))
								return Reflect.apply(original, this, args)
						} catch (e) {
							log('Ownership check failed, deleting normally', e)
							return Reflect.apply(original, this, args)
						}

						const existing = inFlight.get(messageId)
						if (existing) return existing

						const normalDelete = () => Reflect.apply(original, this, args)
						const rawDelete = (url: string) =>
							Reflect.apply(original, this, [{ url }])

						const run = async () => {
							const s = settings()
							let replacementId: string | undefined

							try {
								log('Replacing', messageId)
								const response = await http.post({
									url: `/channels/${channelId}/messages`,
									body: {
										content: s.replacementText,
										flags: s.suppressNotifications
											? SUPPRESS_NOTIFICATIONS_FLAG
											: 0,
										mobile_network_type: 'unknown',
										// The collision: the replacement takes over the original's ID
										nonce: messageId,
										tts: false,
									},
								})

								replacementId = response.body?.id
								if (!replacementId)
									throw new Error('Replacement response had no message ID')

								const swapped = await waitForMessage(channelId, replacementId)
								log('Replacement visible:', swapped, replacementId)
								await sleep(s.deleteDelay)

								await rawDelete(
									`/channels/${channelId}/messages/${replacementId}`,
								)
								replacementId = undefined

								if (!s.deleteOriginal) return undefined

								await sleep(ORIGINAL_DELETE_DELAY)
								// Returns the real response to whoever asked for the delete
								return await normalDelete()
							} catch (e) {
								log('Silent delete failed', e)

								if (replacementId) {
									try {
										await rawDelete(
											`/channels/${channelId}/messages/${replacementId}`,
										)
									} catch (cleanupError) {
										log('Could not remove replacement', cleanupError)
									}
								}

								if (s.fallbackToNormalDelete) return normalDelete()

								plugin.reportError(e)
								ToastActionCreators.open('SILENT_DELETE_ERROR', {
									text: `Silent delete failed: ${errorText(e)}`,
									variant: 'critical',
								})
								throw e
							}
						}

						const promise = run().finally(() => inFlight.delete(messageId))
						inFlight.set(messageId, promise)
						return promise
					}),
				)
			}),
		)
	},
	SettingsComponent,
})
