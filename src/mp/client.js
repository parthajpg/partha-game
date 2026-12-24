export function resolveWsUrl() {
  try {
    const params = new URLSearchParams(location.search)
    const override = params.get('ws') || (typeof window !== 'undefined' && window.AEGIS_WS_URL)
    if (override) return override
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
      return `${proto}//${location.host}/ws`
    }
  } catch {
    // Fallback for non-browser or file:// contexts
  }
  return 'ws://127.0.0.1:4173/ws'
}

export function createMultiplayerClient(handlers = {}) {
  let ws = null
  let connected = false
  let selfId = null
  let room = null
  let lastSendAt = 0
  let pendingQueue = []

  function emit(name, ...args) {
    if (typeof handlers[name] === 'function') handlers[name](...args)
  }

  function connect() {
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      return Promise.resolve()
    }
    return new Promise((resolve, reject) => {
      const url = resolveWsUrl()
      let settled = false
      const socket = new WebSocket(url)
      ws = socket

      socket.addEventListener('open', () => {
        connected = true
        emit('onConnect', url)
        while (pendingQueue.length > 0) {
          socket.send(pendingQueue.shift())
        }
        if (!settled) {
          settled = true
          resolve()
        }
      })

      socket.addEventListener('message', event => {
        let msg
        try {
          msg = JSON.parse(event.data)
        } catch {
          return
        }
        if (!msg || typeof msg !== 'object') return

        switch (msg.type) {
          case 'welcome':
            selfId = msg.id
            break
          case 'room_joined':
            selfId = msg.selfId || selfId
            room = msg
            emit('onRoomUpdate', room, selfId)
            break
          case 'room_update':
            room = msg
            emit('onRoomUpdate', room, selfId)
            break
          case 'room_left':
            room = null
            emit('onRoomLeft')
            break
          case 'game_start':
            emit('onGameStart', msg)
            break
          case 'player_state':
            emit('onRemoteState', msg)
            break
          case 'world_damage':
            emit('onRemoteDamage', msg.damage)
            break
          case 'world_damage_batch':
            if (Array.isArray(msg.events)) {
              for (const dmg of msg.events) emit('onRemoteDamage', dmg)
            }
            break
          case 'player_left':
            emit('onPlayerLeft', msg.id)
            break
          case 'error':
            emit('onError', msg.message || 'Multiplayer error', msg.code)
            break
        }
      })

      socket.addEventListener('close', () => {
        const wasConnected = connected
        connected = false
        ws = null
        room = null
        pendingQueue = []
        emit('onDisconnect', wasConnected)
        if (!settled) {
          settled = true
          reject(new Error('Could not connect to multiplayer server.'))
        }
      })

      socket.addEventListener('error', () => {
        if (!settled) {
          settled = true
          reject(new Error('WebSocket connection failed.'))
        }
      })
    })
  }

  function sendRaw(obj) {
    const data = JSON.stringify(obj)
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(data)
    } else if (ws && ws.readyState === WebSocket.CONNECTING) {
      pendingQueue.push(data)
    }
  }

  async function createRoom(name, suit) {
    await connect()
    sendRaw({ type: 'create_room', name, suit })
  }

  async function joinRoom(code, name, suit) {
    await connect()
    sendRaw({ type: 'join_room', code, name, suit })
  }

  function setSuit(suit) {
    if (!room) return
    sendRaw({ type: 'set_suit', suit })
  }

  function startGame() {
    if (!room) return
    sendRaw({ type: 'start_game' })
  }

  function leaveRoom() {
    if (ws && ws.readyState === WebSocket.OPEN) {
      sendRaw({ type: 'leave_room' })
    }
    room = null
    lastSendAt = 0
  }

  function disconnect() {
    pendingQueue = []
    room = null
    lastSendAt = 0
    if (ws) {
      ws.close()
      ws = null
    }
    connected = false
  }

  function sendState(state, now = performance.now()) {
    if (!room || !ws || ws.readyState !== WebSocket.OPEN) return false
    if (now - lastSendAt < 50) return false
    lastSendAt = now
    sendRaw({ type: 'state', state })
    return true
  }

  function sendDamage(damage) {
    if (!room || !ws || ws.readyState !== WebSocket.OPEN) return false
    sendRaw({ type: 'damage', damage })
    return true
  }

  return {
    createRoom,
    joinRoom,
    setSuit,
    startGame,
    leaveRoom,
    disconnect,
    sendState,
    sendDamage,
    get isConnected() { return connected },
    get selfId() { return selfId },
    get room() { return room }
  }
}
