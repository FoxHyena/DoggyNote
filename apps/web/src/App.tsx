import { enterBoard } from './state/keyboardNav.ts'
import { ChatPanel } from './ui/ChatPanel.tsx'
import { openChatFromLocation, startChatRuntime } from './state/chats.ts'
import { StickerTray } from './ui/StickerTray.tsx'
import { Collaborators } from './ui/Collaboration.tsx'
import { StickerControls } from './ui/StickerControls.tsx'
import { Match, Show, Switch, createEffect, createSignal, on, onCleanup, onMount } from 'solid-js'
import { COPY } from '@doggynote/theme'
import * as doc from './state/doc.ts'
import { createTheme } from './theme.ts'
import { Canvas } from './canvas/Canvas.tsx'
import { startPublished } from './state/extensionFrames.ts'
import { SmartCardPicker } from './ui/SmartCardPicker.tsx'
import { Toolbar } from './ui/Toolbar.tsx'
import { TopBar } from './ui/TopBar.tsx'
import { ConnectBanner, SelectionBar } from './ui/SelectionBar.tsx'
import { TrashPanel } from './ui/TrashPanel.tsx'
import { Loader } from './ui/Loader.tsx'
import { Login } from './ui/Login.tsx'
import { AccountMenu, SyncStatus } from './ui/AccountMenu.tsx'
import { ShareButton } from './ui/ShareDialog.tsx'
import { BoardActions } from './ui/BoardActions.tsx'
import { CanvasControls } from './ui/CanvasControls.tsx'
import { installShortcuts } from './ui/shortcuts.ts'
import { boardId, endEdit, openBoard, rememberedBoard } from './state/ui.ts'
import { noteMarkdown, type Card, type Id, type Obj } from '@doggynote/core'
import { openAccountStorage, checkSession, watchAccountChanges } from './state/session.ts'
import { startSync } from './state/sync.ts'
import { installLinkHandler } from './state/platform.ts'
import { Viewer } from './Viewer.tsx'
import { Capture } from './Capture.tsx'
import { isTauri } from './state/platform.ts'
import { syncNow } from './state/sync.ts'
import { FetchPalette } from './ui/Fetch.tsx'
import { Diagnostics } from './ui/Diagnostics.tsx'
import { UpdateToast } from './ui/UpdateToast.tsx'
import { ToyboxButton, ToyboxPanel, setToyboxOpen } from './ui/ToyboxPanel.tsx'
import { CommentsPanel } from './ui/CommentsPanel.tsx'
import { Toast } from './ui/Toast.tsx'
import { ensureToybox, toyboxId } from './state/toybox.ts'
import { captureLaunch, takeLaunch } from './state/launch.ts'
import { addText } from './canvas/paste.ts'
import { showToast } from './state/toast.ts'
import { startUpdateChecks } from './state/updates.ts'
import { startPush } from './state/push.ts'
import { paletteOpen, setPaletteOpen } from './state/ui.ts'
import { Icon } from './ui/icons.tsx'
import { Signup } from './ui/Signup.tsx'
import { EditInvite } from './ui/EditInvite.tsx'
import { BoardNavigation } from './ui/BoardNavigation.tsx'
import { canEditBoard, canManageBoard, canReadBoard, homeBoardId } from './state/access.ts'
import { installNativeSave } from './state/lifecycle.ts'
import { ExitSaveDialog } from './ui/ExitSaveDialog.tsx'
import { EditDock } from './ui/EditDock.tsx'
import { MobileDock, MobileStickerButton } from './ui/MobileDock.tsx'
import { phone } from './state/device.ts'
import { installClipboard } from './state/clipboard.ts'
import { isPreviewBoard } from './state/preview.ts'
import { ProposalBanner } from './ui/ProposalBanner.tsx'
import { startBoardInbox, setInboxTab } from './state/boardInbox.ts'
import { ClipperConnect } from './ui/ClipperConnect.tsx'

/** The board can be edited now: you may edit it, and no agent proposal is being previewed. */
const editable = () => canEditBoard(boardId()) && !doc.previewing()

export default function Root() {
  installLinkHandler()
  captureLaunch()
  if (location.pathname === '/clipper/connect') return <ClipperConnect />
  const invitation = location.pathname.match(/^\/(signup|reset)\/([^/]+)/)
  if (invitation) return <Signup token={decodeURIComponent(invitation[2])} mode={invitation[1] === 'reset' ? 'reset' : 'signup'} />
  const join = location.pathname.match(/^\/join\/([^/]+)/)
  if (join) return <EditInvite token={decodeURIComponent(join[1])} />
  const joinQuery = new URLSearchParams(location.search).get('join')
  if (joinQuery) return <EditInvite token={joinQuery} />
  const share = location.pathname.match(/^\/s\/([^/]+)/)
  if (share) return <Viewer token={decodeURIComponent(share[1])} />
  if (location.hash.startsWith('#/capture')) return <Capture />
  return <EditorApp />
}

type Phase = 'checking' | 'login' | 'booting' | 'storage-error' | 'ready'

function EditorApp() {
  const theme = createTheme()
  const [phase, setPhase] = createSignal<Phase>('checking')
  const [signedOut, setSignedOut] = createSignal(false)
  let booted = false

  // A board made or shared since the last sync isn't here yet: fetch before calling it unavailable.
  const [fetchingBoard, setFetchingBoard] = createSignal<Id | null>(null)
  createEffect(on(boardId, (id) => {
    if (!booted || (doc.getBoard(id) && canReadBoard(id)) || isPreviewBoard(id)) return setFetchingBoard(null)
    setFetchingBoard(id)
    // Queued uploads are part of a sync, so don't wait for all of it.
    void Promise.race([syncNow(), new Promise((done) => setTimeout(done, 10_000))]).finally(() => setFetchingBoard((now) => (now === id ? null : now)))
  }, { defer: true }))

  async function boot() {
    setPhase('booting')
    if (!booted) {
      // Warm the editor so the first note opens instantly, and so notes stay
      // editable offline (the chunk can't be fetched then). Viewers never load it.
      void import('./editor/codemirror.ts')
      let ready: Promise<void>
      try {
        await openAccountStorage()
        await doc.load({ persist: true, readOnly: false })
        ready = (await startSync({ onSignedOut: () => setSignedOut(true) })).ready
      } catch {
        setPhase('storage-error')
        return
      }
      booted = true
      // Quick captures land on the server; pull them in right away.
      if (isTauri) void import('@tauri-apps/api/event').then(({ listen }) => listen('toybox-captured', () => void syncNow()))
      // Permissions and the personal home are established before showing cached content.
      await ready
      void startChatRuntime().catch(() => {})
      doc.setWriteGuard((object) => canEditBoard(object.kind === 'board' ? object.id : object.boardId))
      if (!location.hash && boardId() === 'home' && !rememberedBoard()) openBoard(homeBoardId())
      // The remembered board may have been deleted. Only decide once the first
      // sync has had its say, or a slow pull would bounce us home.
      void ready.then(() => {
        if (!doc.getBoard(boardId()) || !canReadBoard(boardId())) openBoard(homeBoardId())
        migrateNotesToMarkdown()
        ensureToybox()
        openLaunchIntent()
        openChatFromLocation()
      })
    }
    setSignedOut(false)
    setPhase('ready')
    startUpdateChecks()
    // After every sign-in, not only the first: a device's notifications belong to the session just made.
    void startPush().catch(() => {})
  }

  createEffect(() => { if (phase() === 'ready') onCleanup(startPublished()) })

  onMount(async () => {
    const s = await checkSession()
    if (s === 'anon') setPhase('login')
    else await boot()
  })

  onMount(() => {
    const sessionOff = watchAccountChanges()
    const inboxOff = startBoardInbox()
    const off = installShortcuts({ get readOnly() { return !editable() } })
    const clipOff = installClipboard({ get readOnly() { return !editable() } })
    let nativeOff: (() => void) | undefined
    let disposed = false
    void installNativeSave().then((cleanup) => { if (disposed) cleanup(); else nativeOff = cleanup }).catch(console.warn)
    // Don't lose an in-progress edit when the window goes away.
    const save = () => {
      endEdit()
      doc.journalDocument()
      void doc.flush().catch(() => {})
    }
    const onVis = () => document.visibilityState === 'hidden' && save()
    window.addEventListener('pagehide', save)
    document.addEventListener('visibilitychange', onVis)
    onCleanup(() => {
      disposed = true
      nativeOff?.()
      off()
      clipOff()
      sessionOff()
      inboxOff()
      window.removeEventListener('pagehide', save)
      document.removeEventListener('visibilitychange', onVis)
    })
  })

  return (
    <Switch>
      <Match when={phase() === 'checking' || phase() === 'booting'}>
        <Loader />
      </Match>
      <Match when={phase() === 'storage-error'}>
        <main class="gone" role="alert">
          <h1>Local storage is unavailable</h1>
          <p>DoggyNote needs browser storage to open your boards and keep edits safe. Allow storage for this site, then try again.</p>
          <button class="primary-btn" onClick={() => void boot()}>Retry</button>
        </main>
      </Match>
      <Match when={phase() === 'login'}>
        <Login onLogin={() => void boot()} />
      </Match>
      <Match when={phase() === 'ready'}>
        <div class="app" classList={{ 'read-only': !editable(), phone: phone() }}>
          <Show when={(canReadBoard(boardId()) || isPreviewBoard(boardId())) && doc.getBoard(boardId())}>
            <button class="bar-btn skip-board" onClick={() => {
              document.querySelector<HTMLElement>('.viewport')?.focus({ preventScroll: true })
              if (editable()) enterBoard()
            }}>Skip to board</button>
          </Show>
          <TopBar
            navigation
            readOnly={!editable()}
            left={<Show when={!phone()}><BoardNavigation /></Show>}
            status={<SyncStatus />}
            permission={<Show when={!canManageBoard(boardId())}><span class="share-permission" data-testid="board-permission">{canEditBoard(boardId()) ? 'Can edit' : 'View only'}</span></Show>}
            right={
              <>
                <Show when={!phone()}>
                  <button class="icon-btn" data-testid="open-fetch" aria-label={`${COPY.search} (⌘K)`} data-tooltip={`${COPY.search} (⌘K)`} onClick={() => setPaletteOpen(true)}><Icon name="search" /></button>
                  <ToyboxButton />
                </Show>
                <Collaborators />
                <BoardActions boardId={boardId()} primary={<ShareButton boardId={boardId()} />} />
                <AccountMenu mode={theme.mode()} onThemeChange={theme.setMode} />
              </>
            }
          />
          <Show when={editable() && !phone()}><Toolbar /></Show>
          <main class="stage">
            <Show when={(canReadBoard(boardId()) || isPreviewBoard(boardId())) && doc.getBoard(boardId())} fallback={<Show when={fetchingBoard() !== boardId()} fallback={<div class="gone" role="status"><p>{COPY.loading}</p></div>}><div class="gone"><h1>This board is unavailable</h1><p>Your access may have changed. Your other boards are still available.</p><button class="primary-btn" onClick={() => openBoard(homeBoardId())}>My Doghouse</button></div></Show>}>
              <Canvas readOnly={!editable()} />
            </Show>
            <Show when={editable()}><SmartCardPicker /><SelectionBar /><StickerTray /><StickerControls /><Show when={phone()}><MobileStickerButton /></Show><ConnectBanner /><TrashPanel /></Show>
            <CanvasControls readOnly={!editable()} />
            <ToyboxPanel />
            <CommentsPanel readOnly={!editable()} />
            <ProposalBanner />
            <Toast />
          </main>
          <Show when={phone() && !doc.previewing()}><MobileDock readOnly={!editable()} /></Show>
        </div>
        <Show when={paletteOpen()}>
          <FetchPalette />
        </Show>
        <ChatPanel />
        <EditDock />
        <ExitSaveDialog />
        <Diagnostics />
        <UpdateToast />
        <Show when={signedOut()}>
          <div class="dialog-backdrop">
            <Login onLogin={() => void boot()} />
          </div>
        </Show>
      </Match>
    </Switch>
  )
}

/** A share from another app goes in the Inbox; the home-screen shortcut opens it. */
function openLaunchIntent() {
  const launch = takeLaunch()
  const inbox = toyboxId()
  if (launch.share && inbox) {
    addText(launch.share, { x: 0, y: 0 }, inbox, launch.title)
    showToast(COPY.fetchedToInbox)
  }
  if (launch.inbox) setToyboxOpen(true)
  if (launch.boardInbox && canReadBoard(launch.boardInbox) && doc.getBoard(launch.boardInbox)) {
    openBoard(launch.boardInbox)
    setInboxTab('board')
    setToyboxOpen(true)
  }
}

/**
 * One-time move from the old ProseMirror note format to markdown. Runs after
 * the first sync on every device; once one device has converted a note, the
 * others just receive the markdown. Not an undo step.
 */
function migrateNotesToMarkdown() {
  const patches: Record<Id, Partial<Obj>> = {}
  for (const o of Object.values(doc.objs)) {
    if (o.kind !== 'card' || o.type !== 'note' || o.purged) continue
    const c = o as Card<'note'>
    if (typeof (c.content as { md?: unknown } | undefined)?.md !== 'string') patches[c.id] = { content: { md: noteMarkdown(c) } } as Partial<Card>
  }
  if (Object.keys(patches).length) doc.silent(patches)
}
