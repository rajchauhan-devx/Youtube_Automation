import { studioRoot } from './startup-environment.js';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import { healthRouter } from './routes/health.js';
import { llmRouter } from './routes/llm.js';
import { scriptsRouter } from './routes/scripts.js';
import { generateRouter } from './routes/generate.js';
import { ttsRouter } from './routes/tts.js';
import { renderRouter } from './routes/render.js';
import { youtubeRouter } from './routes/youtube.js';
import { facebookRouter } from './routes/facebook.js';
import { instagramRouter } from './routes/instagram.js';
import { accountsRouter } from './routes/accounts.js';
import { workspacesRouter } from './routes/workspaces.js';
import { presenterRouter } from './routes/presenter.js';
import { setupRouter } from './routes/setup.js';
import { flowRouter } from './routes/flow.js';
import { editingRouter } from './routes/editing.js';
import { editingConfig } from './services/editing/config.js';
import { acquireSchedulerLock } from './services/editing/repository.js';
import { initializeTopicNotes } from './services/topic-notes.js';
import { StoreCorruptionError } from './services/store.js';
import { recoveryRouter } from './routes/recovery.js';
import { workspaceMutationGuard } from './services/workspace-activity.js';

import { supervisorRouter } from './routes/supervisor.js';
import { retentionRouter } from './routes/retention.js';
import { writersRoomRouter } from './routes/writers-room.js';
import { visionQaRouter } from './routes/vision-qa.js';
import { mediaImportRouter } from './routes/media-import.js';
import { extraPopupsRouter } from './routes/extra-popups.js';
import { flowMusicRouter } from './routes/flow-music.js';
import { blenderRouter } from './routes/blender.js';

const app = express();
const production = process.env.NODE_ENV === 'production';
const clientDist = path.join(studioRoot, 'dist');
const clientIndex = path.join(clientDist, 'index.html');
const PORT = Number(process.env.PORT || '3001');
const HOST = process.env.HOST || '127.0.0.1';

if (process.platform !== 'darwin') throw new Error(`MacTube Studio requires macOS (detected ${process.platform}).`);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error('PORT must be an integer from 1 to 65535.');
if (production && !fs.existsSync(clientIndex)) throw new Error('The built frontend is missing. Run npm run build:all before starting the studio.');

try { initializeTopicNotes(); } catch (error) { if (error instanceof StoreCorruptionError) console.error(error.message); else throw error; }
editingConfig();
acquireSchedulerLock();

app.disable('x-powered-by');
app.use((req, res, next) => {
  const allowed = process.env.CORS_ORIGIN || 'http://localhost:5173';
  const origin = req.get('origin');
  const localOrigin = `${req.protocol}://${req.get('host')}`;
  if (origin && origin !== allowed && origin !== localOrigin) {
    res.status(403).json({ error: 'Origin is not allowed' });
    return;
  }
  next();
});

app.use(cors({ origin: process.env.CORS_ORIGIN || 'http://localhost:5173' }));
// Local voice references are uploaded as base64 JSON and capped again in the TTS service.
app.use(express.json({ limit: '12mb' }));

app.use('/api/accounts/:accountId/profiles/:profile', workspacesRouter);
app.use('/api/accounts', accountsRouter);
app.use('/api/recovery', recoveryRouter);
app.use('/api', (req, res, next) => req.path.startsWith('/accounts') ? next() : workspaceMutationGuard(req, res, next));
app.use('/api/health', healthRouter);
app.use('/api/llm', llmRouter);
app.use('/api/scripts', scriptsRouter);
app.use('/api/generate', generateRouter);
app.use('/api/tts', ttsRouter);
app.use('/api/render', renderRouter);
app.use('/api/presenter', presenterRouter);
app.use('/api/setup', setupRouter);
app.use('/api/flow', flowRouter);
app.use('/api/flow-music', flowMusicRouter);
app.use('/api/blender', blenderRouter);
app.use('/api/editing', editingRouter);
app.use('/api/supervisor', supervisorRouter);
app.use('/api/retention', retentionRouter);
app.use('/api/writers-room', writersRoomRouter);
app.use('/api/vision-qa', visionQaRouter);
app.use('/api/qa', visionQaRouter);
app.use('/api/media-import', mediaImportRouter);
app.use('/api/extra-popups', extraPopupsRouter);
app.use('/api/youtube', youtubeRouter);
app.use('/api/facebook', facebookRouter);
app.use('/api/instagram', instagramRouter);

if (production) {
  app.use('/assets', express.static(path.join(clientDist, 'assets'), { immutable: true, maxAge: '1y', index: false }));
  app.get('/', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(clientIndex);
  });
  app.use(express.static(clientDist, { index: false }));
}

app.use((_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (res.headersSent) { _next(err); return; }
  if (err instanceof StoreCorruptionError) { res.status(409).json({ error: err.message, code: err.code }); return; }
  const status = 'status' in err ? err.status : undefined;
  if (status === 400 || status === 413 || status === 415) {
    const message = status === 400 ? 'Invalid request body' : status === 413 ? 'Request body is too large' : 'Unsupported request body encoding';
    res.status(status).json({ error: message });
    return;
  }
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

const server = app.listen(PORT, HOST, () => {
  console.log(`Studio listening on ${HOST}:${PORT}`);
});
server.on('error', (error: NodeJS.ErrnoException) => {
  console.error(error.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Stop the other studio or set a different PORT.` : error.message);
  process.exitCode = 1;
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 10_000).unref();
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
