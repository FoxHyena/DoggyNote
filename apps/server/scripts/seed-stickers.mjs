// Test-only D1/R2 sticker rows and files. No runtime fixture bypass exists in the Worker.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const files = fileURLToPath(new URL('../../web/e2e/fixtures/stickers/', import.meta.url))

export async function seedStickers(DB, BUCKET) {
  const put = async (id, size, file, mime) => {
    const bytes = readFileSync(join(files, file))
    await BUCKET.put(`${id}/${size}`, bytes, { httpMetadata: { contentType: mime } })
    await DB.prepare("INSERT INTO assets(id,size,mime,bytes,created_by,created_at) SELECT ?1,?2,?3,?4,id,1 FROM users WHERE username='rex'").bind(id, size, mime, bytes.length).run()
  }
  const addPack = (pack) => DB.prepare("INSERT INTO sticker_packs(name,title,manifest,upstream,updated_at) VALUES(?1,?2,?3,'[]',1)").bind(pack.name.toLowerCase(), pack.title, JSON.stringify(pack)).run()

  const stickers = Array.from({ length: 12 }, (_, i) => ({ assetId: `57a1c000-0000-4000-8000-${String(i).padStart(12, '0')}`, stickerId: `fixture_${i}`, packName: 'DoggyFixture', emoji: ['🐶','🐾','🦴'][i % 3], width: 256, height: 256, format: i === 1 ? 'tgs' : i === 2 ? 'webm' : 'static', available: true, keywords: ['dog', 'puppy', 'happy', `fixture ${i}`] }))
  await addPack({ name: 'DoggyFixture', title: 'Doggy daydreams', stickers })
  for (const [i, { assetId }] of stickers.entries()) await put(assetId, 'thumb', `${i}.png`, 'image/png')
  await put(stickers[1].assetId, 'full', 'animation.json', 'application/json')
  await put(stickers[2].assetId, 'full', 'animation.webm', 'video/webm')

  // A second, fully prepared pack with a short name unlike its title, for multi-pack suggestions.
  const parade = Array.from({ length: 6 }, (_, i) => ({ assetId: `57a1c000-0000-4000-8001-${String(i).padStart(12, '0')}`, stickerId: `parade_${i}`, packName: 'PuppyParade42x', emoji: '🐕', width: 256, height: 256, format: 'static', available: true, keywords: ['parade'] }))
  await addPack({ name: 'PuppyParade42x', title: 'Puppy parade', stickers: parade })
  for (const [i, { assetId }] of parade.entries()) await put(assetId, 'thumb', `${i + 3}.png`, 'image/png')
}
