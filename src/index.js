import { pathToFileURL } from 'node:url'
import path from 'node:path'
import app from './app.js'
import { startJobs } from './lib/jobs.js'
import { endStreams } from './lib/order-stream.js'

const port = Number(process.env.PORT) || 4000

const isDirectRun =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

let server

if (isDirectRun) {
  server = app.listen(port, '0.0.0.0', () => {
    console.log(`Yetiwize API listening on port ${port}`)
  })
  startJobs()

  const shutdown = (signal) => {
    console.log(`${signal} received, closing server`)
    endStreams()
    server.close((err) => {
      if (err) {
        console.error(err)
        process.exit(1)
      }
      process.exit(0)
    })
    setTimeout(() => {
      console.error('Forced shutdown after timeout')
      process.exit(1)
    }, 10_000).unref()
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))
}

export default app