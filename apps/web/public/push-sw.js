// Shows notifications while DoggyNote is closed. It never touches page loads or caching.
self.addEventListener('push', (event) => {
  const message = event.data.json()
  event.waitUntil(self.registration.showNotification(message.title, { body: message.body, tag: message.tag, icon: '/icons/icon-192.png', data: { board: message.board } }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const { board } = event.notification.data
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    // Not a share link or the guides, which are other pages on this site.
    const app = windows.find((client) => new URL(client.url).pathname === '/')
    if (!app) return self.clients.openWindow(board ? `/#/b/${encodeURIComponent(board)}` : '/')
    if (board) app.postMessage({ type: 'open-board', board })
    await app.focus()
  })())
})
