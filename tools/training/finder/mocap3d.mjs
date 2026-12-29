import fs from 'node:fs'; import path from 'node:path';
import { loadMocap } from '../bvh.mjs';
const DIR='ds/mocap', LABELS={0:'serve',1:'overhead',2:'forehand',3:'fhVolley',4:'backhand',5:'bhVolley'};
const rows=fs.readFileSync(DIR+'/labels.csv','utf8').trim().split(/\r?\n/).slice(1).map(l=>l.trim().split(';').map(x=>x.trim()));
const act=new Map(fs.readdirSync(DIR+'/data').map(f=>[f.toLowerCase(),f])); const out=fs.createWriteStream('label/mocap3d.jsonl');
for(const [f0,hp,,,lab] of rows){const f=act.get(f0.toLowerCase()); if(!f)continue; const m=loadMocap(path.join(DIR,'data',f),30);
 out.write(JSON.stringify({file:f,player:f.split('_')[0],label:LABELS[lab],up:m.up,fps:m.fps,frames:m.frames.map(a=>a.map(p=>p.map(x=>+x.toFixed(2))))})+'\n');}
out.end();
