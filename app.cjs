'use strict'

const path = require('node:path')
const { pathToFileURL } = require('node:url')

const bindTarget = process.env.PORT || 'passenger'
const appUrl = pathToFileURL(path.join(__dirname, 'src', 'app.js')).href

import(appUrl)
  .then((mod) => {
    const app = mod.default
    const server = app.listen(bindTarget, () => {
      console.log(`Yetiwize API listening (cjs, node ${process.version})`)
    })
    server.on('error', (err) => {
      console.error('Yetiwize API listen failed:', err.code || err.message)
      process.exit(1)
    })
  })
  .catch((err) => {
    console.error('Yetiwize API failed to load:', err && err.message ? err.message : err)
    process.exit(1)
  })
