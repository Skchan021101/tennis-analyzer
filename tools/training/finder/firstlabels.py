import sys; sys.path.insert(0,__import__('os').path.dirname(__file__)); from train import *
import pickle,os
D={k:load(k) for k in('lightning','thunder')}; keys=sorted(D['lightning']); pl=lambda f:int(re.search(r'/p(\d+)',f)[1]); y=lambda f:CL.index(LAB[f.split('/')[0]])
tr=[f for f in keys if pl(f) not in TEST|DEV]; dv=[f for f in keys if pl(f) in DEV]
DC=json.load(open('label/dev_clips.json')); DH=json.load(open('label/dev_hits.json'))
hand={f:0 for f in keys}; hit={f:speed_peak(D['lightning'][f],LAB[f.split('/')[0]]) for f in keys}
def dev_eval(net,tag):
    ok=ex=0;err=[]
    for i,f in enumerate(DC):
        k=D['lightning'][f]; k=mirror(k) if i in DH['lefty'] else k; g=hits(*probs([net],k)); T=DH['hits'][i]/18; e=[a[0]-T for a in g]; m=[a for a in e if abs(a)<=.2]; ok+=bool(m); ex+=len(g)-bool(m); err+=[min(m,key=abs)] if m else []
    r=n=0
    for f in dv:
        k=D['lightning'][f]; lf=pl(f) in(5,46); k=mirror(k) if lf else k; g=hits(*probs([net],k),thr=.2); n+=1
        if g: b=max(g,key=lambda a:a[1]); r+=int(b[2].argmax()==y(f))
    print(f'{tag}: dev hit {ok}/36 extra {ex} median offset {np.median(err):+.3f}s | name {r}/{n} = {r/n:.3f}',flush=True)
t=time.time(); net=None
for rnd,ep in enumerate((6,6,8,14)):
    items=[(mirror(D[q][f]) if hand[f] else D[q][f],hit[f],y(f)) for f in tr for q in D]
    net=fit(items,ep=ep,seed=rnd,net=net if rnd else None,lr=2e-3); dev_eval(net,f'round {rnd} ({time.time()-t:.0f}s)')
    if rnd==3: break
    best,H=relabel([net],D['lightning'],tr,hand); by={}
    for f in tr: by.setdefault(pl(f),[]).append(H[f][1]-H[f][0])
    lef={p for p,v in by.items() if np.median(v)>0}
    ch=np.mean([abs(best[f][1]-hit[f])>3 for f in tr]); 
    for f in tr: hand[f]=int(pl(f) in lef) if abs(H[f][1]-H[f][0])<1.5 else int(H[f][1]>H[f][0])
    B2={f:0 for f in tr}
    for f in tr:
        k=D['lightning'][f]; p,t0=probs([net],mirror(k) if hand[f] else k); q=np.convolve(p[:,y(f)+1],np.ones(5),'same'); hit[f]=(t0+int(q.argmax())/FPS)*18
    print('  left-handers found:',sorted(lef),'| hits moved',round(float(ch),2),'| single clips flipped',sum(hand[f]!=int(pl(f) in lef) for f in tr),flush=True)
torch.save(net.state_dict(),'net1.pt'); pickle.dump((hand,hit),open('labels1.pkl','wb')); print(sum(p.numel() for p in net.parameters()),'params')
