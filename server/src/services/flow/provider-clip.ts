import { runMedia } from '../media-process.js';
import type { LiveRunInput } from './worker.js';

export async function prepareGoogleVideoClip(source: string, destination: string, input: Pick<LiveRunInput, 'aspect' | 'resolution' | 'duration' | 'signal'>, label = 'Google Vids') {
  const probed = JSON.parse(await runMedia('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_streams', '-of', 'json', source], input.signal));
  const stream = probed.streams?.[0];
  const requestedSeconds = input.duration ?? 8;
  const height = input.resolution === '1080p' ? 1080 : 720;
  const width = height * 16 / 9;
  const [outWidth, outHeight] = input.aspect === 'portrait' ? [height, width] : [width, height];
  if (!stream?.height || !stream?.width || !Number.isFinite(Number(stream.duration)) || Number(stream.duration) < requestedSeconds - 0.15) {
    throw new Error(`${label} exported a clip shorter than the requested duration or with no playable picture.`);
  }
  if (Math.abs(stream.width / stream.height - outWidth / outHeight) > 0.015) {
    throw new Error(`The downloaded ${label} clip has the wrong aspect ratio.`);
  }
  // Trim provider footage that extends beyond the shot’s requested duration.
  await runMedia('ffmpeg', ['-hide_banner', '-v', 'error', '-xerror', '-y', '-i', source, '-map', '0:v:0', '-map', '0:a:0?',
    '-t', String(requestedSeconds), '-vf', `scale=${outWidth}:${outHeight}:flags=lanczos,setsar=1`,
    '-c:v', 'libx264', '-preset', 'fast', '-crf', '17', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k',
    '-movflags', '+faststart', destination], input.signal);
}
