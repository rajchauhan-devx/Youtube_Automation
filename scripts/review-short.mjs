import { execFileSync, spawnSync } from 'node:child_process';

// Compare the underlying photographs and footage, independently of burnt-in captions.
function signature(file, time, flipped) {
  const filter = (flipped ? 'hflip,' : '') + 'scale=9:8:flags=area,format=gray';
  const seek = time > 0 ? ['-ss',String(time)] : [];
  const pixels = execFileSync('ffmpeg',['-v','error',...seek,'-i',file,'-frames:v','1','-vf',filter,'-threads','1','-f','rawvideo','pipe:1']);
  if (pixels.length !== 72) throw Error('Cannot decode visual evidence from ' + file);
  const bits = [];
  for (let y=0; y<8; y++) for (let x=0; x<8; x++) bits.push(pixels[y*9+x] > pixels[y*9+x+1]);
  return bits;
}
const distance = (a,b) => a.reduce((n,bit,i)=>n+Number(bit!==b[i]),0);
export function reviewShort(file,shots,sync) {
  const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-show_format','-show_streams','-of','json',file],{encoding:'utf8'}));
  const video=probe.streams.find(s=>s.codec_type==='video');
  if (!video || video.width!==1080 || video.height!==1920 || !probe.streams.some(s=>s.codec_type==='audio')) throw Error('Final draft needs a 1080×1920 video stream and audio.');
  const seconds=Number(probe.format.duration);
  if (Math.abs(seconds-sync.totalSamples/sync.sampleRate)>0.25) throw Error('Final duration differs from the approved narration.');
  const decode=spawnSync('ffmpeg',['-hide_banner','-nostats','-i',file,'-vf','scale=144:256,blackdetect=d=0.3:pix_th=0.05','-af','silencedetect=noise=-40dB:d=0.5','-f','null','-'],{encoding:'utf8',maxBuffer:2000000});
  if(decode.status!==0) throw Error('Final draft failed to decode.');
  const quietStarts=[...decode.stderr.matchAll(/silence_start: ([\d.]+)/g)].map(m=>Number(m[1]));
  const quietEnds=[...decode.stderr.matchAll(/silence_end: ([\d.]+)/g)].map(m=>Number(m[1]));
  const quiet=quietStarts.map((start,i)=>({start,end:quietEnds[i]??seconds}));
  const black=[...decode.stderr.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)].map(m=>({start:+m[1],end:+m[2]}));
  const prior=[];
  const similarShots=[];
  const motion=[];
  for(const [i,shot] of shots.entries()) {
    const frame=signature(shot.file,0,false);
    const flipped=signature(shot.file,0,true);
    for(const [j,old] of prior.entries()) {
      const diff=Math.min(distance(old,frame),distance(old,flipped));
      if(diff<=5) similarShots.push({first:j+1,second:i+1,distance:diff});
    }
    prior.push(frame);
    if(shot.mediaType==='video') {
      const later=signature(shot.file,Math.min(2,shot.seconds/2),false);
      motion.push({shot:i+1,changedBits:distance(frame,later)});
    }
  }
  return {seconds,width:video.width,height:video.height,blackIntervals:black,quietIntervals:quiet,
    similarShots,motionSamples:motion,sceneStarts:sync.scenes.map(s=>({id:s.sceneId,seconds:s.startSample/sync.sampleRate})),
    note:'Similar compositions and low motion are inspection cues. Review sound, intent and continuity in the final export.'};
}

