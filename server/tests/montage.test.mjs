import test from 'node:test';
import assert from 'node:assert/strict';
import { moviePlan } from '../dist/services/movie-plan.js';
import { montageTiming } from '../dist/services/montage-render.js';

const lengths=[22,19,16,16,15,20,18,18,96];
const shots=lengths.map((frames,i)=>({id:i===8?'logo':'image'+i,speaker:'',dialogue:'',mediaType:'still',boardPrompt:'Original epic image',videoPrompt:'Native camera move',model:'veo-3.1-fast',duration:4,in:0,out:frames/24,rate:1}));
const config={logoShotId:'logo',revealSeconds:2};
const plan={title:'Ancient Dharma montage',topic:'Epic images',story:'Images resolve into the brand',screenplay:'Six seconds of pictures, two-second reveal, two-second hold',targetSeconds:10,creditBudget:40,characters:[],scenes:[{id:'montage',title:'Montage',purpose:'Brand identity',shots}],cues:[],studioMontage:config};

test('montage timing preserves the exact ten-second cap and final two-second hold',()=>{
  assert.equal(moviePlan.safeParse(plan).success,true);
  const timing=montageTiming(shots,config);
  assert.equal(timing.frames,240);assert.equal(timing.duration,10);assert.equal(timing.revealAt,6);assert.equal(timing.solidAt,8);
});
test('montage validation rejects excess runtime, wrong logo order and too-short logo holds',()=>{
  const tooLong=shots.map((s,i)=>i===0?{...s,out:s.out+1}:s);
  assert.equal(moviePlan.safeParse({...plan,scenes:[{...plan.scenes[0],shots:tooLong}]}).success,false);
  assert.throws(()=>montageTiming(tooLong,config),/ten seconds/);
  assert.throws(()=>montageTiming(shots,{...config,logoShotId:'image0'}),/last/);
  assert.throws(()=>montageTiming(shots.map((s,i)=>i===8?{...s,out:2}:s),config),/logo hold/);
});
test('motion-required openings accept real video cuts and reject still story beats',()=>{
  const moving=shots.map((s,i)=>i<8?{...s,mediaType:'video'}:s);
  const required={...config,requireMotion:true};
  assert.equal(montageTiming(moving,required).frames,240);
  assert.equal(moviePlan.safeParse({...plan,studioMontage:required,scenes:[{...plan.scenes[0],shots:moving}]}).success,true);
  assert.throws(()=>montageTiming(shots,required),/genuine moving footage/);
  assert.equal(moviePlan.safeParse({...plan,studioMontage:required}).success,false);
});
test('shared video cuts must refer to an earlier original video take',()=>{
  const moving=shots.map((s,i)=>i<8?{...s,mediaType:'video'}:s);
  const shared=moving.map((s,i)=>i===4?{...s,sourceShotId:'image0'}:s);
  assert.equal(moviePlan.safeParse({...plan,scenes:[{...plan.scenes[0],shots:shared}]}).success,true);
  for(const sourceShotId of ['missing','image7','image4']) {
    const invalid=moving.map((s,i)=>i===4?{...s,sourceShotId}:s);
    assert.equal(moviePlan.safeParse({...plan,scenes:[{...plan.scenes[0],shots:invalid}]}).success,false);
  }
});
