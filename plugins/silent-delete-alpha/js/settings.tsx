import Page from '@valenced/components/Page'
import TableRowAssetIcon from '@valenced/components/TableRowAssetIcon'
import { Design } from '@valenced/discord/design'
import { ScrollView } from 'react-native'
import { DefaultSettings, MaxDeleteDelay } from './shared'
import type { PluginSettingsComponent } from '@valenced/plugins/types'
import type { ComponentProps } from 'react'
import type { Settings } from './shared'

const {
	Slider,
	Stack,
	TableRow,
	TableRowGroup,
	TableSwitchRow,
	Text,
	TextInput,
} = Design

type Props = ComponentProps<PluginSettingsComponent<{ jsonStorage: Settings }>>

export default function SettingsComponent({
	api: { jsonStorage: storage },
}: Props) {
	const setting = <K extends keyof Settings>(key: K): Settings[K] =>
		storage.use(x => key in x)?.[key] ?? DefaultSettings[key]

	const deleteDelay = setting('deleteDelay')

	return (
		<Page>
			<ScrollView keyboardShouldPersistTaps="handled">
				<Stack spacing={24}>
					<TableRowGroup title="Replacement">
						<TextInput
							label="Replacement text"
							placeholder={DefaultSettings.replacementText}
							defaultValue={setting('replacementText')}
							onChange={replacementText => {
								if (replacementText.trim().length > 0)
									storage.set({ replacementText })
							}}
						/>
						<TableRow
							icon={<TableRowAssetIcon name="ClockIcon" />}
							label="Delete delay"
							trailing={
								<Text variant="text-sm/medium" color="text-muted">
									{deleteDelay} ms
								</Text>
							}
							subLabel={
								<Stack spacing={8}>
									<Text variant="text-xs/medium" color="text-muted">
										How long the replacement stays before it is deleted.
									</Text>
									<Slider
										step={50}
										minimumValue={0}
										maximumValue={MaxDeleteDelay}
										value={deleteDelay}
										onValueChange={deleteDelay => storage.set({ deleteDelay })}
									/>
								</Stack>
							}
						/>
						<TableSwitchRow
							icon={<TableRowAssetIcon name="BellSlashIcon" />}
							label="Suppress notifications"
							subLabel="Don't ping people mentioned in the replaced message."
							value={setting('suppressNotifications')}
							onValueChange={suppressNotifications =>
								storage.set({ suppressNotifications })
							}
						/>
					</TableRowGroup>
					<TableRowGroup title="Deletion">
						<TableSwitchRow
                                                     icon={<TableRowAssetIcon name="TerminalIcon" />}
                                                     label="Toggle SilentDelete"
                                                     value={setting('pluginEnabled')}
                                                     onValueChange={pluginEnabled => storage.set({ pluginEnabled })}
                                                />
						<TableSwitchRow
							icon={<TableRowAssetIcon name="TrashIcon" />}
							label="Delete original"
							subLabel="Also delete the original message. If disabled, it returns after a restart."
							value={setting('deleteOriginal')}
							onValueChange={deleteOriginal => storage.set({ deleteOriginal })}
						/>
						<TableSwitchRow
							icon={<TableRowAssetIcon name="WarningIcon" />}
							label="Fall back to normal delete"
							subLabel="If the silent delete fails, delete normally. Message loggers can capture this."
							value={setting('fallbackToNormalDelete')}
							onValueChange={fallbackToNormalDelete =>
								storage.set({ fallbackToNormalDelete })
							}
						/>
					</TableRowGroup>
					<TableRowGroup title="Advanced">
						<TableSwitchRow
							icon={<TableRowAssetIcon name="TerminalIcon" />}
							label="Debug logging"
							value={setting('debug')}
							onValueChange={debug => storage.set({ debug })}
						/>
					</TableRowGroup>
				</Stack>
			</ScrollView>
		</Page>
	)
}
