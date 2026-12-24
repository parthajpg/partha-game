import { suits } from '../suits.js'

const NAME_KEY = 'aegis.mp.name'

export function createLobbyUI({ client, getSuit, onStartMatch, onLeaveMatch }) {
  const by = id => document.getElementById(id)
  const modal = by('mpModal')
  const openBtn = by('mpOpen')
  const closeBtn = by('mpClose')
  const setupView = by('mpSetupView')
  const roomView = by('mpRoomView')
  const nameInput = by('mpName')
  const codeInput = by('mpCodeInput')
  const createBtn = by('mpCreate')
  const joinBtn = by('mpJoin')
  const copyBtn = by('mpCopy')
  const startBtn = by('mpStart')
  const leaveBtn = by('mpLeave')
  const roomCodeEl = by('mpRoomCode')
  const playerCountEl = by('mpPlayerCount')
  const playersList = by('mpPlayers')
  const statusHint = by('mpStatusHint')
  const errorBox = by('mpError')
  const hudBadge = by('mpHudBadge')
  const hudCode = by('mpHudCode')
  const hudCount = by('mpHudCount')
  const leavePauseBtn = by('mpLeavePause')

  if (!modal || !openBtn) return null

  try {
    const saved = localStorage.getItem(NAME_KEY)
    if (saved) nameInput.value = saved
  } catch {
    // Ignore storage errors
  }

  function getPlayerName() {
    const val = (nameInput.value || '').trim().slice(0, 18) || 'Pilot'
    try { localStorage.setItem(NAME_KEY, val) } catch {}
    return val
  }

  function showError(msg) {
    errorBox.textContent = msg || ''
    errorBox.hidden = !msg
  }

  function setBusy(busy) {
    createBtn.disabled = busy
    joinBtn.disabled = busy
  }

  function renderRoom(room, selfId) {
    if (!room) {
      setupView.hidden = false
      roomView.hidden = true
      hudBadge.hidden = true
      if (leavePauseBtn) leavePauseBtn.hidden = true
      return
    }
    setupView.hidden = true
    roomView.hidden = false
    roomCodeEl.textContent = room.code
    playerCountEl.textContent = `${room.players.length} / ${room.maxPlayers}`
    playersList.innerHTML = ''

    for (const p of room.players) {
      const li = document.createElement('li')
      const nameSpan = document.createElement('span')
      nameSpan.textContent = p.name + (p.id === selfId ? ' (You)' : '')

      const meta = document.createElement('span')
      meta.className = 'mp-player-meta'
      const suitName = document.createElement('span')
      suitName.textContent = suits[p.suit]?.title || 'Titan'
      meta.appendChild(suitName)
      if (p.isHost) {
        const badge = document.createElement('span')
        badge.className = 'mp-badge'
        badge.textContent = 'Host'
        meta.appendChild(badge)
      }
      li.append(nameSpan, meta)
      playersList.appendChild(li)
    }

    const isHost = room.hostId === selfId
    startBtn.hidden = !isHost
    startBtn.disabled = room.players.length < 1
    statusHint.textContent = isHost
      ? 'Share the room code with friends (2–6 players), then press Start Game.'
      : 'Waiting for the host to start the game...'

    hudCode.textContent = room.code
    hudCount.textContent = `${room.players.length} PILOTS`
    hudBadge.hidden = false
    if (leavePauseBtn) leavePauseBtn.hidden = false
  }

  function open() {
    showError('')
    renderRoom(client.room, client.selfId)
    if (!modal.open) modal.showModal()
  }

  function close() {
    if (modal.open) modal.close()
  }

  openBtn.addEventListener('click', open)
  closeBtn.addEventListener('click', close)

  createBtn.addEventListener('click', async () => {
    showError('')
    setBusy(true)
    try {
      await client.createRoom(getPlayerName(), getSuit())
    } catch (err) {
      showError(err?.message || 'Unable to connect to multiplayer server.')
    } finally {
      setBusy(false)
    }
  })

  async function submitJoin() {
    showError('')
    const code = codeInput.value.trim().toUpperCase()
    if (!code) {
      showError('Enter a room code to join.')
      return
    }
    setBusy(true)
    try {
      await client.joinRoom(code, getPlayerName(), getSuit())
    } catch (err) {
      showError(err?.message || 'Unable to connect to multiplayer server.')
    } finally {
      setBusy(false)
    }
  }

  joinBtn.addEventListener('click', submitJoin)
  codeInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault()
      submitJoin()
    }
  })

  copyBtn.addEventListener('click', async () => {
    const code = roomCodeEl.textContent
    if (!code) return
    try {
      await navigator.clipboard.writeText(code)
      copyBtn.textContent = 'Copied'
      setTimeout(() => { copyBtn.textContent = 'Copy' }, 1500)
    } catch {
      copyBtn.textContent = code
    }
  })

  startBtn.addEventListener('click', () => {
    showError('')
    client.startGame()
  })

  function handleLeave() {
    client.leaveRoom()
    renderRoom(null, null)
    onLeaveMatch?.()
  }

  leaveBtn.addEventListener('click', handleLeave)
  if (leavePauseBtn) {
    leavePauseBtn.addEventListener('click', () => {
      handleLeave()
    })
  }

  return {
    open,
    close,
    showError,
    renderRoom,
    onGameStart(msg) {
      close()
      onStartMatch?.(msg)
    }
  }
}
