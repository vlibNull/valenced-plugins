export interface Settings {
	/** Toggle the plugin on or off... **/
	pluginEnabled: boolean
	/** Text the message is replaced with before it is deleted. */
	replacementText: string
	/** Extra wait (ms) after the replacement is visible, before deleting it. */
	deleteDelay: number
	/** Send the replacement as a silent message so mentions don't ping. */
	suppressNotifications: boolean
	/** Also delete the original message server-side (otherwise it comes back on reload). */
	deleteOriginal: boolean
	/** If the silent sequence fails, delete normally (which message loggers can capture). */
	fallbackToNormalDelete: boolean
	/** Log every step to the console. */
	debug: boolean
}

export const DefaultSettings: Settings = {
	pluginEnabled: true,
	replacementText: '** **',
	deleteDelay: 100,
	suppressNotifications: true,
	deleteOriginal: true,
	fallbackToNormalDelete: false,
	debug: false,
}

export const MaxDeleteDelay = 1000
