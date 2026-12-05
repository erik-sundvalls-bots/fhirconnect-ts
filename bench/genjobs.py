import os,re,json,glob,sys
W=__import__('os').environ.get('FC_WORK','/workspace/fhirconnect-work')+''
R=W+'/repos'
LIB=R+'/FHIRconnect-mapping-lib'
CORE=R+'/openfhir/core/src/test/resources'
inv=json.load(open(W+'/inventory.json'))
def classify(p):
    try: s=open(p,encoding='utf-8').read()
    except: return None
    if len(s)>3_000_000: return None
    # strip // comments? (openfhir kds fixtures carry them) -> try plain json first
    try: d=json.loads(s)
    except Exception:
        try: d=json.loads(re.sub(r'(?m)^\s*//.*$','',s))
        except Exception: return None
    if isinstance(d,dict):
        if 'resourceType' in d: return 'fhir'
        if d.get('_type')=='COMPOSITION': return 'canonical'
        if any('/' in k for k in d) : return 'flat'
    return None
jobs=[]; skipped=[]
os.makedirs(W+'/stage',exist_ok=True)
def stage_models(tag,ctxpath):
    # staging dir with model/ + projects/ symlinks (same shape as openfhir kds/core)
    if tag=='lib':
        d=W+'/stage/lib'
        if not os.path.exists(d):
            os.makedirs(d); os.symlink(LIB+'/model',d+'/model'); os.symlink(LIB+'/projects',d+'/projects')
        return d
    m=re.match(r'(.*/kds/core)/',ctxpath)
    if m: return m.group(1)
    m=re.match(r'(.*/ips_slotcontext)/',ctxpath)
    if m: return m.group(1)
    return os.path.dirname(ctxpath)
def testdir_for(c):
    if c['src']=='lib':
        p=c['path']
        if '/KDS/' in p:
            mod=p.split('/KDS/')[1].split('/')[0]
            return [LIB+'/projects/org.highmed/KDS/resources/examples/'+{'fall':'fall','person_pseudo':'person'}.get(mod,mod)]
        if '/IPS/' in p: return [LIB+'/projects/org.openehr/IPS/resources/examples/ips']
        if '/lab/' in p: return [LIB+'/projects/org.openehr/EEHRxF/lab/resources/examples/lab']
        return []
    p=c['path']
    m=re.match(r'.*/kds/core/projects/org.highmed/KDS/([^/]+)/',p)
    if m:
        mod=m.group(1); mod={'person_pseudo':'person'}.get(mod,mod)
        return [CORE+'/kds/'+mod]
    if '/ips_slotcontext/' in p: return [CORE+'/ips']
    return [os.path.dirname(c['opts'][0])] if c['opts'] else []
for c in inv['contexts']:
    if not c['opts']: skipped.append((c['path'],'no matching OPT (sub-context / structure-only)')); continue
    # choose OPT closest in path
    opt=c['opts'][0]
    if len(c['opts'])>1:
        prefs=[o for o in c['opts'] if ('/templates/' in o and c['src']=='lib') or c['src']=='core' and CORE in o]
        # prefer same-source
        same=[o for o in c['opts'] if (LIB in o)==(c['src']=='lib')]
        opt=(same or c['opts'])[0]
        if c['src']=='lib':
            t=[o for o in same if '/templates/' in o]; opt=(t or same)[0]
    tag=c['src']
    name=re.sub(r'[^A-Za-z0-9]+','_',os.path.relpath(c['path'],R if tag=='core' else LIB)).strip('_')
    name=(tag+'__'+name)[:110]
    td=testdir_for(c)
    ins=[]
    for d in td:
        for p in sorted(glob.glob(d+'/**/*.json',recursive=True)):
            if '/toFHIR/output/' in p: kind0='fhir'
            k=classify(p)
            if k: ins.append((p,k))
    for p,k in ins:
        base=os.path.basename(p)[:-5]
        sub=os.path.relpath(os.path.dirname(p),td[0]).replace('/','_') if td else ''
        jid=f'{name}__{sub}__{base}'.replace('.','_')[:200]
        direction='toopenehr' if k=='fhir' else 'tofhir'
        jobs.append(dict(id=jid,direction=direction,kind=k,context=c['path'],modelsDir=stage_models(tag,c['path']),opt=opt,input=p,outDir=W+'/oracle/out/'+tag+'/'+name,grammar=c['grammar'],src=tag,ctxname=name))
json.dump(jobs,open(W+'/oracle/jobs-all.json','w'),indent=1)
json.dump(skipped,open(W+'/oracle/contexts-skipped.json','w'),indent=1)
from collections import Counter
print(len(jobs),'jobs',Counter((j['src'],j['direction']) for j in jobs)); print(len(skipped),'contexts skipped')
print(Counter(j['ctxname'] for j in jobs).most_common(60))
