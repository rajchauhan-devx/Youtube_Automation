import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';

test('Movie production saves the shot generator and budgets Flow credits separately', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tubeflow-vids-movie-'));
  process.env.TUBEFLOW_DATA_DIR = directory;
  const { moviesRouter } = await import('../dist/routes/movies.js');
  const { workspaceContext } = await import('../dist/services/workspace.js');
  const app = express();
  app.use(express.json());
  app.use('/movies', (_req, _res, next) => workspaceContext.run({ accountId: 'default', profile: 'long' }, next), moviesRouter);
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}/movies`;
  const request = (suffix, method, body) => fetch(base + suffix, {
    method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  try {
    for (const provider of ['google-vids', 'google-flow']) {
      const created = await request('', 'POST', { title: 'Video generator check' });
      assert.equal(created.status, 201);
      const draft = await created.json();
      const shot = { id: 'shot', speaker: '', dialogue: '', boardPrompt: 'A cloudy sky', videoPrompt: 'Clouds drift away slowly',
        provider, model: 'veo-3.1-fast', duration: 4, in: 0, out: 4, rate: 1 };
      const plan = { ...draft.plan, creditBudget: 1, topic: 'A cloud', story: 'The sky clears', screenplay: 'Clouds disperse',
        scenes: [{ id: 'scene', title: 'Opening', purpose: 'Establish location', shots: [shot] }] };
      const saved = await request(`/${draft.id}`, 'PUT', { revision: draft.revision, plan });
      assert.equal(saved.status, 200);
      const movie = await saved.json();
      assert.equal(movie.plan.scenes[0].shots[0].provider, provider);
      const started = await request(`/${draft.id}/actions`, 'POST', { revision: movie.revision, action: 'start' });
      assert.equal(started.status, provider === 'google-vids' ? 200 : 400);
    }
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    assert.equal(path.dirname(directory), os.tmpdir());
    await fs.rm(directory, { recursive: true, force: true });
  }
});
