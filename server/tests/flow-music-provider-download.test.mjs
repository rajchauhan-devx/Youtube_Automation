import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { downloadGeneratedFlowSong, openFlowMusicLibrary } from '../dist/services/flow-music/provider-download.js';

const studio = 'https://music.test';
const generated = 'data:audio/mpeg;base64,' + Buffer.from('generated song payload').toString('base64');
const demo = 'data:audio/mpeg;base64,' + Buffer.from('unrelated demo payload').toString('base64');
const controls = source => `<button aria-label="More options for Title" onclick="document.querySelector('#download').hidden = false">More options for Title</button>
  <div id="download" role="menuitem" hidden onclick="document.querySelector('#mp3').hidden = false">Download</div>
  <a id="mp3" role="menuitem" href="${source}" download="track.mp3" hidden>MP3</a>`;
const fullCard = (id, source) => `<div role="button" aria-label="Open details for Title"><a href="/song/${id}">Title</a>${controls(source)}</div>`;

test('Flow Music downloads only the song from the active session', async () => {
  const browser = await chromium.launch({ headless: true });
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-music-download-'));
  try {
    const page = await browser.newPage({ acceptDownloads: true });
    await page.route(`${studio}/**`, route => route.fulfill({
      contentType: 'text/html',
      body: `<audio src="${demo}"></audio><a href="${demo}" download="wrong.mp3">Download demo</a><main>${fullCard('fresh-song', generated)}</main>`,
    }));
    await page.goto(`${studio}/session/current`);
    const output = path.join(directory, 'song.mp3');
    assert.equal(await downloadGeneratedFlowSong({ page, existing: new Set(), output, cancelled: () => false }), true);
    assert.equal(await fs.readFile(output, 'utf8'), 'generated song payload');
  } finally {
    await browser.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('Flow Music comparison picks a newly added track over an old song with the same title', async () => {
  const browser = await chromium.launch({ headless: true });
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-music-comparison-'));
  try {
    const context = await browser.newContext({ acceptDownloads: true });
    let generatedSong = false;
    await context.route(`${studio}/**`, route => {
      const library = new URL(route.request().url()).pathname === '/library/my-songs';
      const content = library
        ? `<h1>Songs</h1><button>Library</button><a href="/song/old-song">Title</a>${generatedSong ? fullCard('chosen-song', generated) : ''}`
        : '<div role="button" aria-label="Open details for Title"><button>Choose</button></div>';
      return route.fulfill({ contentType: 'text/html', body: `<main>${content}</main>` });
    });
    const page = await context.newPage();
    await page.goto(`${studio}/session/current`);
    const catalog = await openFlowMusicLibrary(page);
    assert.deepEqual([...catalog.existing], ['/song/old-song']);
    generatedSong = true;
    const output = path.join(directory, 'song.mp3');
    assert.equal(await downloadGeneratedFlowSong({ page, ...catalog, output, cancelled: () => false }), true);
    assert.equal(await fs.readFile(output, 'utf8'), 'generated song payload');
  } finally {
    await browser.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
});
