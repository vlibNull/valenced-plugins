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

type Element = ReactElement<{ children?: ReactNode }>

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

export function patchMessageActionSheet(
    isEnabled: () => boolean,
    toggle: () => void,
) {
    let unpatch: (() => void) | undefined

    const unsubscribe = getModules(
        withName<MessageActionSheet>('LongPressMessageActionSheet'),
        mod => {
            const module = mod as { default: MessageActionSheet }

            unpatch = instead(module, 'default', (args, original) => {
                const tree = Reflect.apply(original, undefined, args) as Element

                const sheet = findActionSheet(tree)
                if (!sheet) return tree

                const enabled = isEnabled()
                const children = [sheet.props.children].flat().filter(Boolean)

                children.push(
                    <ActionSheetRow.Group>
                        <ActionSheetRow
                            label={
                                enabled
                                    ? 'Disable Silent Delete'
                                    : 'Enable Silent Delete'
                            }
                            onPress={() => {
                                ActionSheetActionCreators.hideActionSheet()
                                toggle()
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
