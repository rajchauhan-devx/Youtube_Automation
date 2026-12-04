import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import '../../tests/isolated-workspace.mjs';
import { findReferenceImageForScene } from '../dist/services/flow/jobs.js';
import { generatedDir } from '../dist/services/workspace.js';

test('findReferenceImageForScene resolves master image or scene image for active script', () => {
  const scriptId = 'reference-image-test';
  const fixtureDir = path.join(generatedDir(), scriptId);
  fs.mkdirSync(fixtureDir, { recursive: true });
  const samplePng = path.join(fixtureDir, 'image-00-sample.png');
  fs.writeFileSync(samplePng, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));

  const scene0 = findReferenceImageForScene(scriptId, 0);
  assert.ok(scene0, 'Should find scene 0 image on disk');
  assert.ok(scene0.endsWith('.png'), 'Should be a PNG file');

  // Scene 1 (which only had video initially) falls back to Scene 0 master character frame
  const scene1 = findReferenceImageForScene(scriptId, 1);
  assert.ok(scene1, 'Should find fallback master reference image for scene 1');
  assert.ok(scene1.endsWith('.png'), 'Should be a PNG file');
});
