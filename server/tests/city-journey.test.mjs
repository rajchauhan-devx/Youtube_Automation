import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'directed-journey-'));
process.env.TUBEFLOW_DATA_DIR = temp;
delete process.env.GEMINI_API_KEY;
const { cityJourney, journeyCueTime } = await import('../dist/services/city-journey.js');
const { runMotionGraphicsDirector } = await import('../dist/services/motion-graphics-director.js');
const { store } = await import('../dist/services/store.js');
test.after(() => fs.rmSync(temp, { recursive: true, force: true }));

test('resolve a directional route and anchor it to the spoken departure', () => {
  assert.equal(cityJourney('We flew from New Delhi to Colombo.').from, 'New Delhi');
  assert.equal(cityJourney('मुंबई से कोलंबो तक।').to, 'कोलंबो');
  assert.equal(cityJourney('Delhi and Colombo'), undefined);
  assert.equal(cityJourney('from Mumbai to मुंबई'), undefined);
  assert.equal(cityJourney('from Mumbai to ColomboTown'), undefined);
  assert.equal(journeyCueTime('We flew from Mumbai to Colombo', 'from Mumbai to Colombo', 5, 12, [5, 5.2, 6.1]), 6.1);
});

test('automatic visual export keeps quiet scenes clean and builds a seekable map while preserving the script', async () => {
  const scenePlan = { scenes: [{ narration: 'The family sat quietly.' }, { narration: 'We flew from Mumbai to Colombo.' }] };
  store.add('scripts', { id: 'flight', scenePlan, extraPopups: [] });
  const result = await runMotionGraphicsDirector({ scriptId: 'flight', forRender: true });
  assert.deepEqual(result.graphics.map(g => [g.sceneIndex, g.type]), [[1, 'city_route_map']]);
  assert.match(result.graphics[0].render.html, /class="atlas-camera"/);
  assert.match(result.graphics[0].render.js, /strokeDashoffset/);
  assert.deepEqual(result.script.scenePlan, scenePlan);
  assert.deepEqual(result.script.extraPopups, []);
  assert.ok(result.report.inputHash);
});
