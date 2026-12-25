import app from './src/app.js'
import { startJobs } from './src/lib/jobs.js'
import { endStreams } from './src/lib/order-stream.js'

const bindTarget = process.env.PORT || 'passenger'

function attachShutdown(server) {
  const shutdown = (signal) => {
    console.log(`${signal} received, closing Yetiwize API`)
    endStreams()
    server.close((err) => {
      if (err) {
        console.error('Yetiwize API close error:', err.message)
        process.exit(1)
      }
      process.exit(0)
    })
    setTimeout(() => {
      console.error('Yetiwize API forced shutdown after timeout')
      process.exit(1)
    }, 10000).unref()
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))
}

const server = app.listen(bindTarget, () => {
  console.log(`Yetiwize API listening (node ${process.version})`)
})

server.on('error', (err) => {
  console.error('Yetiwize API listen failed:', err.code || err.message)
  process.exit(1)
})

attachShutdown(server)
startJobs()

export default app
