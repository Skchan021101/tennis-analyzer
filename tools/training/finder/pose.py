import numpy as np,cv2,onnxruntime as ort,sys,json,os,time
cv2.setNumThreads(1)
ROOT=os.environ.get('WORK','.')+'/'
class Pose:
    def __init__(s,kind):
        o=ort.SessionOptions(); o.intra_op_num_threads=1; o.inter_op_num_threads=1
        s.m=ort.InferenceSession(ROOT+f'onnx/{kind}.onnx',o,providers=['CPUExecutionProvider']); s.S={'thunder':256,'lightning':192}[kind]; s.crop=None
    def run(s,img,c):
        x,y,z=c; k=s.S/z   # same crop as js/pose.js run()
        M=np.array([[k,0,-x*k+(k-1)/2],[0,k,-y*k+(k-1)/2]],np.float32)
        im=cv2.warpAffine(img,M,(s.S,s.S),flags=cv2.INTER_LINEAR,borderValue=(0,0,0))
        d=s.m.run(None,{'input:0':im[None].astype(np.int32)})[0][0,0]
        return np.stack([x+d[:,1]*z,y+d[:,0]*z,d[:,2]],1)
    def next(s,k,w,h):
        ok=k[:,2]>s.thr
        tor=[i for i in(5,6,11,12) if ok[i]]
        if len(tor)<2: return None
        hips=[i for i in(11,12) if ok[i]]; base=hips or [i for i in(5,6) if ok[i]]
        c=k[base,:2].mean(0); t=np.abs(k[tor,:2]-c).max(0); b=np.abs(k[ok][:,:2]-c).max(0)
        half=max(t[0]*1.9,t[1]*1.9,b[0]*1.3,b[1]*1.3,t[1]*3.2)
        if half>=max(w,h)/2: return None
        return (c[0]-half,c[1]-half,2*half)
    thr=0.25
    def est(s,img):
        h,w=img.shape[:2]; full=((w-max(w,h))/2,(h-max(w,h))/2,max(w,h)); k=None
        if s.crop is not None:
            k=s.run(img,s.crop)
            if k[[5,6,11,12],2].mean()<0.25: s.crop=None
        if s.crop is None:
            k=s.run(img,full); c=s.next(k,w,h)
            if c is not None: k=s.run(img,c)
        s.crop=s.next(k,w,h); return k
def video(path):
    v=cv2.VideoCapture(path); fps=v.get(cv2.CAP_PROP_FPS)
    while True:
        ok,f=v.read()
        if not ok: break
        yield fps,cv2.cvtColor(f,cv2.COLOR_BGR2RGB)
if __name__=='__main__':
    kind,part,n=sys.argv[1],int(sys.argv[2]),int(sys.argv[3]); base=ROOT+'ds/thetis/VIDEO_RGB/'; P=Pose(kind)
    files=sorted(d+'/'+f for d in os.listdir(base) for f in os.listdir(base+d) if f.endswith('.avi'))
    rng=np.random.RandomState(0); files=[files[i] for i in rng.permutation(len(files))][part::n]
    out=f'{ROOT}poses/{kind}_{part}.npz'; res={}; t=time.time()
    for i,f in enumerate(files):
        P.crop=None; ks=[]; fps=0;sz=None
        for fps,img in video(base+f): ks.append(P.est(img)); sz=img.shape
        if ks: res[f]=np.array(ks,np.float32); res[f+'|meta']=np.array([fps,sz[1],sz[0]])
        if i%50==49: print(i+1,len(files),round(time.time()-t),flush=True)
    np.savez_compressed(out,**res); print('done',len(res)//2)
