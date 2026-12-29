# Camera angle from the body: trained on motion capture + real side/behind (half of MvST) + real front (THETIS). Tested on other players.
import sys; sys.path.insert(0,__import__('os').path.dirname(__file__)); from view import *
import pickle
from sklearn.neural_network import MLPClassifier
seed=int(sys.argv[1]); rg=np.random.RandomState(seed); MVT={'mvst_B','mvst_E','mvst_F','mvst_S'}
def rough(k):
    k=k.copy(); k[...,0]*=rg.uniform(.65,1.35); r=rg.uniform(-.1,.1); x,y=k[...,0].copy(),k[...,1].copy(); k[...,0]=x*np.cos(r)+y*np.sin(r); k[...,1]=y*np.cos(r)-x*np.sin(r)
    k[...,:2]+=rg.normal(0,rg.uniform(0,.08),k[...,:2].shape); n=len(k)
    for a,b in((5,6),(7,8),(9,10),(11,12),(13,14),(15,16)):
        s=rg.rand(n)<rg.uniform(0,.25); t=k[s][:,a].copy(); k[s,a]=k[s,b]; k[s,b]=t
        if rg.rand()<.3: j=rg.choice([a,b]); k[:,j,:2]=.5*k[:,j,:2]+.5*k[:,a+b-j,:2]
    return k
def cut(k,c,f):  # like a captured stroke: 1.8 s before to 0.7 s after the hit
    a=max(0,int(c-1.8*f)); return k[a:int(c+.7*f)+1]
M=load_mocap(); tr=[r for r in M if r['player'] not in MTEST]; te=[r for r in M if r['player'] in MTEST]; pl=lambda f:int(re.search(r'/p(\d+)',f)[1])
def ms(R,y):
    r=R[rg.randint(len(R))]; h=r['hit'][rg.randint(len(r['hit']))]; f=r['fps']; a=max(0,int(h-1.8*f)); return norm(render(r['F'][a:int(h+.7*f)+1],y,np.radians(rg.uniform(-3,20)),rg.uniform(4,14),.04,rg))
X=[];Y=[]
for _ in range(9000):
    y=np.radians(rg.choice([0,90,180,270])+rg.uniform(-35,35)); X.append(feats(rough(ms(tr,y)))); Y.append(cls(y))
hand,hit=pickle.load(open('labels2.pkl','rb')); DD={q:load(q) for q in('lightning','thunder')}
tf=[f for f in DD['lightning'] if pl(f) not in TEST|DEV]
hd=lambda D,f:cut(resamp(mirror(D[f]) if hand[f] else D[f],18),(hit[f])/18*30,30)
for i in rg.choice(len(tf),2200): X.append(feats(rough(hd(DD[rg.choice(['lightning','thunder'])],tf[i])))); Y.append(2)
mh=pickle.load(open('label/mvst_hits.pkl','rb')); MV=[]
for l in open('label/mvst.jsonl'):
    r=json.loads(l)
    if r['name'] in mh: MV.append((r['player'],r['view'],cut(norm(np.array([s['kps'] for s in r['samples']],np.float32)),mh[r['name']]*30,30)))
mt=[m for m in MV if m[0] not in MVT]
for i in rg.choice(len(mt),3000): X.append(feats(rough(mt[i][2]))); Y.append(VN.index(mt[i][1]))
X=np.stack(X);mu,sd=X.mean(0),X.std(0)+1e-3; m=MLPClassifier(hidden_layer_sizes=(48,),alpha=1.,early_stopping=True,random_state=seed).fit((X-mu)/sd,Y); P=lambda ks:m.predict_proba((np.stack([feats(k) for k in ks])-mu)/sd)
pickle.dump((m,mu,sd),open(f'view3_{seed}.pkl','wb')); S={}
for nm,base in(('behind',0),('side',90),('side',270),('front',180)): S.setdefault('mocap '+nm,[]).append(P([ms(te,np.radians(base+rg.uniform(-20,20))) for _ in range(150)]))
for q,D in DD.items():
    for p in sorted(DEV): S.setdefault(f'REAL front ({q})',[]).append(P([hd(D,f) for f in D if pl(f)==p]))
for p in sorted(MVT):
    for v in('side','behind'): S.setdefault(f'REAL {v} (MvST)',[]).append(P([k for a,b,k in MV if a==p and b==v]))
for nm,L in S.items():
    w=VN.index(nm.split()[1]); one=np.concatenate(L); out=[]
    for n in(1,3,5):
        a=[]
        for p in L:
            for _ in range(100): z=np.log(p[rg.choice(len(p),n)]+.03).mean(0); z=np.exp(z)/np.exp(z).sum(); a.append((z.max(),z.argmax()==w))
        for th in((0,.75) if n>1 else (0,)): s=[b for c,b in a if c>=th]; out.append(f'{n} strokes'+(f' sure>{th}: decides {len(s)/len(a):.0%},' if th else ':')+f' right {np.mean(s) if s else 0:.0%}')
    print(f'{seed} {nm}: '+' | '.join(out))
