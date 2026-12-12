import json,sys
for f in sys.argv[1:]:
    rows=[json.loads(l) for l in open(f)]
    reads=[r for r in rows if r['ev']=='read']; pr=[r for r in rows if r['ev']=='probe']
    def stats(w):
        ms=sorted(r['ms'] for r in reads if r['who']==w)
        if not ms: return 'none'
        over=sum(1 for m in ms if m>10000)
        return f"n={len(ms)} p50={ms[len(ms)//2]/1000:.1f}s max={ms[-1]/1000:.1f}s over10s={over}"
    mx=max(p['mine_scripts'] for p in pr); hist={}
    for p in pr: hist[p['mine_scripts']]=hist.get(p['mine_scripts'],0)+1
    loads=[p['load1'] for p in pr]
    fb=sum(1 for r in reads if r.get('fallback'))
    print(f"{f.split('/')[-1]}: load1 {min(loads):.0f}-{max(loads):.0f}; scripts-in-flight max={mx} hist={dict(sorted(hist.items()))}; page {stats('page')}; dock {stats('dock')}; watch {stats('watch')}; fallback-readings={fb}")
