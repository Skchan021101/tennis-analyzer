from train import *
MTEST={'jarua','lvargas','jgacosta','mrios'}
def load_mocap():
    out=[]
    for l in open('label/mocap3d.jsonl'):
        r=json.loads(l)
        if r['file'] in('jsgiraldo_VDerecha.bvh','jsgiraldo_VReves.bvh'): continue
        F=np.array(r['frames'],np.float32); f=r['fps']; rel=F[:,10]-F[:,[11,12]].mean(1); tor=np.median(np.linalg.norm(F[:,[5,6]].mean(1)-F[:,[11,12]].mean(1),axis=1))
        v=np.zeros(len(F)); v[1:-1]=np.linalg.norm(rel[2:]-rel[:-2],axis=1)*f/2/tor; pk=[]
        for i in np.argsort(-v):
            if v[i]<.3*v.max(): break
            if all(abs(i-j)>.7*f for j in pk): pk.append(int(i))
        ref=np.median(sorted(v[pk])[-max(3,len(pk)//3):]); hit=[i for i in pk if v[i]>=.62*ref]; maybe=[i for i in pk if .42*ref<=v[i]<.62*ref]
        lab=r['label']
        if lab=='backhand':
            g=np.median([np.linalg.norm(F[i,9]-F[i,10])/tor for i in hit]); lab='backhand2' if g<.45 else 'backhand1' if g>.6 else None
        if lab is None: continue
        F=(F-F[:,[11,12]].mean(1).mean(0))/tor
        out.append(dict(file=r['file'],player=r['player'],y=CL.index(lab),F=F,fps=f,hit=sorted(hit),maybe=sorted(maybe)))
    return out
NET=105*np.pi/180   # direction everyone hits towards (see tools/training/mocap.mjs)
def render(F,yaw,pitch=0.,dist=8.,noise=0.,rg=None):
    # yaw 0 = camera behind the player, 90 = on the player's right, 180 = in front
    fw=np.array([np.cos(NET),0,np.sin(NET)]); up=np.array([0,1.,0]); rt=np.cross(fw,up)
    c=np.cos(yaw);s=np.sin(yaw); look=fw*c-rt*s; ax=rt*c+fw*s; look_p=look*np.cos(pitch)-up*np.sin(pitch); upc=up*np.cos(pitch)+look*np.sin(pitch)
    x=F@ax; y=F@upc; z=F@look_p+dist; k=np.stack([x*dist/z,-y*dist/z,np.full(x.shape,.6)],-1).astype(np.float32)
    if noise: 
        n=rg.normal(0,noise,k[...,:2].shape); n=.6*n+.4*np.roll(n,1,0); k[...,:2]+=n
    return k
def window(r,rg,L=135):
    sp=rg.uniform(.85,1.2); F=r['F']; n=len(F); W=int(L/30*r['fps']*sp)+2; a=rg.randint(-20,max(1,n-W+20)); idx=np.clip(np.arange(a,a+W),0,n-1)
    k=norm(render(F[idx],rg.uniform(0,2*np.pi) if rg.rand()<.5 else np.radians(rg.choice([0,90,180,270])+rg.normal(0,20)),np.radians(rg.uniform(-5,25)),rg.uniform(4,14),.03,rg)); k=resamp(k,r['fps'],speed=sp)[:L]
    if len(k)<L: k=np.concatenate([k,np.repeat(k[-1:],L-len(k),0)])
    k[...,2]=np.clip(rg.normal(.55,.12,k.shape[:2]),.05,.95)
    cut=None
    inside=[(i-a)/r['fps']/sp*30 for i in r['hit']]; inside=[p for p in inside if 35<p<L-5]
    if inside and rg.rand()<ABORT:   # swing that stops before the hit
        cut=int(inside[rg.randint(len(inside))])-rg.randint(4,14); rest=L-cut
        back=k[max(0,cut-rest):cut][::-1]; tail=np.repeat(k[cut:cut+1],rest,0) if rg.rand()<.5 or len(back)<rest else back
        k=np.concatenate([k[:cut],tail]).astype(np.float32); k[cut:,:,:2]+=rg.normal(0,.02,(rest,17,2))
    if rg.rand()<.4:   # far arm hidden or guessed
        j=rg.choice([7,8,9]); a0=rg.randint(0,L-20); b0=a0+rg.randint(8,40); k[a0:b0,j,:2]+=rg.normal(0,.3,2); k[a0:b0,j,2]*=.4
    t=np.zeros((L,len(CL)+1),np.float32); t[:,0]=1; m=np.ones(L,np.float32); pos=lambda i:(i-a)/r['fps']/sp*30
    for i in r['hit']:
        if cut is not None and pos(i)>cut: continue
        d=np.arange(L)-pos(i); g=np.exp(-.5*(d/2)**2); g[np.abs(d)>5]=0; t[:,r['y']+1]=np.maximum(t[:,r['y']+1],g)
    t[:,0]=1-t[:,1:].sum(1)
    for i in r['maybe']:
      if cut is None or pos(i)<cut: m[np.abs(np.arange(L)-pos(i))<8]=0
    return k.astype(np.float32),t,m
