import { TtsError, type VoiceInfo } from './tts-shared.js';

import type { SpeechContext } from './speech-direction.js';

type NarratorProvider = 'sarvam' | 'elevenlabs';
export function narratorKey(provider: NarratorProvider) {
  return (provider === 'sarvam' ? process.env.SARVAM_API_KEY : process.env.ELEVENLABS_API_KEY)?.trim();
}
async function request(provider: NarratorProvider, url: string, body?: object) {
  const key = narratorKey(provider);
  if (!key) throw new TtsError('CONFIG', 'Set ' + (provider === 'sarvam' ? 'SARVAM_API_KEY' : 'ELEVENLABS_API_KEY') + ' in server/.env.');
  const response = await fetch(url, {method: body ? 'POST' : 'GET', headers: {
    'Content-Type':'application/json', [provider === 'sarvam' ? 'api-subscription-key' : 'xi-api-key']:key,
  }, body: body ? JSON.stringify(body) : undefined, signal:AbortSignal.timeout(90000)});
  if (!response.ok) throw new TtsError('API_ERROR', provider+' speech request returned HTTP '+response.status+'. Check voice, quota and account access.');
  return response;
}
export async function narratorVoices(provider: NarratorProvider, language: 'en' | 'hi'): Promise<VoiceInfo[]> {
  let rows: {id:string;name:string}[];
  if(provider==='sarvam') rows=['shubh','ritu','aditya','priya','kabir','shreya'].map(id=>({id,name:id}));
  else {
    const response = await request(provider,'https://api.elevenlabs.io/v2/voices?page_size=100');
    const data = await response.json();
    rows = data.voices.map((v:{voice_id:string;name:string})=>({id:v.voice_id,name:v.name}));
  }
  return rows.map(v=>({...v,language,gender:'neutral',description:provider+' narrator',sampleText:language==='hi'?'ज़रा इस चुनाव को देखिए।':'Consider the choice in front of him.'}));
}
export async function narratorTake(provider: NarratorProvider, text: string, language: 'en'|'hi', voice?: string, speed=1, context?: SpeechContext) {
  if(!voice || !/^[\w-]+$/.test(voice)) throw new TtsError('VALIDATION','Select a narrator voice for this engine.');
  if(provider==='elevenlabs') {
    const r=await request(provider,'https://api.elevenlabs.io/v1/text-to-speech/'+voice+'?output_format=mp3_44100_128',{
      model_id:'eleven_multilingual_v2',text,previous_text:context?.previous,next_text:context?.next,voice_settings:{speed:Math.max(0.7,Math.min(1.2,speed))},
    });
    return {buffer:Buffer.from(await r.arrayBuffer()),ext:'mp3' as const};
  }
  const r=await request(provider,'https://api.sarvam.ai/text-to-speech',{model:'bulbul:v3',language_code:language+'-IN',text,speaker:voice,
    pace:speed,speech_sample_rate:24000,output_audio_codec:'wav'});
  const data = await r.json();
  if(!data.audios?.[0]) throw new TtsError('NO_OUTPUT','Sarvam returned no speech.');
  return {buffer:Buffer.from(data.audios[0],'base64'),ext:'wav' as const};
}

