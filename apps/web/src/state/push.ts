import { createSignal } from 'solid-js'
import { api } from './api.ts'
import { isTauri } from './platform.ts'
import { user } from './session.ts'
import { openBoard } from './ui.ts'

// Notifications on this device, through the browser's push service. The Mac app's
// web view has none, and iPhones only offer them once DoggyNote is on the Home Screen.

/** Who turned them on in this browser, so another account signing in here doesn't inherit them. */
const OWNER_KEY = 'doggynote.push'

/** 'unavailable' hides the control: this browser or this server can't do it. */
export const [pushState, setPushState] = createSignal<'unavailable' | 'off' | 'on'>('unavailable')
let serverKey = ''
let listening = false

const base64url = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

async function register() {
  await navigator.serviceWorker.register('/push-sw.js')
  const { pushManager } = await navigator.serviceWorker.ready
  let subscription = await pushManager.getSubscription()
  const key = subscription?.options.applicationServerKey
  // Made for an earlier server key: the push service would refuse our messages.
  if (subscription && key && base64url(key) !== serverKey) { await subscription.unsubscribe(); subscription = null }
  subscription ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: serverKey })
  await api('/api/push/device', { method: 'POST', json: subscription.toJSON() })
}

/** After signing in. Registers again if this person had them on: the browser may have renewed its address, and the session is new. */
export async function startPush() {
  if (isTauri || !('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return
  if (!listening) navigator.serviceWorker.addEventListener('message', (event) => { if (event.data?.type === 'open-board') openBoard(event.data.board) })
  listening = true
  const { key } = await api<{ key: string | null }>('/api/push/key')
  if (!key) return
  serverKey = key
  const on = localStorage.getItem(OWNER_KEY) === user()?.id && Notification.permission === 'granted'
  // On only once the server has this device: if registering fails, the switch says Off and can be tried again.
  setPushState('off')
  if (!on) return
  await register()
  setPushState('on')
}

/** Call straight from a tap: browsers only ask for permission then. */
export async function turnOnPush() {
  if (await Notification.requestPermission() !== 'granted') throw new Error('Notifications are blocked. Allow them for DoggyNote in your browser or phone settings, then try again.')
  await register()
  localStorage.setItem(OWNER_KEY, user()!.id)
  setPushState('on')
}

export async function turnOffPush() {
  const subscription = await (await navigator.serviceWorker.ready).pushManager.getSubscription()
  if (subscription) {
    await api('/api/push/device', { method: 'DELETE', json: { endpoint: subscription.endpoint } })
    await subscription.unsubscribe()
  }
  localStorage.removeItem(OWNER_KEY)
  setPushState('off')
}

export const testPush = () => api('/api/push/test', { method: 'POST', json: {} })
