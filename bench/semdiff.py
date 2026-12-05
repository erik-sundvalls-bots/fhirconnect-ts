#!/usr/bin/env python3
"""Semantic JSON diff for fhirconnect benchmarking (v0).
Normalisations: drop generated ids (uuid-like strings, `id`, `fullUrl`, `uid`, `#uuid` refs), drop null/empty,
canonical key order, arrays compared as multisets (order-insensitive) unless --ordered.
Reports: leaf-path multiset recall/precision/F1 and a list of missing/extra leaves.
Usage: semdiff.py expected.json actual.json [--ordered] [--ignore key,key]
"""
import json,re,sys,collections
UUID=re.compile(r'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}')
DEFAULT_IGNORE={'id','fullUrl','uid','_type','meta','text'}
def norm_scalar(v):
    if isinstance(v,str):
        v=UUID.sub('<uuid>',v)
        if re.fullmatch(r'-?\d+(\.\d+)?',v): pass
        return v
    if isinstance(v,float) and v==int(v): return int(v)
    return v
def leaves(o,path='',ignore=DEFAULT_IGNORE,ordered=False):
    out=collections.Counter()
    if isinstance(o,dict):
        for k,v in o.items():
            if k in ignore or v in (None,'',[],{}): continue
            out+=leaves(v,path+'/'+k,ignore,ordered)
    elif isinstance(o,list):
        for i,v in enumerate(o): out+=leaves(v,path+(f'[{i}]' if ordered else '[]'),ignore,ordered)
    else:
        out[(path,norm_scalar(o))]+=1
    return out
def diff(exp,act,ignore=DEFAULT_IGNORE,ordered=False):
    e,a=leaves(exp,'',ignore,ordered),leaves(act,'',ignore,ordered)
    common=sum((e&a).values()); ne,na=sum(e.values()),sum(a.values())
    rec=common/ne if ne else 1.0; pre=common/na if na else 1.0
    f1=2*rec*pre/(rec+pre) if rec+pre else 0.0
    return dict(expected_leaves=ne,actual_leaves=na,common=common,recall=round(rec,4),precision=round(pre,4),f1=round(f1,4),
                missing=[list(k)+[n] for k,n in (e-a).items()][:50],extra=[list(k)+[n] for k,n in (a-e).items()][:50])
if __name__=='__main__':
    a=sys.argv[1:]; ordered='--ordered' in a; ig=set(DEFAULT_IGNORE)
    if '--ignore' in a: ig|=set(a[a.index('--ignore')+1].split(','))
    r=diff(json.load(open(a[0])),json.load(open(a[1])),ig,ordered)
    print(json.dumps(r,indent=1,ensure_ascii=False))
