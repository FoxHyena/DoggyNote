import './style.css'

// A treat jar everyone on the board shares. Change anything: the preview updates when you save.
// Hover over `dn` in your editor to see what each part does.

const app = /** @type {HTMLElement} */ (document.getElementById('app'))
const jar = document.createElement('p')
const give = document.createElement('button')
const note = document.createElement('small')
give.textContent = 'Give a treat'
app.append(jar, give, note)
let news = ''

// Draw what's saved. Runs at the start, and after every change by anyone.
dn.on = () => {
  jar.textContent = `Treats: ${dn.data.treats ?? 0}`
  note.textContent = news || (dn.active ? '' : 'Double-click or double-tap to use')
}

give.onclick = () => {
  const treats = (dn.data.treats ?? 0) + 1
  dn.set({ treats }, `Treats: ${treats}`) // saved, for everyone
  dn.broadcast('treat') // only for who's here now
}

dn.onMessage = (message) => {
  if (message !== 'treat') return
  news = 'Someone gave a treat!'
  dn.on()
  setTimeout(() => { news = ''; dn.on() }, 3000)
}
