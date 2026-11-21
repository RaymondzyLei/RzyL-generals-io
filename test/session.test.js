import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { Server } from 'socket.io';
import { runSession } from '../src/session.js';

async function runAgainstServer(t, options, configure) {
  const httpServer = createServer();
  const server = new Server(httpServer);
  t.after(() => server.close());

  const listening = once(httpServer, 'listening', { signal: t.signal });
  httpServer.listen(0, '127.0.0.1');
  await listening;

  const events = [];
  const disconnected = new Promise((resolve) => {
    server.once('connection', (socket) => {
      socket.onAny((...event) => events.push(event));
      socket.once('disconnect', resolve);
      configure(socket);
    });
  });

  const endpoint = `http://127.0.0.1:${httpServer.address().port}`;
  const session = runSession({ endpoint, userId: 'test-user', ...options });
  const [code] = await Promise.all([session, disconnected]);
  return { code, events };
}

for (const [name, reply, code] of [
  ['accepts a registered username', '', 0],
  ['fails when the username is taken', 'Username taken.', 1],
]) {
  test(name, { timeout: 5000 }, async (t) => {
    const username = '[Bot] Test';
    const result = await runAgainstServer(t, { command: 'register', username }, (socket) => {
      socket.once('set_username', () => socket.emit('error_set_username', reply));
    });

    assert.deepEqual(result, { code, events: [['set_username', 'test-user', username]] });
  });
}

const match = { command: 'match', roomId: 'test-room' };
const roomEvents = [
  ['join_private', match.roomId, 'test-user'],
  ['set_force_start', match.roomId, true],
];
const start = { playerIndex: 0, replay_id: 'test-replay' };

function confirmRoom(socket) {
  socket.once('join_private', () => {
    socket.emit('queue_update', { queue_id: match.roomId, numPlayers: 2 });
  });
}

test('votes to start only after the private room has two players', { timeout: 5000 }, async (t) => {
  let secondPlayerJoined = false;
  const result = await runAgainstServer(t, match, (socket) => {
    socket.once('join_private', () => {
      socket.emit('queue_update', { numPlayers: 1, numForce: [], isForcing: false });
      const arrival = setTimeout(() => {
        secondPlayerJoined = true;
        const update = { numPlayers: 2, numForce: [], isForcing: false };
        socket.emit('queue_update', update);
        socket.emit('queue_update', update);
      }, 100);
      socket.once('disconnect', () => clearTimeout(arrival));
    });
    socket.once('set_force_start', () => {
      if (!secondPlayerJoined) {
        socket.disconnect(true);
        return;
      }
      socket.emit('game_start', start);
      socket.emit('game_won');
    });
  });

  assert.deepEqual(result, { code: 0, events: [...roomEvents, ['leave_game']] });
});

test('joins a private room and leaves exactly once after a loss', { timeout: 5000 }, async (t) => {
  const result = await runAgainstServer(t, match, (socket) => {
    confirmRoom(socket);
    socket.once('set_force_start', () => {
      socket.emit('game_start', start);
      socket.emit('game_lost', { killer: 1 });
      socket.emit('game_won');
    });
  });

  assert.deepEqual(result, { code: 0, events: [...roomEvents, ['leave_game']] });
});

test('applies modern map patches and attacks only once a city is gone', { timeout: 5000 }, async (t) => {
  const result = await runAgainstServer(t, match, (socket) => {
    confirmRoom(socket);
    socket.once('set_force_start', () => {
      socket.emit('game_start', start);
      socket.emit('game_update', {
        turn: 1,
        map_diff: [0, 20, 3, 2, 1, 0, 4, 0, 0, 0, -1, -2, 0, -1, -4, -2, 0, 0, 0, 0, 0, 0],
        cities_diff: [],
      });
      socket.emit('game_update', { turn: 2, map_diff: [13, 1, -1, 6], cities_diff: [0, 1, 5] });
      socket.emit('game_update', { turn: 3, map_diff: [20], cities_diff: [] });
    });
    socket.once('attack', () => socket.emit('game_won'));
  });

  assert.deepEqual(result, {
    code: 0,
    events: [...roomEvents, ['attack', 2, 5, false], ['leave_game']],
  });
});

test('waits for a winnable capture and chooses the largest surplus', { timeout: 5000 }, async (t) => {
  const result = await runAgainstServer(t, match, (socket) => {
    confirmRoom(socket);
    socket.once('set_force_start', () => {
      socket.emit('game_start', start);
      socket.emit('game_update', {
        turn: 1,
        map_diff: [0, 18, 8, 1, 6, 6, 0, 8, 8, 0, 15, 18, 0, 1, -2, 0, 1, -2, 0, 1],
        cities_diff: [],
      });
      socket.emit('game_update', {
        turn: 2,
        map_diff: [3, 1, 3, 2, 1, 2, 11],
        cities_diff: [],
      });
    });
    socket.once('attack', () => socket.emit('game_won'));
  });

  assert.deepEqual(result, {
    code: 0,
    events: [...roomEvents, ['attack', 3, 4, false], ['leave_game']],
  });
});

test('reports a server disconnect after a move without claiming a result', { timeout: 5000 }, async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const result = await runAgainstServer(t, match, (socket) => {
    confirmRoom(socket);
    socket.once('set_force_start', () => {
      socket.emit('game_start', start);
      socket.emit('game_update', { turn: 1, map_diff: [0, 6, 2, 1, 4, 1, 0, 1], cities_diff: [] });
    });
    socket.once('attack', () => socket.disconnect(true));
  });

  assert.deepEqual(result, { code: 1, events: [...roomEvents, ['attack', 0, 1, false]] });
  assert.deepEqual(errors.mock.calls.map(({ arguments: args }) => args), [['disconnected: io server disconnect']]);
});
