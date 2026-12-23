import assert from 'node:assert/strict'
import { test } from 'node:test'
import { corsOriginOption } from '../src/lib/cors.js'

function check(option, origin) {
  return new Promise((resolve, reject) => {
    option(origin, (err, allow) => (err ? reject(err) : resolve(allow)))
  })
}

test('CORS treats yetiwize.com and www as the same storefront', async () => {
  const option = corsOriginOption('https://yetiwize.com')
  assert.equal(await check(option, 'https://yetiwize.com'), true)
  assert.equal(await check(option, 'https://www.yetiwize.com'), true)
  assert.equal(await check(option, 'https://evil.example'), false)
})

test('CORS keeps an explicit comma list and still pairs www', async () => {
  const option = corsOriginOption('https://yetiwize.com,https://www.yetiwize.com')
  assert.equal(await check(option, 'https://www.yetiwize.com'), true)
  assert.equal(await check(option, undefined), true)
})
