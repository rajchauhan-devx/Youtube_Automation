import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));

test('production serves the built app and loads configuration before the workspace', { timeout: 30_000 }, async () => {
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'mactube-startup-'));
  let child;
  let exited;
  let output = '';
  try {
    const socket = net.createServer().listen(0, '127.0.0.1');
    await once(socket, 'listening');
    const { port } = socket.address();
    await new Promise(resolve => socket.close(resolve));

    const server = path.join(fixture, 'server');
    const data = path.join(fixture, 'workspace');
    await fs.mkdir(server);
    await Promise.all([
      fs.copyFile(path.join(root, 'server/package.json'), path.join(server, 'package.json')),
      fs.cp(path.join(root, 'server/dist'), path.join(server, 'dist'), { recursive: true }),
      fs.symlink(path.join(root, 'server/scripts'), path.join(server, 'scripts'), 'dir'),
      fs.symlink(path.join(root, 'dist'), path.join(fixture, 'dist'), 'dir'),
      fs.symlink(path.join(root, 'node_modules'), path.join(fixture, 'node_modules'), 'dir'),
      fs.symlink(path.join(root, 'server/node_modules'), path.join(server, 'node_modules'), 'dir'),
      fs.writeFile(path.join(server, '.env'), `PORT=${port}\nHOST=127.0.0.1\nTUBEFLOW_DATA_DIR="${data}"\n`),
    ]);
    const env = { ...process.env, NODE_ENV: 'production' };
    delete env.PORT;
    delete env.HOST;
    delete env.TUBEFLOW_DATA_DIR;
    child = spawn(process.execPath, [path.join(server, 'dist/index.js')], { cwd: fixture, env });
    exited = once(child, 'exit');
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });

    const base = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 15_000;
    let ready = false;
    while (!ready && Date.now() < deadline && child.exitCode === null) {
      ready = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1000) })
        .then(async response => response.ok && (await response.json()).status === 'ok', () => false);
      if (!ready) await delay(125);
    }
    assert.ok(ready, output);
    const lock = path.join(data, 'editing-scheduler.lock');
    assert.equal(JSON.parse(await fs.readFile(lock, 'utf8')).pid, child.pid);

    const page = await fetch(base);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('cache-control'), 'no-cache');
    const html = await page.text();
    const assetPath = html.match(/src="(\/assets\/[^"\s]+\.js)"/)?.[1];
    assert.ok(assetPath, 'The production index should reference a compiled script');
    const asset = await fetch(base + assetPath);
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get('cache-control'), /immutable/);
    await asset.arrayBuffer();

    const missing = await fetch(`${base}/api/nonexistent`);
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: 'Not found' });
    const malformed = await fetch(`${base}/api/health`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{invalid',
    });
    assert.equal(malformed.status, 400);
    assert.deepEqual(await malformed.json(), { error: 'Invalid request body' });

    child.kill('SIGTERM');
    assert.deepEqual(await exited, [0, null]);
    await assert.rejects(fs.access(lock), { code: 'ENOENT' });
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await exited;
    }
    await fs.rm(fixture, { recursive: true, force: true });
  }
});
