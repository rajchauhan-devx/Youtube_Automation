import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { runMedia } from '../dist/services/media-process.js';
import { configureVidsComposer, exportVidsDocument, prepareVidsClip } from '../dist/services/flow/google-vids-worker.js';

test('Vids composer configures the generated clip and its portrait document before submission', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <button role="combobox" aria-label="Video size" onclick="size.hidden=false">16:9</button>
      <div id="size" hidden><button role="menuitemradio" onclick="document.body.dataset.canvas='portrait';size.hidden=true">Portrait 9:16</button></div>
      <button aria-label="Expand" onclick="this.hidden=true;settings.hidden=false">Expand</button>
      <section role="tabpanel" aria-label="Create">
        <div contenteditable="true" role="textbox" aria-label="Describe your video"></div>
        <button id="settings" aria-expanded="false" hidden onclick="options.hidden=!options.hidden;this.setAttribute('aria-expanded',!options.hidden)"></button>
        <button onclick="document.body.dataset.submitted='yes'">Generate</button>
      </section>
      <aside id="options" hidden>
        <button id="res" onclick="quality.hidden=!quality.hidden">720p</button>
        <div id="quality" hidden><button role="menuitemradio" onclick="res.textContent='1080p'; quality.hidden=true;label()">1080p</button></div>
        <label><input type="radio" name="orientation" value="Landscape" checked onchange="label()">Landscape</label>
        <label><input type="radio" name="orientation" value="Portrait" onchange="label()">Portrait</label>
        <input id="seconds" type="range" min="3" max="15" value="10" aria-label="Video duration" oninput="label()">
      </aside>
      <script>function label(){settings.setAttribute('aria-label','Generation settings: Omni, '+res.textContent+', '+document.querySelector('[name=orientation]:checked').value+', '+seconds.value+' seconds')}label()</script>`);
    const generate = await configureVidsComposer(page, {
      aspect: 'portrait', duration: 4, resolution: '1080p', promptWrapped: 'A close-up of drops rolling off a leaf.',
    });
    assert.equal(await generate.isEnabled(), true);
    assert.equal(await page.locator('body').getAttribute('data-submitted'), null);
    assert.equal(await page.locator('body').getAttribute('data-canvas'), 'portrait');
    assert.equal(await page.locator('#settings').getAttribute('aria-label'), 'Generation settings: Omni, 1080p, Portrait, 4 seconds');
  } finally {
    await browser.close();
  }
});

test('the official download action obtains an MP4 and scene preparation trims the canvas tail', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tubeflow-vids-'));
  const browser = await chromium.launch({ headless: true });
  try {
    const raw = path.join(dir, 'source.mp4');
    const download = path.join(dir, 'download.mp4');
    const output = path.join(dir, 'clip.mp4');
    await runMedia('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30', '-t', '5', '-c:v', 'libx264', raw]);
    const payload = (await fs.readFile(raw)).toString('base64');
    const page = await browser.newPage({ acceptDownloads: true });
    await page.setContent(`
      <button role="menuitem" onclick="downloadMenu.hidden=false">File</button>
      <button role="menuitem" id="downloadMenu" hidden onmouseover="mp4.hidden=false">Download</button>
      <a role="menuitem" id="mp4" download="Vid.mp4" hidden href="data:video/mp4;base64,${payload}">MP4 video (.mp4)</a>`);
    await exportVidsDocument(page, download);
    assert.deepEqual(await fs.readFile(download), await fs.readFile(raw));
    await prepareVidsClip(download, output, { aspect: 'landscape', duration: 3, resolution: '720p', signal: new AbortController().signal });
    const info = JSON.parse(await runMedia('ffprobe', ['-v','error','-select_streams','v:0','-show_streams','-of','json',output])).streams[0];
    assert.equal(info.width, 1280);
    assert.equal(info.height, 720);
    assert.equal(Number(info.duration), 3);
    await assert.rejects(prepareVidsClip(download, output, { aspect: 'portrait', duration: 3 }), /wrong aspect ratio/);
  } finally {
    await browser.close();
    for (const file of await fs.readdir(dir)) await fs.unlink(path.join(dir, file));
    await fs.rmdir(dir);
  }
});
