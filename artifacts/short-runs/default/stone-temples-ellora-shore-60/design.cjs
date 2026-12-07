const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process'),{once}=require('node:events');
const puppeteer=require(require.resolve('puppeteer',{paths:[process.cwd()]}));
const run='stone-temples-ellora-shore-60',dir=path.resolve('artifacts/short-runs/default',run),media=path.join(dir,'media'),tim=JSON.parse(fs.readFileSync(path.join(dir,'timing.json'))).seconds;
(async()=>{const browser=await puppeteer.launch({headless:true,args:['--no-sandbox']});try{
const pg=await browser.newPage();await pg.setViewport({width:720,height:1280});
await pg.setContent('<meta charset=utf-8><body style="margin:0"><canvas width="720" height="1280"></canvas></body>');
const photos={};for(const n of ['shore','ellora','wide','pillar'])photos[n]=fs.readFileSync(path.join(media,n+'.jpg')).toString('base64');
await pg.evaluate(async photos=>{
const imgs={};for(const [k,data] of Object.entries(photos)){let im=new Image();im.src='data:image/jpeg;base64,'+data;await im.decode();imgs[k]=im;}
const c=document.querySelector('canvas').getContext('2d'),W=720,H=1280;
const paper='#f4e5cd',gold='#f2bd72',ink='#152528',aqua='#8bd6c7',muted='#b4c4bb';
const clamp=(x,a=0,b=1)=>Math.max(a,Math.min(b,x)),sm=x=>{x=clamp(x);return x*x*(3-2*x)},span=(a,b,t)=>sm((t-a)/(b-a));
function grad(x,y,X,Y,colors){let g=c.createLinearGradient(x,y,X,Y);colors.forEach(([p,q])=>g.addColorStop(p,q));return g}
function line(a,b,color,w=1,dash=[]){c.beginPath();c.moveTo(...a);c.lineTo(...b);c.strokeStyle=color;c.lineWidth=w;c.setLineDash(dash);c.stroke();c.setLineDash([])}
function poly(pts,fill,stroke,w=1){c.beginPath();pts.forEach((p,i)=>i?c.lineTo(...p):c.moveTo(...p));c.closePath();if(fill){c.fillStyle=fill;c.fill()}if(stroke){c.strokeStyle=stroke;c.lineWidth=w;c.stroke()}}
function dot(x,y,r,col){c.fillStyle=col;c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fill()}
function txt(str,x,y,size,col=paper,weight=600,align='left',en=false){c.textAlign=align;c.fillStyle=col;c.font=weight+' '+size+'px '+(en?'"Bahnschrift", sans-serif':'"Nirmala UI",sans-serif');c.fillText(str,x,y)}
function photo(name,x,y,w,h,fx,fy,zoom=1){const im=imgs[name];const scale=Math.max(w/im.width,h/im.height)*zoom;let sw=w/scale,sh=h/scale;c.drawImage(im,clamp(fx*im.width-sw/2,0,im.width-sw),clamp(fy*im.height-sh/2,0,im.height-sh),sw,sh,x,y,w,h)}
function shade(y,h,a,b){c.fillStyle=grad(0,y,0,y+h,[[0,a],[1,b]]);c.fillRect(0,y,W,h)}
function tag(n,hi){txt(n,48,75,20,gold,600,'left',true);line([91,67],[126,67],gold,1.4);txt(hi,141,75,22,paper,500)}
function headline(a,b){txt(a,46,167,60);if(b)txt(b,47,228,46,gold,500)}
function caption(a,b){txt(a,48,1053,36,paper);if(b)txt(b,49,1108,27,muted,500)}
function plate(){c.fillStyle=grad(0,0,720,1280,[[0,'#263b3b'],[.46,'#172a2d'],[1,'#0e1d21']]);c.fillRect(0,0,W,H);
 c.save();c.beginPath();c.rect(0,275,W,695);c.clip();for(let i=-18;i<26;i++){const x=i*46;line([x-365,990],[x+610,396],'rgba(190,209,183,.062)',1);line([x-360,400],[x+666,993],'rgba(190,209,183,.062)',1)}c.restore();}
function miniNote(str='सांकेतिक मॉडल'){txt(str,670,946,19,'#aac0b6',400,'right')}
let project;function projection(cx,cy,s=1,rot=0){project=(x,y,z)=>[cx+s*((x*Math.cos(rot)-y*Math.sin(rot))*.88-(x*Math.sin(rot)+y*Math.cos(rot))*.74),cy+s*((x*Math.cos(rot)-y*Math.sin(rot))*.40+(x*Math.sin(rot)+y*Math.cos(rot))*.47-z)];}
// painter's order: the +x and +y faces meet below the top plane
const warm=['#e4d0a4','#c3a37c','#95795f'],bas=['#a6aaa0','#828b85','#646f6c'],raw=['#9c9a87','#787969','#5b6258'];
function block(x,y,z,dx,dy,dz,pal,edges=false){
 const P=(a,b,h)=>project(x+a*dx,y+b*dy,z+h*dz),top=[P(0,0,1),P(1,0,1),P(1,1,1),P(0,1,1)];
 const ed=edges?'rgba(40,45,42,.42)':null;
 poly([P(0,1,0),P(1,1,0),P(1,1,1),P(0,1,1)],pal[1],ed,.75);
 poly([P(1,0,0),P(1,1,0),P(1,1,1),P(1,0,1)],pal[2],ed,.75);
 poly(top,pal[0],ed,.75);
 if(dz>5&&dx>10){for(let k=0;k<7;k++){const a=((k*17+Math.abs(Math.round(x+y)))%29)/29,b=((k*11+Math.abs(Math.round(z)))%19)/19;
 const p=P(a,.98,b);line(p,[p[0]+2.6,p[1]+.85],'rgba(55,49,40,.14)',.65);}
 line(P(0,1,1),P(1,1,1),'rgba(247,235,192,.32)',.88);}

}
function finial(x,y,z,col){const p=project(x,y,z);c.save();c.translate(...p);poly([[-13,0],[-11,-10],[-5,-15],[-3,-27],[0,-37],[3,-27],[5,-15],[12,-10],[14,0]],col);c.restore()}
function model(t,assembly){
 projection(348,788,1.32,.02*Math.sin(t*.33));
 const course=(z,w,h,step,pal,tiles=true)=>{
 const start=step*.54,progress=assembly?span(start,start+.85,t):1;if(progress<=0)return;
 const drop=(1-progress)*66;
 const n=tiles?Math.max(2,Math.round(w/44)):1;
 for(let a=0;a<n;a++)for(let b=0;b<n;b++){let cell=w/n,g=tiles?1:0;block(-w/2+a*cell,-w/2+b*cell,z+drop,cell-g,cell-g,h,pal,tiles);}
 };
 course(0,214,12,0,warm);course(12,199,10,1,warm);course(22,183,10,2,warm);
 for(let j=0;j<3;j++)course(32+j*13,156,13,3+j,warm);
 if(t>2.95||!assembly){// doorway and vertical pilasters on front of masonry
 let p=[project(-16,79,32),project(14,79,32),project(14,79,65),project(-16,79,65)];poly(p,'#403f35');for(let j of [-62,-34,35,60])block(j,76,33,6,5,36,['#efddb7','#d3b28a','#8c735b']);
 }
 for(let i=0;i<6;i++){let base=145-i*19,z=71+i*18;course(z,base+13,6,6+i,warm,false);course(z+6,base,12,6.35+i,warm);
 if(!assembly||t>(7+i)*.54+.42){for(let k=-1;k<=1;k++){let x=k*base*.26;block(x-3,base*.5,z+6,6,2,8,['#ecdbb9','#ab8a69','#806e57']);}}
 }
 course(179,38,9,12,warm,false);course(188,29,10,12.35,warm,false);if(t>7.55||!assembly)finial(0,0,198,'#e3bd7c');
}
function cutaway(t,phase){ // One basalt mass, an excavated margin, and the tower left standing.
 const q=phase===0?span(.8,8.7,t):1; const carving=phase===0?0:span(.1,5.7,t);
 projection(355,785,1.20,-.075+.015*Math.sin(t*.29));
 const half=147,cz=145;
 block(-half,-half,-31,2*half,2*half,31,['#9ea393','#727868','#505c55'],true);
 // Back cliff faces visibly rise from the courtyard floor.
 block(-half,-half,0,294,22,cz,raw,false);block(-half,-125,0,20,272,cz,raw,false);
 const level=cz*(1-q);if(level>0.25)block(-127,-125,0,274,272,level,raw,false);
 // Soft horizontal strata belong to the cliff, not brick courses.
 for(let k=0;k<5;k++){let h=16+k*24;line(project(-125,-125,h),project(147,-125,h+3),'rgba(32,43,40,.25)',1.2);line(project(-127,-122,h+1),project(-127,146,h-3),'rgba(32,43,40,.23)',1.2);}
 if(q>.001){c.save();if(phase===0){const roof=project(56,56,level+.1);c.beginPath();c.moveTo(-200,-400);c.lineTo(1100,-400);c.lineTo(1100,roof[1]-((1100-roof[0])*.47/.74));c.lineTo(...roof);c.lineTo(-200,roof[1]+((-200-roof[0])*.40/.88));c.closePath();c.clip();}const base=112,xyz=(a,b,h)=>project(a,b,h);
 // Solid tower progressively narrows at higher elevations as surrounding stone is removed.
 let foot=142;block(-foot/2,-foot/2,0,foot,foot,13,bas,false);block(-63,-63,13,126,126,30,bas,false);
 for(let k=0;k<7;k++){const w=base-(carving*(k*12+2));const z=43+k*14.5;block(-w/2,-w/2,z,w,w,14.56,bas,false);
 if(carving>.3){let l=w+carving*4;block(-l/2,-l/2,z,l,l,2.7,bas,false);}}
 if(carving>.5){c.save();c.globalAlpha=span(.5,.92,carving);finial(0,0,145,'#a6a899');
 // A hall forward of the tower, supported by carved pillars; roof reads separately from tower.
 const posts=[[-36,65],[40,65],[-36,100],[40,100]];for(const [x,y] of posts){block(x-4,y-4,8,9,9,37,bas);block(x-6,y-6,39,13,13,6,bas);}block(-50,52,44,100,61,7,bas);block(-44,56,51,88,52,4,bas);c.restore();}c.restore();
 }
 if(phase===0 && q<.99){const col='rgba(255,197,104,'+(.45+.4*Math.sin(q*Math.PI))+')';let z=cz+1;for(const [a,b] of [[[-60,-60],[60,-60]],[[60,-60],[60,60]],[[60,60],[-60,60]],[[-60,60],[-60,-60]]])line(project(...a,z),project(...b,z),col,2.5,[9,5]);}
 // Debris flecks fall toward the descending cut, then clear.
 if(phase===0&&q>.02&&q<.94){for(let i=0;i<32;i++){let f=(t*.76+i*.172)%1,x=76+51*Math.sin(i*52.2),y=93+34*Math.cos(i*9.1);const p=project(x,y,level+19*(1-f));dot(p[0],p[1],1+(i%3)*.4,'rgba(214,194,147,'+(.6*(1-f))+')');}}
}
function phHead(name,fx,fy,zoom){photo(name,0,0,W,H,fx,fy,zoom);shade(0,380,'rgba(10,20,18,.86)','rgba(10,20,18,0)');shade(750,530,'rgba(10,20,18,0)','rgba(7,19,18,.92)');}
function pillPhoto(name,x,y,w,h,fx,fy,zoom){photo(name,x,y,w,h,fx,fy,zoom);c.fillStyle=grad(0,y+h*.54,0,y+h,[[0,'rgba(0,0,0,0)'],[1,'rgba(6,18,20,.72)']]);c.fillRect(x,y+h*.54,w,h*.46)}
function ring(x,y,r,p=1,col=gold){c.save();c.globalAlpha=.88*p;c.strokeStyle=col;c.lineWidth=4;c.beginPath();c.arc(x,y,r*(.88+.12*p),0,Math.PI*2);c.stroke();c.restore()}
function arrow(a,b,p=1,col=gold,w=5){const x=a[0]+(b[0]-a[0])*p,y=a[1]+(b[1]-a[1])*p;c.save();c.globalAlpha=.9;c.strokeStyle=col;c.fillStyle=col;c.lineWidth=w;c.beginPath();c.moveTo(...a);c.lineTo(x,y);c.stroke();if(p>.08){const ang=Math.atan2(b[1]-a[1],b[0]-a[0]),s=15;c.beginPath();c.moveTo(x,y);c.lineTo(x-s*Math.cos(ang-.45),y-s*Math.sin(ang-.45));c.lineTo(x-s*Math.cos(ang+.45),y-s*Math.sin(ang+.45));c.closePath();c.fill()}c.restore()}
function pulse(x,y,r,t,col=aqua){const p=(Math.sin(t*4.5)+1)/2;ring(x,y,r+10*p,.38+.62*p,col);dot(x,y,3+4*p,col)}
function spotlight(x,y,w,h,p){c.save();c.globalAlpha=.16+.13*Math.sin(p*Math.PI);c.fillStyle='#f8d28b';c.beginPath();c.ellipse(x,y,w,h,0,0,Math.PI*2);c.fill();c.restore()}
function sweep(y,p,col=aqua){c.save();c.globalAlpha=.85;c.strokeStyle=col;c.lineWidth=3;c.setLineDash([18,12]);c.lineDashOffset=-p*160;c.beginPath();c.moveTo(35,y);c.lineTo(685,y-34*Math.sin(p*Math.PI));c.stroke();c.restore()}
window.draw=(i,t,d)=>{
 c.globalAlpha=1;c.lineCap='round';c.lineJoin='round';plate();
  if(i===0){
   pillPhoto('shore',0,0,720,636,.44,.50,1.015+t*.012);pillPhoto('wide',0,638,720,642,.57,.50,1.06-t*.012);shade(0,220,'rgba(6,18,21,.88)','rgba(6,18,21,0)');
   const k=span(.05,1.05,t),q=span(.8,2.0,t);line([38,636],[38+640*k,636],gold,3);line([360,88],[360,1192],'rgba(242,189,114,.35)',2,[8,10]);
   pulse(178,364,46,t,gold);pulse(542,926,52,t,aqua);arrow([178,492],[178,414],span(.25,1.25,t),gold,6);arrow([542,784],[542,862],span(.75,1.75,t),aqua,6);
   if(q>.1){ring(360,636,74,span(.8,1.25,t),paper);arrow([274,636],[334,636],span(.9,1.6,t),paper,4);arrow([446,636],[386,636],span(1.1,1.8,t),paper,4);}
  }
  if(i===1){
   phHead('shore',.355+.022*t/d,.5,1.02+.12*t/d);const p=span(.2,2.1,t);spotlight(354,566,178,112,p);sweep(622,span(1.1,3.2,t),gold);
   for(let j=0;j<4;j++){const y=488+j*96;line([126,y],[592,y-8],j===2?gold:'rgba(242,189,114,.58)',j===2?5:2,[12,10]);pulse(238+j*72,y,18,t+j*.23,j===2?gold:aqua);}
   arrow([612,1018],[612,630],span(2.1,4.0,t),aqua,6);ring(612,630,34,span(2.4,3.4,t),aqua);
  }
  if(i===2){
   model(t,true);const p=span(.2,2.8,t),q=span(2.4,4.2,t);ring(348,620,188,.45+.45*Math.sin(t*2.2),gold);arrow([560,1038],[520,316],p,gold,7);arrow([116,932],[246,792],q,aqua,5);pulse(350,338,28,t,gold);sweep(1000,span(3.6,5.2,t),aqua);
  }
  if(i===3){
   const u=span(1.0,2.0,t);if(u<1){phHead('ellora',.54,.5,1.02+.015*t);}if(u>0){c.save();c.globalAlpha=u;plate();cutaway(Math.max(0,(t-1.0)*1.28),0);c.restore();}
   const p=span(1.6,3.2,t),q=span(2.5,4.0,t);arrow([105,190],[178,520],p,aqua,7);arrow([615,190],[542,520],p,aqua,7);ring(360,526,122,q,gold);sweep(232,span(3.2,5.0,t),paper);
  }
  if(i===4){
   cutaway(t,1);const p=span(.2,2.5,t),q=span(2.5,4.8,t),r=span(4.3,6.2,t);spotlight(360,744,188,122,p);ring(360,744,120,q,gold);arrow([120,1016],[276,846],p,aqua,6);arrow([600,1016],[446,846],q,aqua,6);pulse(286,858,24,t,aqua);pulse(434,858,24,t,gold);sweep(1014,r,muted);
  }
  if(i===5){
   let k=span(3.2,4.25,t);if(k<1){phHead('wide',.5+.035*t/d,.52,1.005+t*.012);}if(k>0){c.save();c.globalAlpha=k;plate();pillPhoto('shore',0,0,720,638,.38,.49,1.07);pillPhoto('ellora',0,640,720,640,.48,.64,1.01);line([0,638],[720,638],gold,2);c.restore();}
   const p=span(4.2,6.0,t),q=span(5.5,7.4,t),r=span(7.0,9.0,t);ring(180,322,68,p,gold);ring(540,958,72,q,aqua);arrow([180,448],[180,370],p,gold,6);arrow([540,832],[540,910],q,aqua,6);line([360,96],[360,1186],'rgba(242,189,114,.35)',2,[8,10]);sweep(636,r,paper);pulse(360,636,44,t,paper);
   let cr=span(13.1,13.75,t);if(cr>0){c.save();c.globalAlpha=cr;plate();photo('pillar',0,0,W,754,.49,.43,1.025+.008*t);shade(450,306,'rgba(15,31,33,0)','#15282b');c.fillStyle='#15282b';c.fillRect(0,753,W,527);txt('कैलास मंदिर, एलोरा',45,780,40);txt('इतिहास एवं चित्र',47,842,24,gold);txt('UNESCO  /  ASI  /  Smarthistory',48,892,22,paper,500,'left',true);txt('Wikimedia Commons  ·  Cropped photographs',48,944,20,muted,400,'left',true);txt('Swarna1311  ·  Ankur22Oct  /  CC BY-SA 4.0',48,988,20,paper,400,'left',true);txt('Vyacheslav Argenberg  /  CC BY 4.0',48,1028,20,paper,400,'left',true);txt('Sailko  /  CC BY 3.0',48,1068,20,paper,400,'left',true);c.restore();}
  }
 };
},photos);
for(let i=0;i<6;i++){const d=tim[i],sample=[2.2,3.7,6.8,6.7,6.4,3.5][i];
if(process.argv[2]==='boards'){const jpg=await pg.evaluate(([i,t,d])=>{draw(i,t,d);return document.querySelector('canvas').toDataURL('image/jpeg',.96).split(',')[1]},[i,sample,d]);fs.writeFileSync(path.join(media,'board'+i+'.jpg'),Buffer.from(jpg,'base64'));continue;}
const dest=path.join(media,'scene'+i+'.mp4');const fps=30,n=Math.ceil(d*fps)+3;const ff=spawn('ffmpeg',['-v','error','-y','-f','image2pipe','-framerate','30','-c:v','mjpeg','-i','pipe:0','-an','-c:v','libx264','-preset','fast','-crf','17','-pix_fmt','yuv420p','-movflags','+faststart',dest],{stdio:['pipe','ignore','inherit']});let done=once(ff,'close');
for(let f=0;f<n;f++){const jpg=await pg.evaluate(([i,t,d])=>{draw(i,t,d);return document.querySelector('canvas').toDataURL('image/jpeg',.94).split(',')[1]},[i,Math.min(d,f/fps),d]);if(!ff.stdin.write(Buffer.from(jpg,'base64')))await once(ff.stdin,'drain');}ff.stdin.end();if((await done)[0])throw Error('encode '+i);console.log('scene',i+1);}
}finally{await browser.close()}})().catch(e=>{console.error(e);process.exitCode=1;});
