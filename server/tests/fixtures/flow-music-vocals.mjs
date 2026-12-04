import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function mockFlowMusicVocals(test, directory) {
  const credentials = path.join(directory, 'test-adc.json');
  fs.writeFileSync(credentials, JSON.stringify({
    client_id: 'fixture-client', client_secret: 'fixture-secret',
    refresh_token: 'fixture-refresh', quota_project_id: 'fixture-project',
  }));
  const previousCredentials = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  process.env.GOOGLE_APPLICATION_CREDENTIALS = credentials;
  test.after(() => {
    if (previousCredentials === undefined) delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    else process.env.GOOGLE_APPLICATION_CREDENTIALS = previousCredentials;
  });

  const wav = path.join(directory, 'test-voice.wav');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i',
    'sine=frequency=400:sample_rate=24000:duration=3.5', '-af', 'volume=2.2', '-ac', '1', wav]);
  const audioContent = fs.readFileSync(wav).toString('base64');
  const requests = [];
  test.mock.method(globalThis, 'fetch', async (target, options) => {
    switch (String(target)) {
      case 'https://oauth2.googleapis.com/token':
        return Response.json({ access_token: 'fixture-token' });
      case 'https://texttospeech.googleapis.com/v1/voices':
        return Response.json({ voices: ['en-US-Chirp3-HD-Fenrir', 'hi-IN-Chirp3-HD-Fenrir'].map(name => ({ name })) });
      case 'https://texttospeech.googleapis.com/v1/text:synthesize':
        requests.push(JSON.parse(options.body));
        return Response.json({ audioContent });
      default:
        throw new Error(`Unexpected vocal fixture request: ${target}`);
    }
  });
  return requests;
}
