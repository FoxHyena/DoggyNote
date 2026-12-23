import { Show } from 'solid-js'
import type { Card } from '@doggynote/core'
import { extensionNotifies, isExtensionCard, isFollowing, type ExtensionContent } from '../state/extensionFrames.ts'
import { follow } from '../state/extensionNotify.ts'
import { Icon } from './icons.tsx'

/** Only on a card whose extension sends notifications, or that this person already chose, so they can stop it. */
export function NotifyMeMenuItem(props: { card: Card | undefined; run: (act: () => void) => void }) {
  const id = () => props.card?.id ?? '', on = () => isFollowing(id())
  const can = () => isExtensionCard(props.card) && (on() || extensionNotifies(String((props.card!.content as unknown as ExtensionContent).extension)))
  return <Show when={can()}>
    <button class="menu-item" role="menuitem" data-testid="notify-me" onClick={() => { const card = id(), to = !on(); props.run(() => void follow(card, to)) }}><Icon name={on() ? 'bellOff' : 'bell'} size={18} />{on() ? 'Stop notifying me' : 'Notify me'}</button>
  </Show>
}
