import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

test('public branding is HELATRAK with correctly sized install icons', async () => {
  const read = (file) => readFile(new URL('../'+file, import.meta.url))
  const manifest = JSON.parse(await read('public/manifest.webmanifest'))
  assert.equal(manifest.name, 'HELATRAK')
  assert.equal(manifest.id, '/')
  assert.match((await read('index.html')).toString(), /<title>HELATRAK/)
  assert.match((await read('public/offline.html')).toString(), /HELATRAK/)
  const legacyFavicon = (await read('public/favicon.svg')).toString()
  assert.ok(legacyFavicon.includes('<title>HELATRAK</title>'))
  assert.ok(legacyFavicon.includes((await read('public/brand-mark.png')).toString('base64')))
  assert.ok((await read('public/offline.html')).toString().includes('src="/brand-mark.png"'))
  for (const icon of manifest.icons) {
    const bytes = await read('public'+icon.src)
    assert.equal(bytes.subarray(1,4).toString(), 'PNG')
    assert.equal(icon.sizes, bytes.readUInt32BE(16)+'x'+bytes.readUInt32BE(20))
  }
})
