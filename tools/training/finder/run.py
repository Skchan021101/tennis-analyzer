import sys; sys.path.insert(0,__import__('os').path.dirname(__file__)); from mocap import *
import pickle,os
tag,C,drop,ep,seed=sys.argv[1],int(sys.argv[2]),float(sys.argv[3]),int(sys.argv[4]),int(sys.argv[5]); FINAL=len(sys.argv)>6
D={k:load(k) for k in('lightning','thunder')}; keys=sorted(D['lightning']); pl=lambda f:int(re.search(r'/p(\d+)',f)[1]); y=lambda f:CL.index(LAB[f.split('/')[0]])
hand,hit=pickle.load(open('labels2.pkl' if os.path.exists('labels2.pkl') else 'labels1.pkl','rb')); OFF=float(os.environ.get('OFF','.045'))*18
tr=[f for f in keys if pl(f) not in (TEST if FINAL else TEST|DEV)]; dv=[f for f in keys if pl(f) in DEV]

M=load_mocap(); Mtr=[r for r in M if r['player'] not in MTEST]; Mte=[r for r in M if r['player'] in MTEST]
bycls={}; [bycls.setdefault(r['y'],[]).append(r) for r in Mtr]
rg=np.random.RandomState(seed); torch.manual_seed(seed); DIL=tuple(map(int,os.environ.get('DIL','1,2,4,8').split(','))); net=Net(C,drop,dil=DIL); o=torch.optim.AdamW(net.parameters(),3e-3,weight_decay=2e-2)
items=[(mirror(D[q][f]) if hand[f] else D[q][f],hit[f]-OFF,y(f)) for f in tr for q in D]; 
MVT={'mvst_B','mvst_E','mvst_F','mvst_S'}   # MvST players kept for testing
BH={'mvst_A':('backhand1',),'mvst_C':('backhand2',),'mvst_G':('backhand1','backhand2'),'mvst_H':('backhand1','backhand2')}
seen=pickle.load(open('label/mvst_hits.pkl','rb')); mv=[]
for l in open('label/mvst.jsonl'):
    q=json.loads(l)
    if q['player'] in MVT or q['name'] not in seen: continue
    k=norm(np.array([s['kps'] for s in q['samples']],np.float32)); k=resamp(k,30,18); mv.append((k,seen[q['name']]*18,[CL.index(c) for c in ((q['label'],) if q['label']=='forehand' else BH[q['player']])]))
print('mvst training swings',len(mv),flush=True); BT,BM,BV=36,22,int(os.environ.get('BV','8')); n=len(items)//BT; sch=torch.optim.lr_scheduler.OneCycleLR(o,3e-3,ep*n+1); t=time.time()
w=torch.tensor(np.r_[1.,np.full(len(CL),4.)],dtype=torch.float32); w[1+CL.index('serve')]=2.4; w[1+CL.index('forehand')]=3.
for e in range(ep):
    net.train(); P=rg.permutation(len(items)); tot=0
    for b in range(n):
        X=[];Y=[];Ms=[]
        for i in P[b*BT:b*BT+BT]: x,h=aug(*items[i][:2]); X.append(x);Y.append(target(h,items[i][2]));Ms.append(np.ones(135,np.float32))
        for _ in range(BM): c=bycls[rg.choice(list(bycls))]; x,tt,m=window(c[rg.randint(len(c))],rg); X.append(x);Y.append(tt);Ms.append(m)
        for _ in range(BV):
            k,h,ys=mv[rg.randint(len(mv))]; k=k.copy(); k[...,2]=np.clip(rg.normal(.55,.12,k.shape[:2]),.05,.95); k[...,:2]+=rg.normal(0,.03,k[...,:2].shape); x,hh=aug(k,h); X.append(x); Y.append(np.mean([target(hh,c) for c in ys],0).astype(np.float32)); Ms.append(np.ones(135,np.float32))
        yy=torch.tensor(np.stack(Y)); l=-((w*yy*F.log_softmax(net(torch.tensor(np.stack(X))),-1)).sum(-1)*torch.tensor(np.stack(Ms))).mean(); o.zero_grad(); l.backward(); o.step(); sch.step(); tot+=l.item()
    if e%8==7: print(tag,'ep',e+1,round(tot/n,4),round(time.time()-t),'s',flush=True)
net.eval(); torch.save((C,net.state_dict(),DIL),f'net_{tag}.pt')
