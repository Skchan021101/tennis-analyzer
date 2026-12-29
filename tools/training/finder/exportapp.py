import sys; sys.path.insert(0,__import__('os').path.dirname(__file__)); from mocap import *
import base64
nets=[]
for t in sys.argv[1].split(','):
    C,s,dil=torch.load(f'net_{t}.pt'); N={'C':C,'dil':list(dil),'t':{}}
    for k,v in s.items():
        a=v.numpy()
        if k.endswith('weight'): m=np.abs(a).reshape(a.shape[0],-1).max(1)/127+1e-12; q=np.round(a/m.reshape(-1,1,1)).astype(np.int8); N['t'][k]={'q':base64.b64encode(q.tobytes()).decode(),'m':base64.b64encode(m.astype('<f4').tobytes()).decode()}
        else: N['t'][k]={'f':base64.b64encode(a.astype('<f4').tobytes()).decode()}
    nets.append(N)
open(sys.argv[2],'w').write('''// Weights of the stroke finder (js/strokenet.js), written by tools/training/finder/exportapp.py.
// Trained on Tennis-MoCap (Pulgarin-Giraldo et al. 2017, CC BY-SA 3.0) seen from every
// direction, MvST (Asror et al., MIT) side and behind, and THETIS (Gourgari et al. 2013) front.
// Players kept out of training, for testing: Tennis-MoCap jarua, lvargas, jgacosta, mrios;
// MvST B, E, F, S; THETIS p10-p20 and p50-p55.
// Because it is derived from Tennis-MoCap, this file is licensed CC BY-SA 3.0.
export const MODEL = '''+json.dumps({'classes':CL,'nets':nets},separators=(',',':'))+';\n')
