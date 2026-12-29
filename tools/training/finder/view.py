# What the camera-angle model looks at.
import sys; sys.path.insert(0,__import__('os').path.dirname(__file__)); from mocap import *
VN=['behind','side','front']
def cls(yaw): d=abs((np.degrees(yaw)+180)%360-180); return 0 if d<45 else 2 if d>135 else 1
def feats(k):   # k: normalised T,17,3 (hips at 0, torso=1, y up), positions only (face points left out: the 3D data has no real face)
    g=lambda a:k[:,a,:2]; sh=g(5)-g(6); hp=g(11)-g(12); an=g(15)-g(16); wr=np.stack([g(9),g(10)],1); lean=g(5)+g(6)
    s=[sh[:,0],hp[:,0],an[:,0],lean[:,0],wr[:,0,0],wr[:,1,0],g(13)[:,0]-g(15)[:,0],g(14)[:,0]-g(16)[:,0],g(7)[:,0]-g(5)[:,0],g(8)[:,0]-g(6)[:,0]]
    o=[]
    for a in s: o+=list(np.percentile(a,[10,30,50,70,90]))
    v=np.diff(k[:,[9,10],:2],axis=0); o+=[np.abs(v[...,0]).mean(),np.abs(v[...,1]).mean(),np.percentile(v[:,1,0],98),np.percentile(v[:,1,0],2)]
    return np.array(o,np.float32)
