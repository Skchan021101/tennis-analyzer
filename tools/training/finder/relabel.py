import sys; sys.path.insert(0,__import__('os').path.dirname(__file__)); from train import *
import pickle
def netof(t): C,s,*d=torch.load(f'net_{t}.pt'); n=Net(C,dil=d[0] if d else (1,2,4,8)); n.load_state_dict(s); return n.eval()
nets=[netof('a64'),netof('a96')]; D=load('lightning'); T=load('thunder'); hand,hit=pickle.load(open('labels1.pkl','rb')); pl=lambda f:int(re.search(r'/p(\d+)',f)[1]); by={};S={}
for f in D:
    if pl(f) in TEST|DEV: continue
    y=CL.index(LAB[f.split('/')[0]])+1; r=[]
    for h in(0,1):
        q=0
        for X in(D,T): p,t0=probs(nets,mirror(X[f]) if h else X[f]); q=q+np.convolve(p[:,y],np.ones(5),'same')
        r.append((q.max(),(t0+q.argmax()/FPS)*18))
    S[f]=r; by.setdefault(pl(f),[]).append(r[1][0]-r[0][0])
lef={p for p,v in by.items() if np.median(v)>0}; h2={};t2={};mv=fl=0
for f,r in S.items():
    a=int(pl(f) in lef); h=a if r[1-a][0]-r[a][0]<4 else 1-a; fl+=h!=a; h2[f]=h; t2[f]=r[h][1]+.045*18-.045*18; mv+=abs(t2[f]-(hit[f]-.045*18))>3
weak=[f for f in S if max(S[f][0][0],S[f][1][0])<1]
print('left-handers',sorted(lef),{p:round(float(np.median(v)),1) for p,v in by.items() if abs(np.median(v))<2},'flipped clips',fl,'moved',mv,'weak',len(weak),'of',len(S)); pickle.dump((h2,t2),open('labels2.pkl','wb'))
