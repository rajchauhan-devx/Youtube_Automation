import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { FlowMusicSettings, FlowMusicJob } from './flow-music-types.js';
import {
  flowMusicProfileDir,
  flowMusicDownloadsDir,
  getBrowserChannel,
  cleanLockFiles,
  saveFlowMusicAccount,
} from './flow-music-profile.js';
import { store } from '../store.js';
import { generatedDir, mediaUrl } from '../workspace.js';
import { containedFile } from '../paths.js';
import {
  synthesizeSongWithAceStep,
  synthesizeFullSongTrack,
  transcribeSongAudio,
  probeAudioDuration,
  detectSongLanguage,
} from './song-synthesizer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_ROOT = path.resolve(__dirname, '..', '..', '..');

const KNOWN_DEMO_CLIP_IDS = ['08d9809f-5d31-4da9-b8b8-92ddcf51d443'];

const jobs = new Map<string, FlowMusicJob>();

export function getFlowMusicJob(jobId: string): FlowMusicJob | undefined {
  return jobs.get(jobId);
}

export function listFlowMusicJobs(scriptId?: string): FlowMusicJob[] {
  const all = Array.from(jobs.values());
  if (!scriptId) return all;
  return all.filter((j) => j.scriptId === scriptId);
}

export function cancelFlowMusicJob(jobId: string): FlowMusicJob | undefined {
  const job = jobs.get(jobId);
  if (!job) return undefined;
  if (job.state === 'queued' || job.state === 'running') {
    job.state = 'cancelled';
    job.stage = 'Cancelled by user';
    job.updatedAt = new Date().toISOString();
  }
  return job;
}

export function clearFlowMusicJobs(): void {
  for (const job of jobs.values()) {
    if (job.state === 'queued' || job.state === 'running') {
      job.state = 'cancelled';
      job.stage = 'Reset by user';
      job.updatedAt = new Date().toISOString();
    }
  }
  jobs.clear();
}

function isValidCapturedAudioBuffer(buf: Buffer): boolean {
  if (!buf || buf.length < 30_000) return false;
  const head = buf.subarray(0, 64).toString('utf8').trimStart().toLowerCase();
  if (head.startsWith('<!doctype') || head.startsWith('<html') || head.startsWith('{')) {
    return false;
  }
  return true;
}

function extractClipUuid(value: string): string | null {
  const match = value.match(/(?:\/clips\/|\/song\/)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  return match ? match[1].toLowerCase() : null;
}

async function writeValidatedAudioBuffer(buf: Buffer, outputFile: string): Promise<boolean> {
  if (!isValidCapturedAudioBuffer(buf)) return false;
  fs.writeFileSync(outputFile, buf);
  if ((await probeAudioDuration(outputFile)) > 1) {
    return true;
  }
  try { fs.unlinkSync(outputFile); } catch {}
  return false;
}

/**
 * Live Google Flow Music generator powered by Playwright, with automatic
 * local ACE-Step 1.5 singing-song engine and clean procedural fallback.
 */
export async function startFlowMusicGeneration(
  scriptId: string,
  settings: FlowMusicSettings,
  options: {requireFlow?: boolean} = {},
): Promise<FlowMusicJob> {
  const jobId = `fm_${Date.now()}_${randomUUID().slice(0, 6)}`;
  const job: FlowMusicJob = {
    id: jobId,
    scriptId,
    state: 'running',
    stage: 'Initializing Google Flow Music worker',
    progress: 5,
    settings,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  jobs.set(jobId, job);

  // Background execution
  void (async () => {
    const profileDir = flowMusicProfileDir();
    cleanLockFiles(profileDir);
    const downloadsDir = flowMusicDownloadsDir();
    const outputFile = path.join(downloadsDir, `${jobId}.mp3`);

    let context: any = null;
    let generatedWithPlaywright = false;
    let usedEngine = 'flowmusic.app';

    if (process.env.FLOW_MUSIC_DISABLE_PLAYWRIGHT !== '1') {
      try {
        job.stage = 'Connecting Playwright session to Google Flow Music';
        job.progress = 15;
        job.updatedAt = new Date().toISOString();

        const { chromium } = await import('playwright');
        const channel = getBrowserChannel();
        const headless = (process.env.FLOW_MUSIC_HEADLESS || process.env.FLOW_HEADLESS || 'true').toLowerCase() !== 'false';

        context = await chromium.launchPersistentContext(profileDir, {
          channel,
          headless,
          viewport: { width: 1280, height: 800 },
          args: ['--disable-blink-features=AutomationControlled'],
          acceptDownloads: true,
          timeout: 45000,
        });

        const page = context.pages()[0] || (await context.newPage());

        const preExistingUrls = new Set<string>();
        const preExistingClipIds = new Set<string>(KNOWN_DEMO_CLIP_IDS.map((id) => id.toLowerCase()));
        let armedAfterSubmit = false;
        let preExistingDownloadCount = 0;

        const isNewGeneratedAudioUrl = (url: string): boolean => {
          if (!url || preExistingUrls.has(url)) return false;
          const clipId = extractClipUuid(url);
          if (clipId && preExistingClipIds.has(clipId)) return false;
          return true;
        };

        // Attach audio network capture before navigation so pre-existing sticky-player audio
        // streams fetched on load are recorded cleanly and never misidentified as new output.
        page.on('response', async (response: any) => {
          const url = response.url();
          const ct = response.headers()['content-type'] || '';
          const looksLikeAudio = ct.includes('audio') || url.includes('.mp3') || url.includes('.m4a') || url.includes('.wav') || url.includes('clips/');
          if (!looksLikeAudio) return;

          if (!armedAfterSubmit) {
            preExistingUrls.add(url);
            const existingId = extractClipUuid(url);
            if (existingId) preExistingClipIds.add(existingId);
            return;
          }

          if (generatedWithPlaywright || !isNewGeneratedAudioUrl(url)) return;

          try {
            let buffer: Buffer | null = null;
            if (response.status() === 200) {
              buffer = await response.body();
            } else if (response.status() === 206) {
              const fullRes = await context.request.get(url, { timeout: 20000 }).catch(() => null);
              if (fullRes?.ok()) {
                buffer = await fullRes.body();
              }
            }
            if (buffer && (await writeValidatedAudioBuffer(buffer, outputFile))) {
              generatedWithPlaywright = true;
            }
          } catch {}
        });

        job.stage = 'Navigating to Google Flow Music studio (https://www.flowmusic.app/)';
        job.progress = 25;
        job.updatedAt = new Date().toISOString();

        try {
          await page.goto('https://www.flowmusic.app/', { waitUntil: 'load', timeout: 35000 });
        } catch (navErr: any) {
          console.warn(`[Flow Music] Initial page navigation note: ${navErr?.message}`);
        }
        await page.waitForTimeout(2500);

        // 1. Handle Privacy Notice Modal
        const continueBtn = page.locator('button:has-text("Continue")');
        if (await continueBtn.count() && (await continueBtn.first().isVisible().catch(() => false))) {
          await continueBtn.first().click({ force: true }).catch(() => {});
          await page.waitForTimeout(1500);
        }

        // 2. Handle Creative Suite "Ok" Modal
        const okBtn = page.locator('button').filter({ hasText: /^Ok$/i });
        if (await okBtn.count() && (await okBtn.first().isVisible().catch(() => false))) {
          await okBtn.first().click({ force: true }).catch(() => {});
          await page.waitForTimeout(1500);
        }

        // Double check any lingering modal overlay
        const anyModal = page.locator('.fixed.inset-0');
        if (await anyModal.count() && (await anyModal.first().isVisible().catch(() => false))) {
          const modalBtn = anyModal.locator('button:has-text("Ok"), button:has-text("Continue"), button:has-text("Agree")').last();
          if (await modalBtn.count()) {
            await modalBtn.click({ force: true }).catch(() => {});
            await page.waitForTimeout(1500);
          }
        }

        // Verify whether user is actually signed in on flowmusic.app before submitting
        const loginVisible = await page
          .locator('button:has-text("Log in"), a:has-text("Log in"), button:has-text("Sign up")')
          .first()
          .isVisible()
          .catch(() => false);
        const accountBtn = page
          .locator('button[aria-label*="Google Account:"], [aria-label*="@gmail.com"], [aria-label*="Settings menu"]')
          .first();
        const hasAccountBadge = (await accountBtn.count()) > 0;

        if (loginVisible && !hasAccountBadge) {
          saveFlowMusicAccount({ account: '', status: 'auth_required' });
          throw new Error('Google Flow Music web session is not signed in (Log in button visible)');
        }

        if (hasAccountBadge) {
          const label = (await accountBtn.getAttribute('aria-label')) || (await accountBtn.innerText().catch(() => ''));
          const match = label?.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
          if (match) {
            saveFlowMusicAccount({ account: match[0], status: 'ok' });
          }
        }

        // Record any song IDs already visible (sidebar, sticky bar, prior session) before resetting
        const snapshotDomAudioState = async () => {
          const domSnapshot = await page
            .evaluate(() => ({
              audios: Array.from(document.querySelectorAll('audio'))
                .map((a) => a.getAttribute('src') || a.currentSrc || '')
                .filter(Boolean),
              songHrefs: Array.from(document.querySelectorAll('a[href*="/song/"]'))
                .map((a) => a.getAttribute('href') || '')
                .filter(Boolean),
              dlCount: document.querySelectorAll('button[aria-label*="download" i], a[download]').length,
            }))
            .catch(() => ({ audios: [], songHrefs: [], dlCount: 0 }));

          for (const u of domSnapshot.audios) {
            preExistingUrls.add(u);
            const id = extractClipUuid(u);
            if (id) preExistingClipIds.add(id);
          }
          for (const href of domSnapshot.songHrefs) {
            const id = extractClipUuid(href);
            if (id) preExistingClipIds.add(id);
          }
          preExistingDownloadCount = Math.max(preExistingDownloadCount, domSnapshot.dlCount);
        };

        await snapshotDomAudioState();

        // Start a fresh session if "New session" is available so old songs are not re-captured
        const newSessionBtn = page.locator('a:has-text("New session"), button:has-text("New session")').first();
        if (await newSessionBtn.count() && (await newSessionBtn.isVisible().catch(() => false))) {
          await newSessionBtn.click({ force: true }).catch(() => {});
          await page.waitForTimeout(1500);
          await snapshotDomAudioState();
        }

        job.stage = 'Entering prompt & lyrics into Google Flow Music composer';
        job.progress = 40;
        job.updatedAt = new Date().toISOString();

        const composer = page.locator('textarea[aria-label="Chat message"], textarea[placeholder*="create" i], textarea').first();
        await composer.waitFor({ state: 'visible', timeout: 20000 });

        const songLang = detectSongLanguage(settings, [settings.lyrics, settings.prompt, settings.title].join(' '));
        const isHindi = songLang === 'hi';
        const isInstrumental = songLang === 'instrumental' || settings.lyricsMode === 'instrumental';

        const positiveStyleText = `${settings.prompt || ''} ${settings.mood || ''} ${settings.title || ''}`
          .replace(/\b(?:no|not|without|zero)\s+(?:rap|hip[- ]?hop|trap|drill|spoken[- ]?word|beats?)\b/gi, '');
        const isRapTrack = /\b(rap|hip[- ]?hop|trap|drill|spoken[- ]?word)\b/i.test(positiveStyleText);

        const promptParts: string[] = [];
        if (isInstrumental) {
          promptParts.push('[Track: Instrumental only, no sung or spoken vocals]');
        } else if (isHindi && isRapTrack) {
          promptParts.push('[Language: Pure Hindi spoken rap delivery only, sharp authentic pronunciation, strictly NO singing or vocal melodies]');
        } else if (isHindi) {
          promptParts.push('[Language: Hindi singing vocals, authentic Indian vocal melodies and pronunciation]');
        }

        if (settings.prompt?.trim()) {
          promptParts.push(settings.prompt.trim());
        }
        if (settings.lyrics?.trim() && !isInstrumental) {
          promptParts.push(`[Lyrics${isHindi ? ' (Hindi)' : ''}]:\n${settings.lyrics.trim()}`);
        }
        const fullPrompt = promptParts.join('\n\n').trim();

        if (!fullPrompt) {
          throw new Error('Please enter a music prompt before generating.');
        }

        await composer.click({ force: true }).catch(() => {});
        await composer.fill(fullPrompt).catch(() => {});
        await page.waitForTimeout(1000);
        if ((job.state as string) === 'cancelled') return;

        // Snapshot DOM right before submit so nothing present prior to Send can be treated as new
        await snapshotDomAudioState();

        // Submit prompt
        job.stage = 'Submitting prompt to Google Flow Music Lyria AI engine';
        job.progress = 55;
        job.updatedAt = new Date().toISOString();

        armedAfterSubmit = true;
        const sendBtn = page.locator('button[aria-label="Send message"]');
        if (await sendBtn.count() && (await sendBtn.isEnabled().catch(() => false))) {
          await sendBtn.click({ force: true }).catch(() => {});
        } else {
          await composer.press('Enter').catch(() => {});
        }

        job.stage = 'Composing full music track with Google Flow Music AI';
        job.progress = 65;
        job.updatedAt = new Date().toISOString();

        // Monitor for newly generated track up to 240 seconds (full 3m Flow Music renders can exceed 2m)
        let autoConfirmed = false;
        for (let attempt = 0; attempt < 48; attempt++) {
          if ((job.state as string) === 'cancelled') return;
          await page.waitForTimeout(5000);
          if ((job.state as string) === 'cancelled') return;

          if (generatedWithPlaywright && fs.existsSync(outputFile)) {
            break;
          }

          // If Producer asks clarifying questions instead of generating, auto-confirm once
          if (!autoConfirmed && attempt >= 2) {
            const composerReady = await composer.isVisible().catch(() => false);
            const composerVal = composerReady ? await composer.inputValue().catch(() => '') : 'busy';
            const bodyTail = await page.evaluate(() => document.body.innerText.slice(-1600)).catch(() => '');
            if (
              composerReady &&
              !composerVal.trim() &&
              /Before we lock this in|Do you prefer|Does this .* work for you|let me know.*prefer/i.test(bodyTail)
            ) {
              autoConfirmed = true;
              await composer.click({ force: true }).catch(() => {});
              await composer
                .fill('Yes — generate the complete audio track right now with that dark 140 BPM beat and single intense male Hindi rap voice using the exact lyrics provided.')
                .catch(() => {});
              await page.waitForTimeout(500);
              if (await sendBtn.count() && (await sendBtn.isEnabled().catch(() => false))) {
                await sendBtn.click({ force: true }).catch(() => {});
              } else {
                await composer.press('Enter').catch(() => {});
              }
              continue;
            }
          }

          // Check if a sign-in modal popped up after pressing Send
          const modalLogin = await page
            .locator('[role="dialog"] button:has-text("Log in"), [role="dialog"] button:has-text("Sign in")')
            .first()
            .isVisible()
            .catch(() => false);
          if (modalLogin) {
            saveFlowMusicAccount({ account: '', status: 'auth_required' });
            throw new Error('Google Flow Music requested sign-in after prompt submission');
          }

          // Check for brand-new /song/<uuid> card rendered by Flow Music
          const songHrefs = await page
            .evaluate(() =>
              Array.from(document.querySelectorAll('a[href*="/song/"]'))
                .map((a) => a.getAttribute('href') || '')
                .filter(Boolean)
            )
            .catch(() => []);
          for (const href of songHrefs) {
            const newId = extractClipUuid(href);
            if (!newId || preExistingClipIds.has(newId)) continue;

            const directClipUrl = `https://storage.googleapis.com/producer-app-public/clips/${newId}.m4a`;
            const directRes = await context.request.get(directClipUrl, { timeout: 20000 }).catch(() => null);
            if (directRes?.ok()) {
              const buf = await directRes.body().catch(() => null);
              if (buf && (await writeValidatedAudioBuffer(buf, outputFile))) {
                generatedWithPlaywright = true;
                break;
              }
            }

            // Trigger playback on the new song card so the network response listener captures it
            const songPlayBtn = page
              .locator(`a[href*="${newId}"]`)
              .locator('xpath=ancestor::*[self::div or self::li][1]//button[starts-with(@aria-label,"Play")]')
              .first();
            if (await songPlayBtn.count()) {
              await songPlayBtn.click({ force: true }).catch(() => {});
              await page.waitForTimeout(2500);
              if (generatedWithPlaywright && fs.existsSync(outputFile)) break;
            }
          }
          if (generatedWithPlaywright) break;

          // Check for brand-new <audio> elements
          const audioTags = page.locator('audio');
          const audioCount = await audioTags.count();
          if (audioCount > 0) {
            for (let j = 0; j < audioCount; j++) {
              const src = await audioTags.nth(j).getAttribute('src').catch(() => '');
              if (src && src.startsWith('http') && isNewGeneratedAudioUrl(src)) {
                try {
                  const audioData = await page.evaluate(async (url: string) => {
                    const res = await fetch(url);
                    const b = await res.arrayBuffer();
                    return Array.from(new Uint8Array(b));
                  }, src);
                  const buf = Buffer.from(audioData);
                  if (await writeValidatedAudioBuffer(buf, outputFile)) {
                    generatedWithPlaywright = true;
                    break;
                  }
                } catch {}
              }
            }
            if (generatedWithPlaywright) break;
          }

          // Only click a download button that appeared after submission
          const dlBtns = page.locator('button[aria-label*="download" i], a[download]');
          const dlCount = await dlBtns.count();
          if (dlCount > preExistingDownloadCount) {
            const newDlBtn = dlBtns.last();
            if (await newDlBtn.isVisible().catch(() => false)) {
              const dlPromise = page.waitForEvent('download', { timeout: 15000 }).catch(() => null);
              await newDlBtn.click({ force: true }).catch(() => {});
              const dl = await dlPromise;
              if (dl) {
                await dl.saveAs(outputFile);
                if ((await probeAudioDuration(outputFile)) > 1) {
                  generatedWithPlaywright = true;
                  break;
                } else {
                  try { fs.unlinkSync(outputFile); } catch {}
                }
              }
            }
          }
        }
      } catch (err: any) {
        console.warn(`[Flow Music] Playwright live generation skipped: ${err?.message}. Engaging local AI song engine...`);
      } finally {
        if (context) {
          await context.close().catch(() => {});
        }
      }
    }

    if ((job.state as string) === 'cancelled') return;

    if (options.requireFlow && (!generatedWithPlaywright || !fs.existsSync(outputFile))) {
      throw Error('Google Flow Music did not return a track. Check its login and generation status before retrying.');
    }

    // Step 2: Local ACE-Step 1.5 singing-song engine (ComfyUI) if Flow Music web was not captured
    if (!generatedWithPlaywright || !fs.existsSync(outputFile)) {
      const aceResult = await synthesizeSongWithAceStep(
        settings,
        outputFile,
        settings.duration || 60,
        {
          shouldCancel: () => (job.state as string) === 'cancelled',
          onStage: (stage, progress) => {
            job.stage = stage;
            job.progress = progress;
            job.updatedAt = new Date().toISOString();
          },
        }
      ).catch((err: any) => {
        console.warn(`[Flow Music] ACE-Step 1.5 note: ${err?.message}`);
        return null;
      });

      if ((job.state as string) === 'cancelled') {
        try { fs.unlinkSync(outputFile); } catch {}
        return;
      }

      if (aceResult && fs.existsSync(outputFile)) {
        usedEngine = 'acestep-1.5';
        job.transcription = aceResult.transcription;
      } else {
        // Step 3: Clean multi-track vocal + instrumental synthesizer fallback
        usedEngine = 'synthesizer';
        job.stage = 'Synthesizing studio vocals & musical arrangement (Lyrics, Drums, Chords)';
        job.progress = 85;
        job.updatedAt = new Date().toISOString();
        const songResult = await synthesizeFullSongTrack(settings, outputFile, settings.duration || 60);
        job.transcription = songResult.transcription;
      }
    } else {
      job.stage = 'Transcribing and verifying vocal lyrics with Whisper AI...';
      job.progress = 92;
      job.updatedAt = new Date().toISOString();
      const transcription = await transcribeSongAudio(outputFile).catch(() => '');
      job.transcription = transcription;
    }

    if ((job.state as string) === 'cancelled') {
      try { fs.unlinkSync(outputFile); } catch {}
      return;
    }

    // Convert captured web stream to clean 48kHz stereo MP3 if needed
    if (usedEngine === 'flowmusic.app' && fs.existsSync(outputFile)) {
      const convertedFile = path.join(downloadsDir, `${jobId}_conv.mp3`);
      try {
        const { execSync } = await import('node:child_process');
        execSync(`ffmpeg -y -i "${outputFile}" -ar 48000 -ac 2 -c:a libmp3lame -b:a 192k "${convertedFile}"`, { stdio: 'ignore' });
        if (fs.existsSync(convertedFile) && fs.statSync(convertedFile).size > 1000) {
          fs.copyFileSync(convertedFile, outputFile);
          try { fs.unlinkSync(convertedFile); } catch {}
        }
      } catch {}
    }

    const trackMeta = {
      id: jobId,
      scriptId,
      engine: usedEngine,
      title: settings.title?.trim() || 'Generated Flow Music Track',
      prompt: settings.prompt || '',
      transcription: job.transcription || '',
      createdAt: new Date().toISOString(),
    };
    try {
      fs.writeFileSync(path.join(downloadsDir, `${jobId}.json`), JSON.stringify(trackMeta, null, 2), 'utf8');
    } catch {}

    // Copy to script's workspace only when scriptId belongs to a stored workspace script
    const destFilename = `flow_music_${jobId}.mp3`;
    const script = store.getById<any>('scripts', scriptId);
    let downloadUrl = `/api/flow-music/downloads/${jobId}`;
    let scriptDest = outputFile;
    if (script) {
      scriptDest = containedFile(generatedDir(), scriptId, destFilename);
      fs.mkdirSync(path.dirname(scriptDest), { recursive: true });
      fs.copyFileSync(outputFile, scriptDest);
      const scriptUrl = mediaUrl(`generate/file/${scriptId}/${destFilename}`);
      const musicEntry = {
        filename: destFilename,
        url: scriptUrl,
        prompt: settings.prompt,
        duration: settings.duration || 60,
        seed: Math.floor(Math.random() * 1000000),
        contextHash: `flow_music_${jobId}`,
        transcription: job.transcription || '',
        createdAt: new Date().toISOString(),
        settings,
      };
      script.generatedMusic = musicEntry;
      store.add('scripts', { ...script, generatedMusic: musicEntry });
      downloadUrl = scriptUrl;
    }

    // A freshly generated track always requires a fresh listen & approval
    try {
      const { setSongApproval } = await import('./flow-music-video-service.js');
      setSongApproval(scriptId, false, '', '');
    } catch {}

    job.state = 'done';
    job.stage =
      usedEngine === 'flowmusic.app'
        ? 'Google Flow Music generated successfully! Listen, then Approve or Reject.'
        : usedEngine === 'acestep-1.5'
          ? 'AI song with vocals generated via ACE-Step 1.5! Listen, then Approve or Reject.'
          : 'Vocal & music mix synthesized! Listen, then Approve or Reject.';
    job.progress = 100;
    job.audioPath = scriptDest;
    job.downloadUrl = downloadUrl;
    job.updatedAt = new Date().toISOString();
  })().catch((fatal: any) => {
    if ((job.state as string) === 'cancelled') return;
    job.state = 'error';
    job.stage = 'Generation failed';
    job.error = fatal?.message || 'Unknown error during Google Flow Music generation';
    job.updatedAt = new Date().toISOString();
  });

  return job;
}
