/**
 * cPanel / Phusion Passenger startup file (Application startup file: app.js).
 *
 * CloudLinux Node.js Selector + Passenger loads this file and waits for
 * http.Server#listen(). Exporting the Express app without listen() causes a
 * spawn timeout and LiteSpeed 503. Passenger reverse-binds the first listen()
 * call; the numeric PORT value is ignored under Passenger.
 *
 * Local/standalone: npm start → src/index.js (this file is not loaded).
 */
let app

try {
  ;({ default: app } = await import('./src/app.js'))
} catch (error) {
  console.error(
    'GoCart API failed to load:',
    error instanceof Error ? error.message : String(error),
  )
  process.exit(1)
}

const passenger = globalThis.PhusionPassenger
const isPassenger = typeof passenger !== 'undefined'
const assignedPort = process.env.PORT

function attachShutdown(server) {
  const shutdown = (signal) => {
    console.log(`${signal} received, closing GoCart API`)
    server.close((err) => {
      if (err) {
        console.error('GoCart API close error:', err.message)
        process.exit(1)
      }
      process.exit(0)
    })
    setTimeout(() => {
      console.error('GoCart API forced shutdown after timeout')
      process.exit(1)
    }, 10_000).unref()
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))
}

if (isPassenger || assignedPort) {
  const bindTarget = assignedPort || 'passenger'
  const server = app.listen(bindTarget, () => {
    const mode = isPassenger ? 'Passenger' : 'PORT'
    console.log(`GoCart API listening (${mode}, node ${process.version})`)
  })

  server.on('error', (err) => {
    console.error('GoCart API listen failed:', err.code || err.message)
    process.exit(1)
  })

  attachShutdown(server)
} else {
  console.log(
    'GoCart Express app loaded without HTTP listener; use npm start for standalone',
  )
}

export default app
