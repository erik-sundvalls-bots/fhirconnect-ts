import json,os,statistics,collections,sys
sys.path.insert(0,os.path.dirname(__file__))
from semdiff import diff,DEFAULT_IGNORE
W=__import__('os').environ.get('FC_WORK','/workspace/fhirconnect-work')+''
jobs=json.load(open(W+'/bench/jobs-roundtrip.json'))
rows=[];by=collections.defaultdict(list)
IG=DEFAULT_IGNORE|{'archetype_details','feeder_audit','time','origin','start_time','end_time','territory','language','encoding'}
for j in jobs:
    p=f"{j['outDir']}/{j['id']}.out.json"
    if not os.path.exists(p): rows.append((j['id'],None)); continue
    d=diff(json.load(open(j['orig'])),json.load(open(p)),IG)
    ctx=j['context'].split('/')[-1]
    rows.append((j['id'],d)); by[(j['src'],ctx)].append(d['recall'])
ok=[r for r in rows if r[1]]
print('round-trips completed',len(ok),'of',len(rows))
print('mean leaf recall (orig composition leaves recovered after openEHR->FHIR->openEHR):',round(statistics.mean(r[1]['recall'] for r in ok),3),'median',round(statistics.median(r[1]['recall'] for r in ok),3))
print('mean precision:',round(statistics.mean(r[1]['precision'] for r in ok),3))
for k,v in sorted(by.items()): print(' ',k,'n=%d'%len(v),'mean recall %.3f'%statistics.mean(v))
json.dump([dict(id=i,**({k:v for k,v in d.items() if k not in('missing','extra')} if d else {'failed':True})) for i,d in rows],open(W+'/bench/roundtrip-baseline-openfhir.json','w'),indent=1)
