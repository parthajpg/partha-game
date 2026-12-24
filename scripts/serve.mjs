import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { attachWebSocketServer } from '../server/ws.mjs'
import { createRoomManager } from '../server/rooms.mjs'

const PORT = Number(process.env.PORT || 4173)
const HOST = process.env.HOST || '0.0.0.0'
const WS_PATH = process.env.WS_PATH || '/ws'

const pages = new Map([
  ['/', 'AEGIS.html'],
  ['/AEGIS.html', 'AEGIS.html'],
  ['/lab', 'Motion Lab.html'],
  ['/Motion%20Lab.html', 'Motion Lab.html']
])

const rooms = createRoomManager()

const server = createServer(async (req, res) => {
  const pathname = (req.url || '/').split('?')[0]
  if (pathname === '/health' && ['GET', 'HEAD'].includes(req.method)) {
    const body = JSON.stringify({ ok: true, rooms: rooms.roomCount })
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store'
    })
    res.end(req.method === 'HEAD' ? undefined : body)
    return
  }
  const name = pages.get(pathname)
  if (!name || !['GET', 'HEAD'].includes(req.method)) return res.writeHead(404).end()
  try {
    const data = await readFile(new URL('../dist/' + name, import.meta.url))
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': data.length,
      'Cache-Control': 'no-store'
    })
    res.end(req.method === 'HEAD' ? undefined : data)
  } catch {
    res.writeHead(503).end('Build the game first with npm run build.')
  }
})

attachWebSocketServer(server, { path: WS_PATH, onConnection: rooms.handleConnection })

server.listen(PORT, HOST, () => {
  const localUrl = `http://127.0.0.1:${PORT}/`
  console.log(`IRUMBUU ${localUrl}   Motion Lab /lab   WebSocket ${WS_PATH}`)
  if (HOST === '0.0.0.0') {
    const nets = networkInterfaces()
    for (const addrs of Object.values(nets)) {
      for (const info of addrs || []) {
        if (info.family === 'IPv4' && !info.internal) {
          console.log(`LAN   http://${info.address}:${PORT}/`)
        }
      }
    }
  }
})
