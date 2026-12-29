import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createLobby } from '../server/lobby.js'
import { createProfiles } from '../src/player-profiles.js'
import { normalizeEquipment } from '../src/equipment.js'

function fixture() {
  const store = createProfiles([], () => {})
  const send = (ws, data) => ws.log.push(structuredClone(data))
  const lobby = createLobby(store, send, (ws, game, seat, start) =>
    send(ws, { start, state: game.state(seat) }),
  )
  function client(name) {
    const ws = { readyState: 1, log: [] }
    ws.send = (op, v, extra) => lobby.input(ws, { op, v, id: ws.room?.id, ...extra })
    ws.last = (key) => ws.log.findLast((p) => p[key] !== undefined)?.[key]
    ws.send('register', name)
    return ws
  }
  function pair(bestOf) {
    const players = [client('甲'), client('乙')]
    players.forEach((p) => p.send('queue', 'rated', { bestOf }))
    return players[0].room
  }
  function play(room) {
    const { bp, players, first } = room
    const [banA, banB] = bp.available(0)
    players[0].send('ban', banA)
    players[1].send('ban', banB)
    const pick1 = bp.available(0)[0]
    const pick2 = bp.available(1).find((id) => id !== pick1)
    players[0].send('preview', pick1)
    players[1].send('preview', pick2)
    players[0].send('pick', pick1)
    players[1].send('pick', pick2)
    for (const p of players) p.send('lockEquipment', null, { equipment: normalizeEquipment() })
    assert.equal(room.showdown, 4.6)
    lobby.tick(4.6, 1)
    assert.equal(room.game.first, first)
  }
  function win(room, seat, tick = true) {
    const g = room.game
    g.score = [9, 9]
    g.score[seat] = 10
    g.current.phase = 'point'
    g.current.winner = g.active === seat ? 1 : -1
    g.settle()
    if (tick) lobby.tick(0.01, 2)
  }
  return { lobby, client, pair, play, win, store }
}

test('ranked single, BO3, BO5 and casual queues never mix, even after the rating gap expires', () => {
  const { lobby, client } = fixture()
  const modes = [undefined, 3, 5, null]
  function join(i, name) {
    const p = client(name)
    p.send('queue', i === 3 ? undefined : 'rated', { bestOf: modes[i] })
    p.queuedAt -= 30000
    return p
  }
  const a = modes.map((_, i) => join(i, 'a' + i))
  lobby.tick(1, 40)
  assert.ok(a.every((p) => !p.room))
  for (const i of [2, 0, 3, 1]) {
    const rival = join(i, 'b' + i)
    assert.ok(rival.room)
    assert.equal(rival.room, a[i].room)
  }
  const bad = client('坏请求')
  bad.send('queue', 'rated', { bestOf: 7 })
  assert.match(bad.last('notice'), /赛制/)
  assert.equal(lobby.inspect().queued, 0)
})

test('one secret ban each, identical bans count once, live previews reserve only one role per seat', () => {
  const { pair, lobby } = fixture()
  const room = pair(3)
  const a = room.players[room.first],
    b = room.players[1 - room.first]
  assert.equal(a.last('paired').bp.mine, true)
  assert.equal(b.last('paired').bp.mine, true)
  a.send('ban', 'manong')
  a.send('lock', 'ma')
  a.send('lockCharacter', 'ma')
  a.send('lockEquipment', null, { equipment: normalizeEquipment() })
  assert.deepEqual(room.bp.bans, [null, null])
  assert.deepEqual(room.locked, [null, null])
  const before = b.log.length
  a.send('ban', 'gojo')
  a.send('ban', 'fan')
  assert.equal(b.log.length, before)
  assert.deepEqual(a.last('bp').bans, ['gojo', null])
  b.send('ban', 'gojo')
  assert.deepEqual(b.last('bp').bans, ['gojo', 'gojo'])
  assert.equal(room.bp.available(0).length, 10)
  b.send('pick', 'gojo')
  a.send('pick', 'gojo')
  assert.deepEqual(room.bp.picks, [null, null])
  a.send('preview', 'gojo')
  assert.deepEqual(room.bp.previews, [null, null])
  a.send('preview', 'liuge')
  assert.deepEqual(b.last('bp').previews, [null, 'liuge'])
  b.send('preview', 'fan')
  b.send('preview', 'liuge')
  b.send('pick', 'liuge')
  assert.deepEqual(b.last('bp').previews, ['fan', 'liuge'])
  assert.equal(b.last('notice'), undefined)
  assert.deepEqual(room.bp.picks, [null, null])
  b.send('preview', null)
  assert.deepEqual(a.last('bp').previews, ['liuge', null])
  a.send('preview', 'fan')
  b.send('preview', 'liuge')
  a.send('pick', 'fan')
  a.send('preview', 'ma')
  assert.deepEqual(b.last('bp').picks, [null, 'fan'])
  assert.deepEqual(b.last('bp').previews, ['liuge', 'fan'])
  b.send('pick', 'liuge')
  assert.equal(room.bp.stage, 'equipment')
  a.send('lockEquipment', null, { equipment: normalizeEquipment({ blade: 'jpen' }) })
  assert.ok(!JSON.stringify(b.log).includes('jpen'))
  assert.equal(a.last('showdown'), undefined)
  lobby.disconnect(b)
  assert.equal(a.last('rating'), undefined)
})

test('players can swap previous characters but cannot repeat their own', () => {
  const { pair, lobby, play, win } = fixture()
  const room = pair(3)
  const [a, b] = room.players
  play(room)
  const [x, y] = room.locked
  win(room, 1)
  lobby.tick(61, 4)
  a.send('ban', 'sukuna')
  b.send('ban', 'gojo')
  assert.equal(room.bp.available(0).length, 8)
  a.send('preview', x)
  b.send('preview', y)
  assert.deepEqual(room.bp.previews, [null, null])
  assert.deepEqual(room.bp.picks, [null, null])
  b.send('preview', x)
  a.send('preview', y)
  b.send('pick', x)
  a.send('pick', y)
  assert.deepEqual(room.locked, [y, x])
})

for (const [bestOf, winners, gain] of [
  [3, [1, 1], 18],
  [3, [0, 1, 0], 17],
  [5, [0, 0, 0], 19],
  [5, [1, 1, 0, 1], 18],
  [5, [1, 0, 1, 0, 0], 17],
]) {
  test('BO' + bestOf + ' rotates serve, resets bans and settles once after ' + winners.length + ' games', () => {
    const { pair, play, win, lobby, store, client } = fixture()
    const room = pair(bestOf)
    const [a, b] = room.players,
      first = room.first
    const viewer = client('观众')
    viewer.send('hall', true)
    for (const [i, winner] of winners.entries()) {
      assert.equal(room.first, first ^ i % 2)
      assert.deepEqual(room.bp.bans, [null, null])
      assert.equal(room.bp.used[0].length, i)
      assert.equal(room.bp.used[1].length, i)
      if (i) {
        assert.deepEqual(a.last('paired').bp.used, room.bp.used[0])
      }
      play(room)
      if (!i) {
        viewer.send('watch', room.id)
        viewer.send('seat', 2)
      }
      assert.equal(viewer.last('watching').id, room.id)
      assert.equal(room.viewers.get(viewer), 2)
      win(room, winner)
      assert.deepEqual(a.last('series').wins, b.last('series').wins.slice().reverse())
      for (const list of room.bp.used) assert.equal(new Set(list).size, i + 1)
      assert.notEqual(room.locked[0], room.locked[1])
      if (i < winners.length - 1) {
        assert.equal(store.standings().total, 0)
        assert.equal(a.last('rating'), undefined)
        assert.equal(viewer.last('watchEnded'), undefined)
        const id = room.id
        a.send('nextGame')
        a.send('nextGame')
        assert.equal(room.id, id)
        b.send('nextGame')
        assert.notEqual(room.id, id)
        room.players[room.first].send('ban', 'ma', { id })
        assert.deepEqual(room.bp.bans, [null, null])
      }
    }
    assert.equal(viewer.last('watching').bestOf, bestOf)
    assert.ok(viewer.last('watchEnded'))
    assert.equal(a.last('series').finished, true)
    const winner = room.players[winners.at(-1)]
    const loser = room.players[1 - winners.at(-1)]
    assert.deepEqual(winner.last('rating'), { before: 1500, delta: gain, after: 1500 + gain, marginDelta: gain - 16 })
    assert.deepEqual(loser.last('rating'), { before: 1500, delta: -gain, after: 1500 - gain, marginDelta: 16 - gain })
    assert.deepEqual(store.standings().rows.map(p => p.rating), [1500 + gain, 1500 - gain])
    a.send('nextGame')
    lobby.tick(70, 3)
    lobby.disconnect(b)
    assert.equal(a.log.filter((p) => p.rating).length, 1)
    assert.equal(store.standings().total, 2)
    assert.equal(store.get('甲').wins + store.get('甲').losses, 1)
  })
}

test('forfeits at a tied score only transfer base Elo, even if the client claims a margin', () => {
  for (const stage of ['break', 'draft', 'play', 'serve']) {
    const { lobby, pair, play, win } = fixture()
    const room = pair(5)
    for (const seat of [0, 1]) {
      play(room)
      win(room, seat)
      if (seat === 0 || stage !== 'break') lobby.tick(61, 1)
    }
    if (stage === 'play' || stage === 'serve') play(room)
    const [a, b] = room.players
    if (stage === 'serve') lobby.tick(46, 2)
    else a.send('leave', null, { margin: 3, bestOf: 5 })
    assert.equal(Math.abs(a.last('rating').delta), 16, stage)
    assert.equal(a.last('rating').delta, -b.last('rating').delta)
    assert.equal(b.last('rating').marginDelta, undefined)
  }
})

test('only a positive lead in completed games earns a margin bonus after a disconnect', () => {
  for (const seat of [0, 1]) {
    const { lobby, pair, play, win } = fixture()
    const room = pair(5)
    for (let i = 0; i < 2; i++) {
      play(room)
      win(room, 0)
      lobby.tick(61, 1)
    }
    play(room)
    lobby.disconnect(room.players[seat])
    const gain = room.players[1 - seat].last('rating').delta
    assert.equal(gain, seat === 0 ? 16 : 18)
    assert.equal(room.players[seat].last('rating').delta, -gain)
  }
})

test('timeouts can advance BP, equipment and intermission, but serve expiry ends the whole series', () => {
  const { lobby, pair, win } = fixture()
  const room = pair(5)
  function timeoutDraft() {
    lobby.tick(21, 1)
    const id = room.bp.available(1)[0]
    room.players[1].send('preview', id)
    lobby.tick(21, 1)
    assert.equal(room.bp.picks[1], id)
    assert.notEqual(room.bp.picks[0], id)
    lobby.tick(46, 2)
    lobby.tick(5, 2)
  }
  timeoutDraft()
  assert.ok(room.game)
  win(room, 1)
  lobby.tick(61, 2)
  assert.equal(room.bp.stage, 'ban')
  timeoutDraft()
  const server = room.players[room.game.active]
  lobby.tick(46, 4)
  assert.equal(server.last('state').cause, '发球超时')
  assert.equal(server.last('series').finished, true)
  assert.equal(server.last('rating').delta, server === room.players[0] ? -17 : -16)
})

test('leaving after kickoff forfeits even during intermission, the next draft or VS, but not after match point', () => {
  for (const stage of ['play', 'break', 'draft', 'vs', 'final', 'admin']) {
    const { lobby, pair, win, play } = fixture()
    const room = pair(3)
    const [a, b] = room.players
    play(room)
    if (stage !== 'play') win(room, 0)
    if (!['play', 'break'].includes(stage)) {
      lobby.tick(61, 1)
      if (stage === 'final') {
        play(room)
        win(room, 0, false)
      }
      if (stage === 'vs') {
        lobby.tick(21, 2)
        lobby.tick(21, 2)
        lobby.tick(46, 2)
      }
    }
    if (stage === 'admin') {
      lobby.manage({ op: 'close', id: room.id, code: room.code, status: '禁用中' })
      assert.equal(a.last('rating'), undefined)
    } else {
      lobby.disconnect(a)
      assert.equal(b.last('rating').delta, stage === 'final' ? -18 : 16, stage)
      assert.equal(b.log.filter((p) => p.rating).length, 1)
    }
  }
})
