
import { ActionSheetActionCreators } from '@valenced/discord/actions'
import { Design } from '@valenced/discord/design'
import { getModules } from '@valenced/modules/finders'
import { withName } from '@valenced/modules/finders/filters'
import { instead } from '@valenced/patcher'
import type { FC, ReactElement, ReactNode } from 'react'

const { ActionSheet, ActionSheetRow } = Design

type MessageActionSheet = FC<{
    message: { id: string }
    channel: { id: string }
}>

type Element = ReactElement<{
    children?: ReactNode
    label?: ReactNode
    onPress?: (...args: any[]) => unknown
}>

function findActionSheet(element: unknown): Element | undefined {
    if (!element || typeof element !== 'object') return

    if (Array.isArray(element)) {
        for (const child of element) {
            const found = findActionSheet(child)
            if (found) return found
        }
        return
    }

    const node = element as Element

    if (node.type === ActionSheet) return node

    return findActionSheet(node.props?.children)
}

function markRegularDelete(
    element: unknown,
    onNormalDelete: () => void,
): void {
    if (!element || typeof element !== 'object') return

    if (Array.isArray(element)) {
        for (const child of element) {
            markRegularDelete(child, onNormalDelete)
        }
        return
    }

    const node = element as Element

    if (
        node.type === ActionSheetRow &&
        typeof node.props.label === 'string' &&
        /delete/i.test(node.props.label) &&
        typeof node.props.onPress === 'function'
    ) {
        const originalOnPress = node.props.onPress

        node.props.onPress = function (this: unknown, ...args: any[]) {
            onNormalDelete()
            return Reflect.apply(originalOnPress, this, args)
        }

        return
    }

    markRegularDelete(node.props?.children, onNormalDelete)
}

export function patchMessageActionSheet(
    onSilentDelete: (channelId: string, messageId: string) => void,
    onNormalDelete: (channelId: string, messageId: string) => void,
) {
    let unpatch: (() => void) | undefined

    const unsubscribe = getModules(
        withName<MessageActionSheet>('LongPressMessageActionSheet'),
        mod => {
            const module = mod as { default: MessageActionSheet }

            unpatch = instead(module, 'default', (args, original) => {
                const tree = Reflect.apply(original, undefined, args) as Element
                const [{ message, channel }] = args

                const sheet = findActionSheet(tree)
                if (!sheet) return tree

		markRegularDelete(sheet.props.children, () => {
			onNormalDelete(channel.id, message.id)
		})

                const children = [sheet.props.children].flat().filter(Boolean)

                children.push(
                    <ActionSheetRow.Group>
                        <ActionSheetRow
                            label="Silent Delete"
                            onPress={() => {
                                ActionSheetActionCreators.hideActionSheet()
                                onSilentDelete(channel.id, message.id)
                            }}
                        />
                    </ActionSheetRow.Group>,
                )

                sheet.props.children = children

                return tree
            })
        },
        { returnNamespace: true },
    )

    return () => {
        unsubscribe()
        unpatch?.()
    }
}

