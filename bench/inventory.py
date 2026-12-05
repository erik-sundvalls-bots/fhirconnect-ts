import os,re,json,glob,yaml,sys
W=__import__('os').environ.get('FC_WORK','/workspace/fhirconnect-work')+'/repos'
LIB=W+'/FHIRconnect-mapping-lib'
CORE=W+'/openfhir/core/src/test/resources'
def opt_id(p):
    s=open(p,encoding='utf-8',errors='replace').read(20000)
    m=re.search(r'<template_id>\s*<value>([^<]+)</value>',s)
    return m.group(1).strip() if m else None
opts={}
for root in (LIB,CORE,W+'/openfhir/tests'):
    for p in glob.glob(root+'/**/*.opt',recursive=True):
        opts.setdefault(opt_id(p),[]).append(p)
contexts=[]
for root,tag in ((LIB,'lib'),(CORE,'core')):
    for p in glob.glob(root+'/**/*.y*ml',recursive=True):
        if not re.search(r'context\.ya?ml$',p) and not re.search(r'context',os.path.basename(p)): continue
        try: d=yaml.safe_load(open(p,encoding='utf-8'))
        except Exception as e: continue
        if not isinstance(d,dict) or d.get('type')!='context': continue
        tid=d['context'].get('template',{}).get('id') if isinstance(d.get('context'),dict) else None
        contexts.append(dict(src=tag,path=p,grammar=d.get('grammar'),template=tid,fhir=(d.get('spec') or {}).get('version'),opts=opts.get(tid,[]),
          archetypes=len(d['context'].get('archetypes') or []),extensions=len(d['context'].get('extensions') or [])))
json.dump(dict(contexts=contexts,opts={k:v for k,v in opts.items()}),open('inventory.json','w'),indent=1)
print(len(contexts),'contexts;',sum(1 for c in contexts if c['opts']),'with matching OPT')
for c in contexts:
    print(c['src'],c['grammar'],c['fhir'],c['template'],'OPT' if c['opts'] else 'NO-OPT',os.path.relpath(c['path'],W))
