import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMainThread } from 'node:worker_threads';

// A render worker must inherit the workspace of the test that started it.
if (isMainThread) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'mactube-test-'));
  process.env.TUBEFLOW_DATA_DIR = workspace;
  process.once('exit', () => fs.rmSync(workspace, { recursive: true, force: true }));
}
