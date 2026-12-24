import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const PORT = 4189
const BASE_URL = `http://127.0.0.1:${PORT}`
const WS_URL = `ws://127.0.0.1:${PORT}/ws`

function startServer() {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['scripts/serve.mjs'], {
      env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let out = ''
    const onData = chunk => {
      out += chunk.toString()
      if (out.includes(`127.0.0.1:${PORT}`)) resolve(proc)
    }
    proc.stdout.on('data', onData)
    proc.stderr.on('data', chunk => { out += chunk.toString() })
    proc.once('exit', code => reject(new Error(`Server exited early (${code}): ${out}`)))
    setTimeout(() => reject(new Error(`Server start timeout: ${out}`)), 8000)
  })
}

function connectWs() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL)
    const queue = []
    const waiters = []
    ws.addEventListener('message', e => {
      const msg = JSON.parse(e.data)
      if (waiters.length) {
        const idx = waiters.findIndex(w => w.pred(msg))
        if (idx >= 0) {
          const [w] = waiters.splice(idx, 1)
          w.resolve(msg)
          return
        }
      }
      queue.push(msg)
    })
    ws.addEventListener('open', () => {
      resolve({
        ws,
        send(obj) { ws.send(JSON.stringify(obj)) },
        waitFor(pred, label = 'message', timeoutMs = 4000) {
          const idx = queue.findIndex(pred)
          if (idx >= 0) return Promise.resolve(queue.splice(idx, 1)[0])
          return new Promise((res, rej) => {
            const t = setTimeout(() => rej(new Error(`Timeout waiting for ${label}; queued=${JSON.stringify(queue.map(m => m.type))}`)), timeoutMs)
            waiters.push({
              pred,
              resolve: msg => { clearTimeout(t); res(msg) }
            })
          })
        },
        drain() { queue.length = 0 },
        close() { ws.close() }
      })
    })
    ws.addEventListener('error', err => reject(err))
  })
}

async function runProtocolTests() {
  const c1 = await connectWs()
  const c2 = await connectWs()
  const c3 = await connectWs()
  await Promise.all([
    c1.waitFor(m => m.type === 'welcome', 'c1 welcome'),
    c2.waitFor(m => m.type === 'welcome', 'c2 welcome'),
    c3.waitFor(m => m.type === 'welcome', 'c3 welcome')
  ])

  // Invalid room code
  c2.send({ type: 'join_room', code: 'ZZZZZ', name: 'Bravo', suit: 1 })
  const err = await c2.waitFor(m => m.type === 'error', 'c2 error')
  assert.equal(err.code, 'ROOM_NOT_FOUND')

  // Create room A
  c1.send({ type: 'create_room', name: 'Alpha', suit: 0 })
  const joined1 = await c1.waitFor(m => m.type === 'room_joined', 'c1 room_joined')
  const roomA = joined1.code
  assert.equal(roomA.length, 5)

  // Join room A
  c2.send({ type: 'join_room', code: roomA, name: 'Bravo', suit: 2 })
  const joined2 = await c2.waitFor(m => m.type === 'room_joined', 'c2 room_joined')
  assert.equal(joined2.players.length, 2)
  assert.equal(joined2.players[1].spawnIndex, 1)

  // Create isolated room B
  c3.send({ type: 'create_room', name: 'Charlie', suit: 3 })
  const joined3 = await c3.waitFor(m => m.type === 'room_joined', 'c3 room_joined')
  assert.notEqual(joined3.code, roomA)

  // Start room A and relay state; room B must not receive it
  console.log('step: start_game')
  c1.send({ type: 'start_game' })
  await c1.waitFor(m => m.type === 'game_start', 'c1 game_start')
  const start2 = await c2.waitFor(m => m.type === 'game_start', 'c2 game_start')
  assert.equal(start2.spawnIndex, 1)

  console.log('step: relay state')
  c3.drain()
  c1.send({ type: 'state', state: { p: [1, 2, 3], v: [0, 0, -20], y: 0, pt: 0, t: 0, bk: 0, s: 0, f: 1, g: 0, b: 1, sp: 0, ld: 0, dv: 0, wc: 0, st: 0, br: 0, dr: 0, rl: 0, fl: 0, ac: 'idle', ap: 0, h: 0, am: 0, fr: 0 } })
  const relayed = await c2.waitFor(m => m.type === 'player_state', 'c2 player_state')
  assert.equal(relayed.name, 'Alpha')
  assert.deepEqual(relayed.state.p, [1, 2, 3])
  await delay(100)
  // Verify c3 received no player_state
  let leaked = false
  c3.waitFor(m => m.type === 'player_state', 'no_leak', 120).then(() => { leaked = true }).catch(() => {})
  await delay(150)
  assert.equal(leaked, false, 'Room B should not receive Room A state')

  // Building damage syncs in Room A
  c1.send({ type: 'damage', damage: { p: [-100, 30, 120], r: 5.5, d: [0, 0, -1], c: 0 } })
  const dmgMsg = await c2.waitFor(m => m.type === 'world_damage', 'c2 world_damage')
  assert.deepEqual(dmgMsg.damage.p, [-100, 30, 120])
  assert.equal(dmgMsg.damage.r, 5.5)

  // Disconnect c1 -> c2 should receive player_left and become host
  c1.close()
  const left = await c2.waitFor(m => m.type === 'player_left', 'player_left')
  assert.equal(left.id, joined1.selfId)
  const updated = await c2.waitFor(m => m.type === 'room_update' && m.players.length === 1, 'room_update(1)')
  assert.equal(updated.hostId, joined2.selfId)

  c2.close()
  c3.close()
  console.log('PASS protocol & room isolation tests')
}

async function runBrowserTests() {
  const executablePath = [
    process.env.STEEL_BROWSER,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
  ].find(p => p && existsSync(p))

  if (!executablePath) {
    console.log('SKIP browser multiplayer test (no Chrome/Edge executable found)')
    return
  }

  const browser = await chromium.launch({
    headless: true,
    executablePath,
    args: ['--enable-webgl', '--disable-background-timer-throttling']
  })

  try {
    // 1. Verify single-player still works
    const spCtx = await browser.newContext({ viewport: { width: 1280, height: 720 } })
    const spPage = await spCtx.newPage()
    const spErrors = []
    spPage.on('pageerror', e => spErrors.push(e.message))
    await spPage.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
    await spPage.waitForFunction(() => !document.getElementById('start')?.disabled, { timeout: 20000 })
    await spPage.click('#start')
    await spPage.waitForFunction(() => document.body.dataset.mode === 'play', { timeout: 10000 })
    await delay(500)
    assert.equal(spErrors.length, 0, 'Single-player page errors: ' + spErrors.join('; '))
    await spCtx.close()
    console.log('PASS single-player launch in browser')

    // 2. Two independent browser sessions for multiplayer
    const ctx1 = await browser.newContext({ viewport: { width: 1280, height: 720 } })
    const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 720 } })
    const p1 = await ctx1.newPage()
    const p2 = await ctx2.newPage()
    const mpErrors = []
    p1.on('pageerror', e => mpErrors.push('P1: ' + e.message))
    p2.on('pageerror', e => mpErrors.push('P2: ' + e.message))

    await Promise.all([
      p1.goto(BASE_URL, { waitUntil: 'domcontentloaded' }),
      p2.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
    ])
    await Promise.all([
      p1.waitForFunction(() => document.body.dataset.mode === 'home' && !document.getElementById('start')?.disabled, { timeout: 20000 }),
      p2.waitForFunction(() => document.body.dataset.mode === 'home' && !document.getElementById('start')?.disabled, { timeout: 20000 })
    ])

    // P2 picks a different suit (Vector) via Hangar [G] + ArrowRight
    await p2.keyboard.press('KeyG')
    await p2.keyboard.press('ArrowRight')
    await p2.waitForFunction(() => document.getElementById('suitName')?.textContent?.toUpperCase() === 'VECTOR')
    await p2.keyboard.press('Escape')

    // P1 opens Multiplayer and creates a room
    await p1.click('#mpOpen')
    await p1.fill('#mpName', 'Alpha')
    await p1.click('#mpCreate')
    await p1.waitForFunction(() => {
      const code = document.getElementById('mpRoomCode')?.textContent || ''
      return code.length === 5 && code !== '-----'
    })
    const roomCode = await p1.textContent('#mpRoomCode')

    // P2 tests invalid room code first
    await p2.click('#mpOpen')
    await p2.fill('#mpName', 'Bravo')
    await p2.fill('#mpCodeInput', 'BAD99')
    await p2.click('#mpJoin')
    await p2.waitForFunction(() => !document.getElementById('mpError')?.hidden)
    const errText = await p2.textContent('#mpError')
    assert(errText.includes('not found'), 'Expected clear error for invalid room code, got: ' + errText)

    // P2 joins the real room
    await p2.fill('#mpCodeInput', roomCode)
    await p2.click('#mpJoin')
    await Promise.all([
      p1.waitForFunction(() => document.getElementById('mpPlayerCount')?.textContent === '2 / 6'),
      p2.waitForFunction(() => document.getElementById('mpPlayerCount')?.textContent === '2 / 6')
    ])

    // P1 starts the game
    await p1.click('#mpStart')
    await Promise.all([
      p1.waitForFunction(() => document.body.dataset.mode === 'play'),
      p2.waitForFunction(() => document.body.dataset.mode === 'play')
    ])

    // Wait for initial state sync (remote player created)
    await p2.waitForFunction(() => document.querySelectorAll('#mpTags .mp-nametag').length === 1, { timeout: 15000 })
    await p1.waitForFunction(() => document.querySelectorAll('#mpTags .mp-nametag').length === 1, { timeout: 15000 })
    console.log('PASS remote player spawned in both browser sessions')

    // P1 lifts off and boosts forward (-Z, into P2's forward view)
    await p1.keyboard.down('Space')
    await p1.keyboard.down('KeyW')
    await p1.keyboard.down('ShiftLeft')
    await delay(900)
    await p1.keyboard.up('ShiftLeft')
    await p1.keyboard.up('KeyW')
    await p1.keyboard.up('Space')

    // Verify P2 sees P1's nametag projected on screen
    await p2.waitForFunction(() => {
      const tag = document.querySelector('#mpTags .mp-nametag')
      return tag && !tag.hidden && tag.style.transform.includes('translate3d')
    }, { timeout: 10000 })

    // Disconnect P2 and verify P1 removes remote player
    await ctx2.close()
    await p1.waitForFunction(() => document.querySelectorAll('#mpTags .mp-nametag').length === 0, { timeout: 8000 })
    await p1.waitForFunction(() => document.getElementById('mpHudCount')?.textContent === '1 PILOTS', { timeout: 8000 })

    assert.equal(mpErrors.length, 0, 'Multiplayer page errors: ' + mpErrors.join('; '))
    await ctx1.close()
    console.log('PASS two-browser-session multiplayer E2E test')
  } finally {
    await browser.close()
  }
}

const serverProc = await startServer()
try {
  await runProtocolTests()
  await runBrowserTests()
} finally {
  serverProc.kill()
}
