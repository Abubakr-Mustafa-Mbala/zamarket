import test from 'node:test'
import assert from 'node:assert/strict'
import { sized, originalOf, variantPath } from '../src/lib/img.js'

const O = 'https://nwigwmnkmmwhgnvrzhdd.supabase.co/storage/v1/object/public/product-images/2026-12-08/ef68f8cb.jpg'

test('cards get the 480 copy, big photos the 1080 copy, and each maps back to its original', () => {
  const c = sized(O)
  assert.equal(c, 'https://nwigwmnkmmwhgnvrzhdd.supabase.co/storage/v1/object/public/product-images/v/480/2026-12-08/ef68f8cb.jpg.webp')
  assert.equal(sized(O, 'big'), c.replace('/v/480/', '/v/1080/'))
  assert.equal(originalOf(c), O)
  assert.equal(originalOf(sized(O, 'big')), O)
})

test('the copy is stored exactly where the page looks for it', () => {
  assert.ok(sized(O).endsWith('/product-images/' + variantPath('2026-12-08/ef68f8cb.jpg', 480)))
})

test('blog photos too; anything else is left alone', () => {
  assert.match(sized('https://x.supabase.co/storage/v1/object/public/blog-media/articles/2026-12/a.png'), /blog-media\/v\/480\/articles\/2026-12\/a\.png\.webp$/)
  for (const u of [undefined, '', '/favicon.svg', 'blob:abc', 'https://example.com/a.jpg', sized(O), O + '?trim=1',
    'https://x.supabase.co/storage/v1/object/public/video-sounds/a.mp3', 'https://x.supabase.co/storage/v1/object/public/product-images/a.gif']) {
    assert.equal(sized(u), u)
  }
  assert.equal(originalOf(O), null)
})
