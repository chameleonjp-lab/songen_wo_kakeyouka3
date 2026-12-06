import assert from 'node:assert/strict'
import { test } from 'vitest'
import { RoomSession } from '../worker/room.js'
test('authoritative actual room starts twice only for two matches, not waiting/reconnect', () => {
  const room = new RoomSession(undefined, { rankingsPublic: true })
  const profile = (hash, name = '') => ({ hash, name, faceId: 0, playerId: name ? 'a'.repeat(64) : null });
  const first = '00000000-0000-4000-8000-000000000099', second = '00000000-0000-4000-8000-000000000100'
  room.register('create', '0038', profile('owner', 'Fixture'), 0)
  room.register('join', '0038', profile('guest'), 0)
  const host = room.connect('owner', null, 0); let guest = room.connect('guest', null, 0)
  room.setReady(0, host.generation, true, 0)
  assert.equal(room.start(first, 400), false)
  room.setReady(1, guest.generation, true, 0)
  assert.equal(room.start(first, 2999), false)
  assert.deepEqual(room.drainEvents(), [])
  assert.ok(room.start(first, 3000))
  const starts = room.drainEvents()
  assert.deepEqual(starts.map(e => [e.matchId, e.seat, e.kind, e.displayName, e.startedAt]), [
    [first, 0, 'start', 'Fixture', 3000], [first, 1, 'start', null, 3000],
  ])
  assert.equal(room.start(first, 3001), false)
  room.disconnect(1, guest.generation, 3002)
  guest = room.connect('guest', first, 3003)
  room.advancePresence(3004)
  assert.equal(room.matchId, first)
  assert.deepEqual(room.drainEvents(), [])
  assert.ok(room.finishOnce(first, 'timeout', ['draw', 'draw'], 3005))
  assert.deepEqual(room.drainEvents().map(e => [e.kind,e.seat]), [['result',0]])
  assert.ok(room.returnToRoom(1, guest.generation, first, 3006))
  const returnedHost = room.connect('owner', null, 3007)
  assert.equal(returnedHost.seat, 0)
  room.setReady(0, returnedHost.generation, true, 3008)
  room.setReady(1, guest.generation, true, 3009)
  assert.ok(room.start(second, 6009))
  assert.deepEqual(room.drainEvents().map(e => [e.matchId,e.seat,e.kind]), [[second,0,'start'],[second,1,'start']])
})
