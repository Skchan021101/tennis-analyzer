# Temporal hit detector: per frame, "no hit" or one of 9 shots. One hit per clip is known, its moment isn't:
# start from hand-speed peaks, then let the model re-place the hits and settle which hand holds the racquet.
import numpy as np,torch,glob,re,sys,json,time
import torch.nn as nn, torch.nn.functional as F
torch.set_num_threads(int(__import__('os').environ.get('TH','4')))
CL=['forehand','backhand2','backhand1','slice','serve','fhVolley','bhVolley','overhead','fslice']
LAB=dict(backhand='backhand1',backhand2hands='backhand2',backhand_slice='slice',backhand_volley='bhVolley',flat_service='serve',kick_service='serve',slice_service='serve',smash='overhead',forehand_flat='forehand',forehand_openstands='forehand',forehand_volley='fhVolley',forehand_slice='fslice')
FL=[0,2,1,4,3,6,5,8,7,10,9,12,11,14,13,16,15]
TEST=set(range(10,21))|set(range(50,56)); DEV={5,9,23,28,33,37,41,46}; FPS=30
def mirror(k): k=k[:,FL].copy(); k[...,0]*=-1; return k
def norm(k):  # hip-centred per frame, scaled by the clip's torso
    k=k.astype(np.float32).copy(); s=k[...,2]
    hip=k[:,[11,12],:2].mean(1); sho=k[:,[5,6],:2].mean(1); tor=np.median(np.hypot(*(sho-hip).T)); 
    # steady centre so a jumping hip doesn't shake everything
    h=np.stack([np.convolve(np.pad(hip[:,i],2,mode='edge'),np.ones(5)/5,'valid') for i in(0,1)],1)
    k[...,:2]=(k[...,:2]-h[:,None])/max(tor,1e-3); k[...,1]*=-1; return k
def resamp(k,src,dst=FPS,speed=1.):
    n=len(k); T=(n-1)/src/speed; t=np.arange(0,T+1e-6,1/dst)*speed*src; i=np.clip(t.astype(int),0,n-2); f=(t-i)[:,None,None]; return (k[i]*(1-f)+k[i+1]*f).astype(np.float32)
def load(kind):
    D={}
    for f in glob.glob(f'poses/{kind}_*.npz'):
        z=np.load(f)
        for a in z.files:
            if '|' not in a: D[a]=mirror(norm(z[a]))   # THETIS pictures are mirrored: turn them back
    return D
class Net(nn.Module):
    def __init__(s,C=64,drop=.2,nc=len(CL),dil=(1,2,4,8)):
        super().__init__(); s.inp=nn.Conv1d(17*3+17*2,C,1); s.b=nn.ModuleList([nn.ModuleList([nn.Conv1d(C,C,5,padding=2*d,dilation=d),nn.Conv1d(C,C,1)]) for d in dil]); s.d=nn.Dropout(drop); s.out=nn.Conv1d(C,nc+1,1)
    def forward(s,x):  # x B,T,17,3
        B,T=x.shape[:2]; p=x[...,:2]; v=torch.zeros_like(p); v[:,1:-1]=(p[:,2:]-p[:,:-2])*2
        h=torch.cat([p.reshape(B,T,-1),x[...,2].reshape(B,T,-1),v.reshape(B,T,-1)],-1).transpose(1,2); h=F.relu(s.inp(h))
        for a,b in s.b: h=h+s.d(b(F.relu(a(h))))
        return s.out(h).transpose(1,2)
def speed_peak(k,shot):
    v=np.zeros(len(k)); r=k[:,10,:2]; v[1:-1]=np.hypot(*(r[2:]-r[:-2]).T); v=np.convolve(v,[.25,.5,.25],'same')
    if shot in('serve','overhead'): v=v*(np.maximum(r[:,1],0)+.1)
    a=int(.2*len(v)); v[:a]*=.5; v[-a:]*=.5; return int(v.argmax())
rng=np.random.RandomState(0); ABORT=float(__import__('os').environ.get('ABORT','0'))
def aug(k,hit,L=135):
    sp=rng.uniform(.8,1.3); k2=resamp(k,18,speed=sp); h=int(round(hit/18/sp*FPS)); 
    r=rng.uniform(-.12,.12); R=np.array([[np.cos(r),-np.sin(r)],[np.sin(r),np.cos(r)]],np.float32); xs=rng.uniform(.8,1.2)
    k2[...,:2]=(k2[...,:2]*[xs,rng.uniform(.92,1.08)])@R; k2[...,:2]+=rng.normal(0,.025,k2[...,:2].shape)
    if rng.rand()<.3:
        j=rng.choice([13,14,15,16],rng.randint(1,5)); k2[:,j,2]*=.3; k2[:,j,:2]+=rng.normal(0,.4,(1,len(j),2))
    if ABORT and 25<h<len(k2) and rng.rand()<ABORT:   # stops before the hit: held, or taken back again. Not a stroke.
        c=h-rng.randint(4,14); tail=np.repeat(k2[c:c+1],rng.randint(30,70),0) if rng.rand()<.5 else k2[max(0,c-40):c][::-1]
        if len(tail)>5: tail=tail.copy(); tail[...,:2]+=rng.normal(0,.02,tail[...,:2].shape)
        k2=np.concatenate([k2[:c],tail]); h=-99
    # random window; the hit may fall outside it (then the window holds no hit)
    n=len(k2)
    if n>L: a=rng.randint(0,n-L+1); k2=k2[a:a+L]; h-=a; m=np.ones(L)
    else:
        pre=rng.randint(0,L-n+1); k2=np.concatenate([np.repeat(k2[:1],pre,0),k2,np.repeat(k2[-1:],L-n-pre,0)]); h+=pre; m=np.ones(L)
    if rng.rand()<.12: k2=k2[::-1].copy(); h=-99    # swing played backwards: like a recovery, never a hit
    return k2.astype(np.float32),h
def target(h,y,L=135):
    t=np.zeros((L,len(CL)+1),np.float32); d=np.arange(L)-h; g=np.exp(-.5*(d/2.0)**2); g[np.abs(d)>5]=0; t[:,y+1]=g; t[:,0]=1-g; return t
def fit(items,ep=30,seed=0,net=None,C=64,wd=1e-3,lr=2e-3,log=False):
    torch.manual_seed(seed); net=net or Net(C); o=torch.optim.AdamW(net.parameters(),lr,weight_decay=wd); B=48; steps=ep*(len(items)//B); sch=torch.optim.lr_scheduler.OneCycleLR(o,lr,steps+1)
    cnt=np.bincount([it[2] for it in items],minlength=len(CL)); w=torch.tensor(np.r_[1.,np.sqrt(cnt.mean()/np.maximum(cnt,1))*4],dtype=torch.float32)
    for e in range(ep):
        net.train(); P=rng.permutation(len(items)); tot=0
        for b in range(len(items)//B):
            X=[];Y=[]
            for i in P[b*B:b*B+B]:
                k,h,y=items[i][:3]; x,hh=aug(k,h); X.append(x); Y.append(target(hh,y))
            x=torch.tensor(np.stack(X)); y=torch.tensor(np.stack(Y)); l=-(w*y*F.log_softmax(net(x),-1)).sum(-1).mean(); o.zero_grad(); l.backward(); o.step(); sch.step(); tot+=l.item()
        if log and e%5==4: print('  ep',e+1,round(tot/(len(items)//B),4),flush=True)
    return net.eval()
@torch.no_grad()
def probs(nets,k18):  # clip at 18 fps, padded by a still second either side -> probs at 30 fps + time of index 0
    k=resamp(k18,18); pad=30; k=np.concatenate([np.repeat(k[:1],pad,0),k,np.repeat(k[-1:],pad,0)]); return sum(F.softmax(n(torch.tensor(k[None])),-1)[0] for n in nets).numpy()/len(nets),-pad/FPS
def hits(p,t0,thr=.5,gap=.8,ncls=len(CL)):
    m=np.convolve(1-p[:,0],np.ones(7)/5.0,'same'); out=[]
    for i in np.argsort(-m):
        if m[i]<thr: break
        if all(abs(i-j)>gap*FPS for j,_ in out):
            a,b=max(0,i-5),i+6; q=1-p[a:b,0]; c=(np.arange(a,min(b,len(p)))*q).sum()/q.sum(); s=p[a:b,1:].sum(0); out.append((i,(t0+c/FPS,m[i],s/s.sum())))
    return sorted([o for _,o in out],key=lambda o:o[0])
def relabel(nets,D,keys,hand,fix_hit=True):
    hit={};H={}
    for f in keys:
        y=CL.index(LAB[f.split('/')[0]])+1; best=None
        for h in(0,1):
            p,t0=probs(nets,mirror(D[f]) if h else D[f]); q=np.convolve(p[:,y],np.ones(5),'same'); i=int(q.argmax()); s=q[i]
            if best is None or s>best[0]: best=(s,(t0+i/FPS)*18,h)
            if h==0:s0=s
            else:s1=s
        H[f]=(s0,s1); hit[f]=best
    return hit,H
