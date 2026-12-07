// Antigravity uses this local client with its own editorial decisions.
import fs from 'node:fs';
import path from 'node:path';

const [account, profile, episode, command = 'status', param] = process.argv.slice(2);
if (
  [account, episode].some((k) => !k || !/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(k)) ||
  !['shorts', 'mixed', 'long'].includes(profile)
) {
  console.error(
    'node scripts/director.mjs ACCOUNT shorts|long|mixed EPISODE status|preferences|sounds|library|register|import|popup|compare|choose|export|review|retention [request.json or search text]'
  );
  process.exit(2);
}
const base =
  'http://127.0.0.1:' +
  (process.env.PORT || '3001') +
  '/api/accounts/' +
  account +
  '/profiles/' +
  profile +
  '/director';
const routes = {
  status: episode,
  preferences: 'preferences',
  sounds: 'sounds',
  library: 'library?q=' + encodeURIComponent(param || ''),
  register: episode + '/library',
  popup: episode + '/popup',
  import: episode + '/library/import',
  compare: episode + '/compare',
  choose: episode + '/choose',
  export: episode + '/export',
  retention: episode + '/retention',
  review: episode + '/review',
};
if (!Object.hasOwn(routes, command)) throw Error('Unknown director command ' + command);
const read = ['status', 'preferences', 'sounds', 'library'].includes(command);
let body = read ? undefined : fs.readFileSync(param || 0, 'utf8').replace(/^\uFEFF/, '');
let headers = read ? {} : { 'Content-Type': 'application/json' };
if (command === 'import') {
  const { file, ...meta } = JSON.parse(body);
  routes.import += '?extension=' + encodeURIComponent(path.extname(file).slice(1).toLowerCase());
  headers = {
    'Content-Type': 'application/octet-stream',
    'x-director-asset': encodeURIComponent(JSON.stringify(meta)),
  };
  body = fs.readFileSync(file);
}
const result = await fetch(base + '/' + routes[command], {
  method: read ? 'GET' : 'POST',
  headers,
  body,
});
const data = await result.json();
if (!result.ok) {
  console.error(data.error ?? data);
  process.exitCode = 1;
} else console.log(JSON.stringify(data, null, 2));
