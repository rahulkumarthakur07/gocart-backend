// A mail server for the tests: it accepts everything and keeps it.
import net from 'node:net'

const decode = (text) => Buffer.from(
  text.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))), 'latin1',
).toString('utf8')

function parse(raw) {
  const header = (name) => raw.match(new RegExp(`^${name}: (.*)$`, 'mi'))?.[1].trim()
  const part = raw.slice(raw.indexOf('Content-Type: text/plain')).split('\r\n--')[0]
  const body = part.slice(part.indexOf('\r\n\r\n') + 4)
  return { to: header('To'), subject: header('Subject'), replyTo: header('Reply-To'), text: /base64/i.test(part.split('\r\n\r\n')[0]) ? Buffer.from(body, 'base64').toString('utf8') : decode(body) }
}

export async function startMailServer() {
  const inbox = []
  const sockets = new Set()
  const server = net.createServer((socket) => {
    sockets.add(socket)
    let buffer = ''
    let data = false
    socket.on('error', () => {})
    socket.write('220 test\r\n')
    socket.on('data', (chunk) => {
      buffer += chunk
      for (;;) {
        const end = data ? buffer.indexOf('\r\n.\r\n') : buffer.indexOf('\r\n')
        if (end < 0) return
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + (data ? 5 : 2))
        if (data) {
          inbox.push(parse(line))
          data = false
          socket.write('250 ok\r\n')
        } else if (/^DATA/i.test(line)) {
          data = true
          socket.write('354 go\r\n')
        } else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n')
        else socket.write('250 ok\r\n')
      }
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: server.address().port,
    // Waits for this many mails and takes them out.
    async mails(count) {
      for (let n = 0; n < 100 && inbox.length < count; n += 1) await new Promise((resolve) => setTimeout(resolve, 30))
      if (inbox.length !== count) throw new Error(`${inbox.length} mails, not ${count}: ${inbox.map((mail) => mail.subject)}`)
      return inbox.splice(0)
    },
    close() {
      server.close()
      sockets.forEach((socket) => socket.destroy())
    },
  }
}
