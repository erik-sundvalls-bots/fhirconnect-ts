import json,os,re,shutil,collections
W=__import__('os').environ.get('FC_WORK','/workspace/fhirconnect-work')+''
jobs={j['id']:j for j in json.load(open(W+'/oracle/jobs-dedup.json'))}
res={}
for i in list(range(3))+['-rerun']:
    for l in open((f'{W}/oracle/results-rerun.txt' if i=='-rerun' else f'{W}/oracle/results-shard{i}.txt'),errors='replace'):
        if l.startswith('RESULT\t'):
            _,jid,r=l.rstrip('\n').split('\t',2); res[jid]=r
G=W+'/golden'; shutil.rmtree(G,ignore_errors=True)
stat=collections.defaultdict(lambda:[0,0]); manifest=[]; errs=collections.Counter()
for jid,j in jobs.items():
    r=res.get(jid,'MISSING')
    key=(j['src'],j['ctxname'].split('__',1)[1][-60:],j['direction'])
    outp=os.path.join(j['outDir'],jid+'.out.json')
    if r.startswith('OK') and os.path.exists(outp):
        d=f"{G}/{j['src']}/{j['ctxname'].split('__',1)[1][-70:]}/{j['direction']}/{len(os.listdir(f'{G}/{j['src']}/{j['ctxname'].split('__',1)[1][-70:]}/{j['direction']}')) if os.path.isdir(f'{G}/{j['src']}/{j['ctxname'].split('__',1)[1][-70:]}/{j['direction']}') else 0:03d}"
        os.makedirs(d)
        shutil.copy(j['input'],d+'/input.json'); shutil.copy(outp,d+'/oracle-output.json')
        flat=os.path.join(j['outDir'],jid+'.flat.json')
        if os.path.exists(flat): shutil.copy(flat,d+'/oracle-output.flat.json')
        m=re.search(r'setupMs=(\d+) mapMicrosBest=(\d+)',r)
        meta=dict(id=jid,direction=j['direction'],inputKind=j['kind'],context=os.path.relpath(j['context'],W+'/repos'),modelsDir=os.path.relpath(j['modelsDir'],W),opt=os.path.relpath(j['opt'],W+'/repos'),input=os.path.relpath(j['input'],W+'/repos'),grammar=j['grammar'],mapMicros=int(m.group(2)) if m else None,setupMs=int(m.group(1)) if m else None,oracle='openFHIR core 3.1.0-SNAPSHOT develop@554a83b (in-process, JDK21, TZ=Europe/Ljubljana)')
        json.dump(meta,open(d+'/meta.json','w'),indent=1)
        manifest.append(dict(dir=os.path.relpath(d,W),**{k:meta[k] for k in('direction','context','input')}))
        stat[key][0]+=1
    else:
        stat[key][1]+=1; errs[(j['src'],re.sub(r'\d+','N',r)[:150])]+=1
json.dump(manifest,open(W+'/golden/manifest.json','w'),indent=1)
tot=collections.Counter()
for (s,c,d),(ok,bad) in sorted(stat.items()):
    tot[(s,d,'ok')]+=ok; tot[(s,d,'err')]+=bad
print(dict(tot)); print(len(manifest),'golden pairs')
open(W+'/golden/STATS.tsv','w').write('src\tcontext\tdirection\tok\terror\n'+''.join(f'{s}\t{c}\t{d}\t{o}\t{b}\n' for (s,c,d),(o,b) in sorted(stat.items())))
open(W+'/golden/ERRORS.tsv','w').write('src\tcount\terror\n'+''.join(f'{s}\t{n}\t{e}\n' for (s,e),n in errs.most_common()))
