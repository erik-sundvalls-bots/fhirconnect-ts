import json,glob,yaml,collections,sys,os,re
import jsonschema
W=__import__('os').environ.get('FC_WORK','/workspace/fhirconnect-work')+'/repos'
S=W+'/FHIRconnect-spec/modules/ROOT/attachments/'
ctx=json.load(open(S+'contextual-mapping.schema.json')); mod=json.load(open(S+'model-mapping.schema.json'))
print('schema drafts:',ctx.get('$schema'),mod.get('$schema'))
def run(root,tag):
    c=collections.Counter(); bad=collections.defaultdict(list); types=collections.Counter()
    for p in sorted(glob.glob(root+'/**/*.y*ml',recursive=True)):
        if '/.git/' in p or '/resources/fhir/' in p or '/resources/examples/' in p: continue
        try: d=yaml.safe_load(open(p,encoding='utf-8'))
        except Exception as e: c['yaml-parse-error']+=1; bad['yaml-parse-error'].append(p); continue
        if not isinstance(d,dict) or 'grammar' not in d: continue
        t=d.get('type'); types[(d.get('grammar'),t)]+=1
        sch=ctx if t=='context' else mod
        if t not in ('context','model','extension','operational'): c['unknown-type']+=1; continue
        v=jsonschema.Draft7Validator(sch)
        errs=sorted(v.iter_errors(d),key=lambda e:list(e.path))
        if errs:
            c['invalid']+=1
            for e in errs[:3]: bad[re.sub(r"'[^']*'","'X'",e.message)[:110]].append(os.path.relpath(p,root))
        else: c['valid']+=1
    print('==',tag,dict(c)); print(' types',dict(types))
    for k,v in sorted(bad.items(),key=lambda kv:-len(kv[1]))[:12]: print('  ',len(v),k)
    return dict(counts=dict(c),top=[(k,len(v),v[:3]) for k,v in sorted(bad.items(),key=lambda kv:-len(kv[1]))[:20]])
out={}
out['mapping-lib@main']=run(W+'/FHIRconnect-mapping-lib','mapping-lib main')
out['openfhir-core-test-kds']=run(W+'/openfhir/core/src/test/resources/kds/core','openFHIR vendored kds/core')
out['openfhir-core-all-v1']=run(W+'/openfhir/core/src/test/resources','openFHIR all test mappings')
json.dump(out,open('schema-validation.json','w'),indent=1)
