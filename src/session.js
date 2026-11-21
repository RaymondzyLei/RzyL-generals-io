import { io } from 'socket.io-client';
import { patch, pickAttack } from './game.js';

const BOT_SITE = 'https://bot.generals.io';
const TIMEOUT_MS = 10_000;

export function runSession(options) {
  const { endpoint, userId, command } = options;
  return new Promise((resolve) => {
    const socket = io(endpoint, {
      transports: ['websocket'],
      autoConnect: false,
      reconnection: false,
      timeout: TIMEOUT_MS,
    });
    let ended = false;
    let replyTimer;

    function finish(code, error) {
      if (ended) return;
      ended = true;
      clearTimeout(replyTimer);
      if (error) console.error(error);
      socket.disconnect();
      resolve(code);
    }

    socket.on('connect_error', () => finish(1, 'connection failed'));
    socket.on('disconnect', (reason, details) => {
      const status = details?.description;
      const suffix = Number.isInteger(status) && status >= 100 && status <= 599 ? ` (HTTP ${status})` : '';
      finish(1, `disconnected: ${reason}${suffix}`);
    });

    if (command === 'register') {
      socket.once('connect', () => {
        if (ended) return;
        replyTimer = setTimeout(() => finish(1, 'username reply timeout'), TIMEOUT_MS);
        socket.emit('set_username', userId, options.username);
      });
      socket.once('error_set_username', (message) => {
        if (typeof message !== 'string') {
          finish(1, 'invalid username reply');
        } else if (message === '') {
          console.log('username accepted');
          finish(0);
        } else {
          finish(1, `username rejected: ${message.replaceAll(userId, '[redacted]')}`);
        }
      });
    } else {
      let playerIndex;
      let map;
      let cities;
      let lastAttackTurn;
      let votedToStart = false;
      socket.once('connect', () => {
        if (ended) return;
        socket.emit('join_private', options.roomId, userId);
        console.log(`room requested ${BOT_SITE}/games/${encodeURIComponent(options.roomId)}`);
      });
      socket.on('queue_update', (queue) => {
        if (ended || playerIndex !== undefined || votedToStart) return;
        // This socket only joined one room. The server can omit its ID in updates.
        if (!Number.isInteger(queue?.numPlayers) || queue.numPlayers < 2) return;
        votedToStart = true;
        socket.emit('set_force_start', options.roomId, true);
        console.log('force start requested');
      });
      socket.on('game_start', (data) => {
        if (ended || playerIndex !== undefined) return;
        if (!Number.isSafeInteger(data?.playerIndex) || data.playerIndex < 0) {
          finish(1, 'invalid game_start');
          return;
        }
        playerIndex = data.playerIndex;
        map = [];
        cities = [];
        lastAttackTurn = -1;
        const replayId = data.replay_id;
        console.log(typeof replayId === 'string' && replayId !== ''
          ? `game started ${BOT_SITE}/replays/${encodeURIComponent(replayId)}`
          : 'game started');
      });

      socket.on('game_update', (data) => {
        if (ended || playerIndex === undefined) return;
        const turn = data?.turn;
        if (!Number.isSafeInteger(turn) || turn < 0) {
          finish(1, 'invalid game_update');
          return;
        }

        let nextMap;
        let nextCities;
        try {
          nextMap = patch(map, data.map_diff);
          nextCities = patch(cities, data.cities_diff);
        } catch {
          finish(1, 'invalid game_update');
          return;
        }
        const [width, height] = nextMap;
        const cells = width * height;
        const mapLength = nextMap.length;
        // Keep the tunnel layer in the patch baseline, even though the strategy ignores it.
        if (!(width > 0 && height > 0 && (mapLength === 2 + 2 * cells || mapLength === 2 + 3 * cells))) {
          finish(1, 'invalid game_update');
          return;
        }

        map = nextMap;
        cities = nextCities;
        if (turn <= lastAttackTurn) return;
        const move = pickAttack(map, cities, playerIndex);
        if (!move) return;

        const firstAttack = lastAttackTurn === -1;
        lastAttackTurn = turn;
        const [from, to] = move;
        socket.emit('attack', from, to, false);
        if (firstAttack) console.log(`first attack turn=${turn} from=${from} to=${to}`);
      });

      function endGame(event) {
        if (ended || playerIndex === undefined) return;
        console.log(event);
        socket.emit('leave_game');
        finish(0);
      }

      socket.on('game_won', () => endGame('game_won'));
      socket.on('game_lost', () => endGame('game_lost'));
    }

    socket.connect();
  });
}
