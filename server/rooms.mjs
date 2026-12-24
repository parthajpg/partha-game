import { randomBytes } from 'node:crypto'

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const CODE_LENGTH = 5
export const MAX_PLAYERS_PER_ROOM = Math.max(2, Math.min(6, Number(process.env.MAX_PLAYERS_PER_ROOM || 6)))

function sanitizeName(raw, fallback) {
  const clean = String(raw ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 18)
  return clean || fallback
}

function normalizeCode(raw) {
  return String(raw ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
}

function generateRoomCode(existing) {
  for (let attempt = 0; attempt < 32; attempt++) {
    const bytes = randomBytes(CODE_LENGTH)
    let code = ''
    for (let i = 0; i < CODE_LENGTH; i++) {
      code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length]
    }
    if (!existing.has(code)) return code
  }
  throw new Error('Failed to generate unique room code')
}

export function createRoomManager() {
  const rooms = new Map()
  let nextPlayerSeq = 1

  function roomSnapshot(room) {
    return {
      type: 'room_update',
      code: room.code,
      hostId: room.hostId,
      started: room.started,
      maxPlayers: MAX_PLAYERS_PER_ROOM,
      players: Array.from(room.players.values(), p => ({
        id: p.id,
        name: p.name,
        suit: p.suit,
        spawnIndex: p.spawnIndex,
        isHost: p.id === room.hostId
      }))
    }
  }

  function broadcast(room, msg, excludeId = null) {
    const encoded = typeof msg === 'string' ? msg : JSON.stringify(msg)
    for (const player of room.players.values()) {
      if (player.id !== excludeId) player.ws.send(encoded)
    }
  }

  function assignSpawnIndex(room) {
    const used = new Set(Array.from(room.players.values(), p => p.spawnIndex))
    for (let i = 0; i < MAX_PLAYERS_PER_ROOM; i++) {
      if (!used.has(i)) return i
    }
    return room.players.size
  }

  function leave(client) {
    if (!client.roomCode) return
    const room = rooms.get(client.roomCode)
    client.roomCode = null
    if (!room) return

    room.players.delete(client.id)
    if (room.players.size === 0) {
      rooms.delete(room.code)
      return
    }
    if (room.hostId === client.id) {
      room.hostId = room.players.keys().next().value
    }
    broadcast(room, { type: 'player_left', id: client.id })
    broadcast(room, roomSnapshot(room))
  }

  function handleConnection(ws) {
    const client = {
      id: 'p' + (nextPlayerSeq++),
      ws,
      roomCode: null,
      name: 'Pilot',
      suit: 0
    }

    ws.send({ type: 'welcome', id: client.id, maxPlayers: MAX_PLAYERS_PER_ROOM })

    ws.on('message', raw => {
      let msg
      try {
        msg = JSON.parse(raw)
      } catch {
        ws.send({ type: 'error', code: 'BAD_JSON', message: 'Invalid message format.' })
        return
      }
      if (!msg || typeof msg !== 'object') return

      switch (msg.type) {
        case 'create_room': {
          leave(client)
          const code = generateRoomCode(rooms)
          client.name = sanitizeName(msg.name, `Pilot ${client.id.slice(1)}`)
          client.suit = Number.isInteger(msg.suit) ? msg.suit : 0
          const room = {
            code,
            hostId: client.id,
            started: false,
            createdAt: Date.now(),
            players: new Map(),
            damageHistory: []
          }
          room.players.set(client.id, {
            id: client.id,
            ws,
            name: client.name,
            suit: client.suit,
            spawnIndex: 0
          })
          rooms.set(code, room)
          client.roomCode = code
          ws.send({ ...roomSnapshot(room), type: 'room_joined', selfId: client.id })
          break
        }

        case 'join_room': {
          const code = normalizeCode(msg.code)
          if (!code || code.length < 4) {
            ws.send({ type: 'error', code: 'INVALID_CODE', message: 'Enter a valid room code.' })
            return
          }
          const room = rooms.get(code)
          if (!room) {
            ws.send({ type: 'error', code: 'ROOM_NOT_FOUND', message: `Room "${code}" not found.` })
            return
          }
          if (room.players.size >= MAX_PLAYERS_PER_ROOM) {
            ws.send({ type: 'error', code: 'ROOM_FULL', message: `Room "${code}" is full (${MAX_PLAYERS_PER_ROOM}/${MAX_PLAYERS_PER_ROOM}).` })
            return
          }
          leave(client)
          client.name = sanitizeName(msg.name, `Pilot ${client.id.slice(1)}`)
          client.suit = Number.isInteger(msg.suit) ? msg.suit : 0
          const spawnIndex = assignSpawnIndex(room)
          room.players.set(client.id, {
            id: client.id,
            ws,
            name: client.name,
            suit: client.suit,
            spawnIndex
          })
          client.roomCode = code
          ws.send({ ...roomSnapshot(room), type: 'room_joined', selfId: client.id })
          broadcast(room, roomSnapshot(room), client.id)
          if (room.started) {
            ws.send({ type: 'game_start', code: room.code, spawnIndex })
            if (room.damageHistory.length > 0) {
              ws.send({ type: 'world_damage_batch', events: room.damageHistory })
            }
          }
          break
        }

        case 'leave_room': {
          leave(client)
          ws.send({ type: 'room_left' })
          break
        }

        case 'set_suit': {
          const room = client.roomCode ? rooms.get(client.roomCode) : null
          if (!room) return
          const player = room.players.get(client.id)
          if (!player) return
          const suit = Number.isInteger(msg.suit) ? Math.max(0, Math.min(26, msg.suit)) : 0
          player.suit = suit
          client.suit = suit
          broadcast(room, roomSnapshot(room))
          break
        }

        case 'start_game': {
          const room = client.roomCode ? rooms.get(client.roomCode) : null
          if (!room) return
          if (room.hostId !== client.id) {
            ws.send({ type: 'error', code: 'NOT_HOST', message: 'Only the room host can start the game.' })
            return
          }
          room.started = true
          for (const player of room.players.values()) {
            player.ws.send({ type: 'game_start', code: room.code, spawnIndex: player.spawnIndex })
          }
          broadcast(room, roomSnapshot(room))
          break
        }

        case 'state': {
          const room = client.roomCode ? rooms.get(client.roomCode) : null
          if (!room || !room.started) return
          const player = room.players.get(client.id)
          if (!player || !msg.state || typeof msg.state !== 'object') return
          if (Number.isInteger(msg.state.s)) player.suit = msg.state.s
          broadcast(room, {
            type: 'player_state',
            id: client.id,
            name: player.name,
            state: msg.state
          }, client.id)
          break
        }

        case 'damage': {
          const room = client.roomCode ? rooms.get(client.roomCode) : null
          if (!room || !room.started) return
          const dmg = msg.damage
          if (!dmg || !Array.isArray(dmg.p) || dmg.p.length !== 3) return
          const r = Number(dmg.r)
          if (!Number.isFinite(r) || r <= 0 || r > 60) return
          const clean = {
            p: dmg.p.map(n => Number(n) || 0),
            r,
            d: Array.isArray(dmg.d) && dmg.d.length === 3 ? dmg.d.map(n => Number(n) || 0) : [0, -1, 0],
            c: dmg.c ? 1 : 0
          }
          room.damageHistory.push(clean)
          if (room.damageHistory.length > 500) room.damageHistory.shift()
          broadcast(room, {
            type: 'world_damage',
            id: client.id,
            damage: clean
          }, client.id)
          break
        }

        default:
          break
      }
    })

    ws.on('close', () => leave(client))
  }

  return {
    handleConnection,
    get roomCount() { return rooms.size },
    getRoom(code) { return rooms.get(normalizeCode(code)) }
  }
}
