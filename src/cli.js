import { runSession } from './session.js';

const [command, value, ...extra] = process.argv.slice(2);
const userId = process.env.BOT_USER_ID;
const validArgument = command === 'match'
  ? Boolean(value?.trim())
  : command === 'register' && value?.startsWith('[Bot]') && Boolean(value.slice('[Bot]'.length).trim());

if (!validArgument || extra.length) {
  console.error('Usage: pnpm start register <username> | pnpm start match <room-id>');
  process.exitCode = 2;
} else if (!userId?.trim()) {
  console.error('BOT_USER_ID is required');
  process.exitCode = 2;
} else {
  const endpoint = 'https://botws.generals.io';
  process.exitCode = await runSession(command === 'register'
    ? { endpoint, userId, command, username: value }
    : { endpoint, userId, command, roomId: value });
}
