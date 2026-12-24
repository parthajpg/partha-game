import { createHash } from 'node:crypto'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_PAYLOAD = 64 * 1024

function encodeFrame(opcode, payload) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload ?? '', 'utf8')
  const len = buf.length
  let header
  if (len < 126) {
    header = Buffer.allocUnsafe(2)
    header[0] = 0x80 | opcode
    header[1] = len
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4)
    header[0] = 0x80 | opcode
    header[1] = 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.allocUnsafe(10)
    header[0] = 0x80 | opcode
    header[1] = 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }
  return Buffer.concat([header, buf])
}

/**
 * Attach a minimal RFC 6455 WebSocket upgrade handler to an HTTP server.
 * @param {import('node:http').Server} server
 * @param {{ path?: string, onConnection: (ws: object, req: import('node:http').IncomingMessage) => void }} options
 */
export function attachWebSocketServer(server, { path = '/ws', onConnection }) {
  server.on('upgrade', (req, socket) => {
    const reqPath = (req.url || '/').split('?')[0]
    if (reqPath !== path) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    const key = req.headers['sec-websocket-key']
    if (!key || req.headers.upgrade?.toLowerCase() !== 'websocket') {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }

    const accept = createHash('sha1').update(key + WS_GUID).digest('base64')
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    )
    socket.setNoDelay(true)

    let buffer = Buffer.alloc(0)
    let closed = false
    let fragChunks = []
    let fragOpcode = 0

    const listeners = { message: [], close: [] }
    const ws = {
      readyState: 1,
      on(event, fn) {
        if (listeners[event]) listeners[event].push(fn)
      },
      send(data) {
        if (closed || socket.destroyed) return
        const text = typeof data === 'string' ? data : JSON.stringify(data)
        socket.write(encodeFrame(0x1, text))
      },
      close(code = 1000, reason = '') {
        if (closed) return
        closed = true
        ws.readyState = 3
        if (!socket.destroyed) {
          const r = Buffer.from(reason, 'utf8')
          const p = Buffer.allocUnsafe(2 + r.length)
          p.writeUInt16BE(code, 0)
          r.copy(p, 2)
          socket.end(encodeFrame(0x8, p))
        }
        for (const fn of listeners.close) fn()
      }
    }

    socket.on('data', chunk => {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk
      while (buffer.length >= 2) {
        const b0 = buffer[0]
        const b1 = buffer[1]
        const fin = (b0 & 0x80) !== 0
        const opcode = b0 & 0x0f
        const masked = (b1 & 0x80) !== 0
        let len = b1 & 0x7f
        let offset = 2

        if (len === 126) {
          if (buffer.length < 4) return
          len = buffer.readUInt16BE(2)
          offset = 4
        } else if (len === 127) {
          if (buffer.length < 10) return
          const big = buffer.readBigUInt64BE(2)
          if (big > BigInt(MAX_PAYLOAD)) {
            ws.close(1009, 'Payload too large')
            return
          }
          len = Number(big)
          offset = 10
        }

        if (len > MAX_PAYLOAD) {
          ws.close(1009, 'Payload too large')
          return
        }

        const maskLen = masked ? 4 : 0
        if (buffer.length < offset + maskLen + len) return

        let payload = buffer.subarray(offset + maskLen, offset + maskLen + len)
        if (masked) {
          const mask = buffer.subarray(offset, offset + 4)
          const unmasked = Buffer.allocUnsafe(len)
          for (let i = 0; i < len; i++) unmasked[i] = payload[i] ^ mask[i & 3]
          payload = unmasked
        }
        buffer = buffer.subarray(offset + maskLen + len)

        if (opcode === 0x8) {
          ws.close(1000)
          return
        }
        if (opcode === 0x9) {
          if (!socket.destroyed) socket.write(encodeFrame(0xA, payload))
          continue
        }
        if (opcode === 0xA) continue

        if (opcode === 0x0) {
          fragChunks.push(payload)
          if (fin && fragOpcode === 0x1) {
            const full = Buffer.concat(fragChunks).toString('utf8')
            fragChunks = []
            fragOpcode = 0
            for (const fn of listeners.message) fn(full)
          }
        } else if (opcode === 0x1) {
          if (fin) {
            const text = payload.toString('utf8')
            for (const fn of listeners.message) fn(text)
          } else {
            fragOpcode = 0x1
            fragChunks = [payload]
          }
        }
      }
    })

    socket.on('close', () => {
      if (!closed) {
        closed = true
        ws.readyState = 3
        for (const fn of listeners.close) fn()
      }
    })
    socket.on('error', () => ws.close(1006))

    onConnection(ws, req)
  })
}
