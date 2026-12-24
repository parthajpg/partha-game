import * as THREE from 'three'
import { createHero } from '../hero.js'
import { suits } from '../suits.js'

const INTERP_DELAY_MS = 85
const MAX_EXTRAP_SEC = 0.15
const STALE_TIMEOUT_MS = 10000

const lerp = THREE.MathUtils.lerp
const clamp = THREE.MathUtils.clamp
const shortAngle = (a, b, t) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t

function round(n, digits = 2) {
  const f = 10 ** digits
  return Math.round(n * f) / f
}

export function packLocalState({
  pos, vel, yaw, pitch, turn, bank, suit, flying, landed,
  boost, sprint, land, diving, wingCarry, strafe, braking,
  drift, roll, flip, action, actionPhase, hand, aim, fire
}) {
  return {
    p: [round(pos.x, 3), round(pos.y, 3), round(pos.z, 3)],
    v: [round(vel.x, 2), round(vel.y, 2), round(vel.z, 2)],
    y: round(yaw, 4),
    pt: round(pitch, 3),
    t: round(turn, 3),
    bk: round(bank, 3),
    s: suit | 0,
    f: flying ? 1 : 0,
    g: landed ? 1 : 0,
    b: round(boost, 2),
    sp: round(sprint, 2),
    ld: round(land, 2),
    dv: diving ? 1 : 0,
    wc: wingCarry ? 1 : 0,
    st: round(strafe, 2),
    br: round(braking, 2),
    dr: round(drift, 2),
    rl: round(roll, 3),
    fl: round(flip, 3),
    ac: action || 'idle',
    ap: round(actionPhase || 0, 2),
    h: hand | 0,
    am: round(aim || 0, 2),
    fr: round(fire || 0, 2)
  }
}

export function createRemotePlayers({ scene, container }) {
  const players = new Map()
  const proj = new THREE.Vector3()
  const tmpPos = new THREE.Vector3()

  function ensurePlayer(id, name, suit = 0) {
    let entry = players.get(id)
    if (entry) {
      if (name && entry.name !== name) {
        entry.name = name
        entry.nameEl.textContent = name
      }
      return entry
    }

    const hero = createHero(scene)
    hero.setSuit(suit)
    hero.root.visible = false

    const tag = document.createElement('div')
    tag.className = 'mp-nametag'
    const nameEl = document.createElement('span')
    nameEl.className = 'mp-nametag-name'
    nameEl.textContent = name || 'Pilot'
    const suitEl = document.createElement('small')
    suitEl.className = 'mp-nametag-suit'
    suitEl.textContent = suits[suit]?.title || 'Titan'
    tag.append(nameEl, suitEl)
    tag.hidden = true
    container.appendChild(tag)

    entry = {
      id,
      name: name || 'Pilot',
      suit,
      hero,
      tag,
      nameEl,
      suitEl,
      snapshots: [],
      lastHeard: performance.now(),
      flightAngle: 0,
      pos: new THREE.Vector3()
    }
    players.set(id, entry)
    return entry
  }

  function pushState(id, name, state) {
    const now = performance.now()
    const entry = ensurePlayer(id, name, state.s ?? 0)
    entry.lastHeard = now
    if (Number.isInteger(state.s) && state.s !== entry.suit) {
      entry.suit = state.s
      entry.hero.setSuit(state.s)
      entry.suitEl.textContent = suits[state.s]?.title || 'Titan'
    }
    entry.snapshots.push({ t: now, s: state })
    if (entry.snapshots.length > 8) entry.snapshots.shift()
    entry.hero.root.visible = true
  }

  function syncRoster(roster, selfId) {
    const activeIds = new Set()
    for (const p of roster) {
      if (p.id === selfId) continue
      activeIds.add(p.id)
      const entry = ensurePlayer(p.id, p.name, p.suit)
      if (Number.isInteger(p.suit) && p.suit !== entry.suit) {
        entry.suit = p.suit
        entry.hero.setSuit(p.suit)
        entry.suitEl.textContent = suits[p.suit]?.title || 'Titan'
      }
    }
    for (const id of players.keys()) {
      if (!activeIds.has(id)) removePlayer(id)
    }
  }

  function removePlayer(id) {
    const entry = players.get(id)
    if (!entry) return
    scene.remove(entry.hero.root)
    entry.tag.remove()
    players.delete(id)
  }

  function clear() {
    for (const id of Array.from(players.keys())) removePlayer(id)
  }

  function sampleSnapshots(entry, renderTime) {
    const snaps = entry.snapshots
    if (snaps.length === 0) return null
    if (snaps.length === 1 || renderTime <= snaps[0].t) {
      const s = snaps[0].s
      return {
        x: s.p[0], y: s.p[1], z: s.p[2],
        vx: s.v[0], vy: s.v[1], vz: s.v[2],
        yaw: s.y, pitch: s.pt, turn: s.t, bank: s.bk,
        suit: s.s, fly: s.f, grounded: s.g, boost: s.b, sprint: s.sp,
        land: s.ld, dive: s.dv, wingCarry: s.wc, strafe: s.st, brake: s.br,
        drift: s.dr, roll: s.rl, flip: s.fl, action: s.ac, phase: s.ap,
        hand: s.h, aim: s.am, fire: s.fr
      }
    }

    const last = snaps[snaps.length - 1]
    if (renderTime >= last.t) {
      const dtExtra = clamp((renderTime - last.t) * 0.001, 0, MAX_EXTRAP_SEC)
      const s = last.s
      return {
        x: s.p[0] + s.v[0] * dtExtra,
        y: s.p[1] + s.v[1] * dtExtra,
        z: s.p[2] + s.v[2] * dtExtra,
        vx: s.v[0], vy: s.v[1], vz: s.v[2],
        yaw: s.y, pitch: s.pt, turn: s.t, bank: s.bk,
        suit: s.s, fly: s.f, grounded: s.g, boost: s.b, sprint: s.sp,
        land: s.ld, dive: s.dv, wingCarry: s.wc, strafe: s.st, brake: s.br,
        drift: s.dr, roll: s.rl, flip: s.fl, action: s.ac, phase: s.ap,
        hand: s.h, aim: s.am, fire: s.fr
      }
    }

    let a = snaps[0]
    let b = snaps[1]
    for (let i = 1; i < snaps.length; i++) {
      if (snaps[i].t >= renderTime) {
        a = snaps[i - 1]
        b = snaps[i]
        break
      }
    }
    const span = Math.max(1, b.t - a.t)
    const alpha = clamp((renderTime - a.t) / span, 0, 1)
    const sa = a.s
    const sb = b.s

    return {
      x: lerp(sa.p[0], sb.p[0], alpha),
      y: lerp(sa.p[1], sb.p[1], alpha),
      z: lerp(sa.p[2], sb.p[2], alpha),
      vx: lerp(sa.v[0], sb.v[0], alpha),
      vy: lerp(sa.v[1], sb.v[1], alpha),
      vz: lerp(sa.v[2], sb.v[2], alpha),
      yaw: shortAngle(sa.y, sb.y, alpha),
      pitch: lerp(sa.pt, sb.pt, alpha),
      turn: lerp(sa.t, sb.t, alpha),
      bank: lerp(sa.bk, sb.bk, alpha),
      suit: sb.s,
      fly: lerp(sa.f, sb.f, alpha),
      grounded: sb.g,
      boost: lerp(sa.b, sb.b, alpha),
      sprint: lerp(sa.sp, sb.sp, alpha),
      land: lerp(sa.ld, sb.ld, alpha),
      dive: lerp(sa.dv, sb.dv, alpha),
      wingCarry: sb.wc,
      strafe: lerp(sa.st, sb.st, alpha),
      brake: lerp(sa.br, sb.br, alpha),
      drift: lerp(sa.dr, sb.dr, alpha),
      roll: shortAngle(sa.rl, sb.rl, alpha),
      flip: shortAngle(sa.fl, sb.fl, alpha),
      action: sb.ac,
      phase: lerp(sa.ap, sb.ap, alpha),
      hand: sb.h,
      aim: lerp(sa.am, sb.am, alpha),
      fire: lerp(sa.fr, sb.fr, alpha)
    }
  }

  function update(dt, time, camera, showTags = true) {
    const now = performance.now()
    const renderTime = now - INTERP_DELAY_MS
    const width = window.innerWidth
    const height = window.innerHeight

    for (const [id, entry] of players) {
      if (now - entry.lastHeard > STALE_TIMEOUT_MS && entry.snapshots.length === 0) {
        entry.tag.hidden = true
        continue
      }
      const s = sampleSnapshots(entry, renderTime)
      if (!s) {
        entry.tag.hidden = true
        continue
      }

      entry.pos.set(s.x, s.y, s.z)
      entry.hero.root.position.copy(entry.pos)
      entry.hero.root.rotation.y = s.yaw

      const speed = Math.hypot(s.vx, s.vy, s.vz)
      const flatSpeed = Math.hypot(s.vx, s.vz)
      const run = clamp(flatSpeed / 7, 0, 1)
      const flying = s.fly > 0.5
      if (!flying || flatSpeed < 1) {
        entry.flightAngle = 0
      } else {
        const lx = Math.cos(s.yaw)
        const lz = -Math.sin(s.yaw)
        const latDot = s.vx * lx + s.vz * lz
        const fwdDot = -s.vx * Math.sin(s.yaw) - s.vz * Math.cos(s.yaw)
        const desiredYaw = Math.atan2(-latDot, fwdDot)
        entry.flightAngle = shortAngle(entry.flightAngle, desiredYaw, 1 - Math.exp(-dt * 12))
      }

      entry.hero.update(dt, {
        time,
        suit: s.suit,
        fly: s.fly,
        grounded: !!s.grounded,
        run: s.grounded ? run : 0,
        sprint: s.sprint,
        boost: s.boost,
        bank: s.bank,
        turn: s.turn,
        pitch: s.pitch,
        sightPitch: s.pitch,
        pathPitch: flying ? s.pitch : undefined,
        pathYaw: entry.flightAngle,
        speed,
        vy: s.vy,
        vertical: clamp(s.vy / 20, -1, 1),
        aim: s.aim,
        fire: s.fire,
        hand: s.hand,
        action: s.action,
        phase: s.phase,
        strafe: s.strafe,
        brake: s.brake,
        land: s.land,
        drift: s.drift,
        roll: s.roll,
        flip: s.flip,
        dive: s.dive,
        glideWing: s.wingCarry ? 0.6 : 0
      })

      if (!showTags || !entry.hero.root.visible) {
        entry.tag.hidden = true
        continue
      }

      tmpPos.set(s.x, s.y + 2.25, s.z)
      proj.copy(tmpPos).project(camera)
      if (proj.z > 1 || proj.z < -1) {
        entry.tag.hidden = true
        continue
      }

      const sx = (proj.x * 0.5 + 0.5) * width
      const sy = (-proj.y * 0.5 + 0.5) * height
      if (sx < -80 || sx > width + 80 || sy < -40 || sy > height + 40) {
        entry.tag.hidden = true
        continue
      }

      entry.tag.hidden = false
      entry.tag.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -100%)`
    }
  }

  return {
    pushState,
    syncRoster,
    removePlayer,
    clear,
    update,
    get count() { return players.size }
  }
}
