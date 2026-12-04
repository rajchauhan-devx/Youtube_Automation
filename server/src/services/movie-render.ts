import fs from 'node:fs';
import path from 'node:path';
import { runMedia } from './media-process.js';
import type { MoviePlan, MovieShot } from './movie-plan.js';

type ShotSource = { shot: MovieShot; file: string };
type CueSource = { cue: MoviePlan['cues'][number]; file: string; offset?: number };
export async function renderMovie(shots: ShotSource[], score: CueSource[], target: string) {
  const work = fs.mkdtempSync(path.join(path.dirname(target),'movie-render-'));
  const ffmpeg = (args:string[]) => runMedia('ffmpeg',['-hide_banner','-loglevel','error','-y',...args],undefined,work);
  let seconds=0;
  try {
    for (const [index,{shot,file}] of shots.entries()) {
      const info = JSON.parse(await runMedia('ffprobe',['-v','error','-show_entries','stream=codec_type:format=duration','-of','json',file]));
      const available = Number(info.format?.duration);
      const still=shot.mediaType==='still';
      if (!still && shot.out>available+0.15) throw Error('The out point exceeds the available take for '+shot.id+'.');
      const hasAudio=info.streams.some((s:{codec_type:string})=>s.codec_type==='audio');
      if (!hasAudio && shot.dialogue) throw Error('The selected take is missing spoken audio for '+shot.id+'.');
      const length=(shot.out-shot.in)/shot.rate;
      const fade=shot.fadeOut ? ',fade=t=out:st='+(length-shot.fadeOut)+':d='+shot.fadeOut : '';
      seconds+=length;
      if (seconds>3600) throw Error('The edited movie exceeds one hour.');
      await ffmpeg([...(still?['-loop','1','-framerate','24']:['-ss',String(shot.in)]),'-t',String(shot.out-shot.in),'-i',file,
        ...(!hasAudio?['-f','lavfi','-i','anullsrc=r=48000:cl=stereo']:[]),
        '-map','0:v:0','-map',hasAudio?'0:a:0':'1:a:0',
        '-vf','setpts=PTS/'+shot.rate+',scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24,tpad=stop_mode=clone:stop_duration=0.2'+fade,
        '-af','atempo='+shot.rate+',volume='+(shot.sourceVolume ?? 1)+',apad','-t',String(length),
        '-c:v','libx264','-preset','fast','-crf','18','-pix_fmt','yuv420p','-ar','48000','-ac','2','-c:a','pcm_s16le','shot-'+index+'.mkv']);
    }
    fs.writeFileSync(path.join(work,'concat.txt'),shots.map((_,i)=>"file 'shot-"+i+".mkv'").join('\n'));
    const cues=score.filter(({cue})=>cue.start<seconds && cue.gain>0);
    const args=['-f','concat','-safe','1','-i','concat.txt'];
    const filters=cues.map(({cue,file,offset=0},index)=>{
      const length=Math.min(cue.length,seconds-cue.start);
      const delay=Math.round(cue.start*1000);
      const fade=Math.min(0.65,length/3);
      args.push('-stream_loop','-1','-i',file);
      return '['+(index+1)+':a]aresample=48000,aformat=channel_layouts=stereo,atrim=start='+offset+':duration='+length+
        ',asetpts=PTS-STARTPTS,volume='+cue.gain+',afade=d='+fade+',afade=t=out:st='+(length-fade)+':d='+fade+',adelay='+delay+'|'+delay+'[cue'+index+']';
    });
    if (cues.length) {
      const labels=cues.map((_,i)=>'[cue'+i+']').join('');
      filters.push(labels+'amix=inputs='+cues.length+':normalize=0[score]',
        '[0:a]asplit[location][guide]','[score][guide]sidechaincompress=threshold=0.035:ratio=4:attack=25:release=350[ducked]',
        '[location][ducked]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.89[out]');
      args.push('-filter_complex',filters.join(';'),'-map','0:v:0','-map','[out]');
    }
    await ffmpeg([...args,'-c:v','copy','-c:a','aac','-b:a','192k','-t',String(seconds),'-movflags','+faststart','cut.mp4']);
    await ffmpeg(['-i','cut.mp4','-f','null','-']);
    fs.renameSync(path.join(work,'cut.mp4'),target);
    return Number((await runMedia('ffprobe',['-v','error','-show_entries','format=duration','-of','csv=p=0',target])).trim());
  } finally { fs.rmSync(work,{recursive:true,force:true}); }
}
