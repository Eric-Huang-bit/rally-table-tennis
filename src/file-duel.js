import { createLobbyEngine } from '../server/lobby-engine.js'
import { encodeSnapshot } from '../server/snapshots.js'
import { createProfiles } from './player-profiles.js'
import { localSoloBoard } from './solo-board.js'

// Files opened in the same browser can share a court without a server.
// A Web Lock gives exactly one tab ownership of simulation and scoring.
const channelKey = 'rally.file.duel.v2:' + location.pathname
const seatChannel = id => new BroadcastChannel(channelKey + ':' + id)
const saveKey = 'rally.offline.players.v1'
let host, localSeat

export function fileProfiles() {
  return createProfiles(JSON.parse(localStorage.getItem(saveKey) || '[]'),
    entries => localStorage.setItem(saveKey, JSON.stringify(entries)))
}

function startHost() {
  const store = fileProfiles()
  store.legacyName = value => localSoloBoard().legacyName(value)
  const channel = new BroadcastChannel(channelKey)
  const peers = new Map()
  const send = (ws, data) => ws.link.postMessage({data})
  const lobby = createLobbyEngine(store,
    (ws, message) => send(ws, JSON.stringify(message)),
    (ws, game, seat, start, frame) => send(ws, encodeSnapshot(ws, game, seat, start, frame)), {
      randomInt: max => Math.floor(Math.random() * max),
      randomUUID: () => crypto.randomUUID(),
    })
  let last = performance.now(), frame = 0
  function tick() {
    const now = performance.now()
    if (now - last < 8) return
    if (peers.size) lobby.tick((now - last) / 1000, ++frame)
    last = now
  }
  const clock = setInterval(tick, 12)
  const cleanup = setInterval(() => {
    lobby.expire(Date.now())
    for (const peer of peers.values()) if (Date.now() - peer.seen > 90000) drop(peer.id)
  }, 15000)
  function drop(id) {
    const peer = peers.get(id)
    if (!peer) return
    peers.delete(id)
    lobby.disconnect(peer)
    peer.link.close()
  }
  // Discovery is shared. Keep private lineups and game packets on each
  // client's own link to the tab hosting the simulation.
  channel.onmessage = ({data: {connect:id}}) => {
    if (!id || peers.has(id)) return
    const peer = {id, readyState:1, seen:Date.now(), link:seatChannel(id)}
    peers.set(id,peer)
    peer.link.onmessage = ({data}) => receive(peer,data)
    peer.link.postMessage({connected:true})
  }
  function receive(peer, {packet, closing}) {
    if (closing) return drop(peer.id)
    // The foreground tab also drives the clock if Chrome throttles the
    // hosting window's background timers.
    if (document.hidden) tick()
    peer.seen = Date.now()
    if (!packet) return
    const msg = JSON.parse(packet)
    if (msg.op === 'ping') send(peer, '{"pong":true}')
    else lobby.input(peer, msg)
  }
  let release
  const lifetime = new Promise(resolve => { release = resolve })
  function stop() {
    clearInterval(clock)
    clearInterval(cleanup)
    // After an account switch this listener may run before the new
    // socket closes. Settle its game while the host can still send.
    drop(localSeat)
    channel.postMessage({stopped:true})
    for (const peer of peers.values()) peer.link.close()
    channel.close()
    host = null
    release()
  }
  window.addEventListener('pagehide', stop, {once:true})
  return {drop, lifetime}
}

// Mirror the socket callbacks consumed by online.js. No file URL or local
// player name is ever sent to a remote service.
export function openFileDuel() {
  const id = crypto.randomUUID()
  const channel = new BroadcastChannel(channelKey)
  const link = seatChannel(id)
  const socket = {
    readyState: 0, bufferedAmount: 0,
    send: packet => link.postMessage({packet}),
    close,
    pulse: () => { if (!host && !document.hidden) link.postMessage({}) },
  }
  const heartbeat = setInterval(() => link.postMessage({}), 10000)
  function close() {
    if (socket.readyState === 3) return
    socket.readyState = 3
    clearInterval(heartbeat)
    window.removeEventListener('pagehide', close, true)
    if (host) host.drop(id)
    else link.postMessage({closing:true})
    if (localSeat === id) localSeat = null
    link.close()
    channel.close()
  }
  window.addEventListener('pagehide', close, true)
  channel.onmessage = ({data}) => {
    if (data.stopped) {
      close()
      socket.onclose?.()
    }
  }
  link.onmessage = ({data}) => {
    if (data.connected) {
      socket.readyState = 1
      socket.onopen?.()
    } else socket.onmessage?.({data:data.data})
  }
  navigator.locks.request(channelKey, {ifAvailable:true}, lock => {
    if (socket.readyState === 3) return
    if (lock) host = startHost()
    localSeat = id
    channel.postMessage({connect:id})
    if (lock) return host.lifetime
  }).catch(() => {
    close()
    socket.onmessage?.({data:JSON.stringify({error:'无法读取本机存档，请允许浏览器保存本地数据。'})})
  })
  return socket
}
