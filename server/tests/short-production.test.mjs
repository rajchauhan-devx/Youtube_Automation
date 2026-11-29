import test from 'node:test';
import assert from 'node:assert/strict';
import { narratorVoices,narratorTake } from '../dist/services/narrator-providers.js';
import { autoEditAss,editingPreset } from '../dist/services/auto-edit.js';
import { getChannelMotionPolicy } from '@tubeflow/editing-contracts';

test('Rule Zero keeps its fiction profile even when an episode mentions the epics',()=>{
  const policy=getChannelMotionPolicy({name:'Zero Rule',sourceContext:'An adaptation of the Ramayana'});
  assert.equal(policy.key,'rule_zero');
  assert.match(policy.visualDirection,/2D/);
});

test('caption phrase boundary follows a recognized word inside a shot',()=>{
  const settings={...editingPreset('documentary'),captionWords:2};
  const captions=autoEditAss('One two three four',4,'',1080,1920,settings,true,[10,10.1,10.75,11],10);
  assert.match(captions,/0:00:00.75,Caption/);
  assert.match(captions,/Dialogue: 0,0:00:00.75,0:00:04.00/);
});

test('optional solo narrator engines use the selected voice and return their native audio',async t=>{
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    const body=JSON.parse(options.body);
    if(String(url).includes('sarvam')) {
      assert.equal(body.speaker,'ritu'); assert.equal(body.language_code,'hi-IN'); assert.equal(body.pace,0.95);
      return Response.json({audios:[Buffer.from('RIFFexample').toString('base64')]});
    }
    assert.match(String(url),/text-to-speech\/voice1/);
    assert.equal(body.voice_settings.speed,1); assert.equal(options.headers['xi-api-key'],'fixture');
    return new Response(Buffer.from('MP3example'));
  });
  const previous=[process.env.SARVAM_API_KEY,process.env.ELEVENLABS_API_KEY];
  process.env.SARVAM_API_KEY=process.env.ELEVENLABS_API_KEY='fixture';
  try {
    assert.ok((await narratorVoices('sarvam','hi')).some(v=>v.id==='ritu'));
    assert.equal((await narratorTake('sarvam','सुनिए','hi','ritu',0.95)).ext,'wav');
    assert.equal((await narratorTake('elevenlabs','Hello','en','voice1')).ext,'mp3');
  } finally {
    for(const [i,k] of ['SARVAM_API_KEY','ELEVENLABS_API_KEY'].entries()) {
      if(previous[i]===undefined) delete process.env[k]; else process.env[k]=previous[i];
    }
  }
});

