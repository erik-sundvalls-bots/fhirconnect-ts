# Build openEHR->FHIR->openEHR round-trip jobs for openFHIR itself (baseline fidelity)
import json,glob,os
W=__import__('os').environ.get('FC_WORK','/workspace/fhirconnect-work')+''
jobs={j['id']:j for j in json.load(open(W+'/oracle/jobs-dedup.json'))}
out=[]
for m in json.load(open(W+'/golden/manifest.json')):
    if m['direction']!='tofhir': continue
    meta=json.load(open(W+'/'+m['dir']+'/meta.json')); j=jobs[meta['id']]
    if j['kind']!='canonical': continue
    out.append(dict(id='rt__'+j['id'],direction='toopenehr',kind='fhir',context=j['context'],modelsDir=j['modelsDir'],opt=j['opt'],
       input=W+'/'+m['dir']+'/oracle-output.json',outDir=W+'/bench/rt-out',orig=j['input'],src=j['src']))
json.dump(out,open(W+'/bench/jobs-roundtrip.json','w'),indent=1); print(len(out))
