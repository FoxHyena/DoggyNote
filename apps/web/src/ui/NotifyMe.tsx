import { Show } from 'solid-js'
import type { Card } from '@doggynote/core'
import { extensionCan, isExtensionCard, isFollowing, type ExtensionContent } from '../state/extensionFrames.ts'
import { follow } from '../state/extensionNotify.ts'
import { Icon } from './icons.tsx'

/** Only on a card whose extension an admin has allowed to send notifications. */
export function NotifyMeMenuItem(props: { card: Card | undefined; run: (act: () => void) => void }) {
  const id = () => props.card?.id ?? '', on = () => isFollowing(id())
  const can = () => isExtensionCard(props.card) && extensionCan(String((props.card!.content as unknown as ExtensionContent).extension), 'notify')
  return <Show when={can()}>
    <button class="menu-item" role="menuitem" data-testid="notify-me" onClick={() => { const card = id(), to = !on(); props.run(() => void follow(card, to)) }}><Icon name={on() ? 'bellOff' : 'bell'} size={18} />{on() ? 'Stop notifying me' : 'Notify me'}</button>
  </Show>
}
