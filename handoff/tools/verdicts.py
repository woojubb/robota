import json,subprocess,sys,re
Q='''query($endCursor:String){search(query:"repo:woojubb/robota is:pr base:develop created:>=2026-12-25T04:30:00Z",type:ISSUE,first:50,after:$endCursor){pageInfo{hasNextPage endCursor} nodes{... on PullRequest{number title state mergedAt headRefOid headRefName comments(last:40){nodes{body}} reviews(last:10){nodes{body}}}}}}'''
out=subprocess.run(['gh','api','graphql','--paginate','-f','query='+Q],capture_output=True,text=True)
if out.returncode: print(out.stderr[:500]); sys.exit(1)
prs=[]
dec=json.JSONDecoder(); s=out.stdout; i=0
while i<len(s):
    while i<len(s) and s[i].isspace(): i+=1
    if i>=len(s): break
    o,j=dec.raw_decode(s,i); i=j
    prs+=o['data']['search']['nodes']
prs=[p for p in prs if p]
json.dump(prs,open(sys.argv[1],'w'))
from collections import Counter
print('pull requests',len(prs),dict(Counter(p['state'] for p in prs)))
bad=[]
for p in sorted(prs,key=lambda p:p['number']):
    texts=[c['body'] for c in p['comments']['nodes']]+[r['body'] for r in p['reviews']['nodes']]
    v=[t for t in texts if 'ACTIONABLE FINDINGS' in t]
    head=p['headRefOid']
    athead=[t for t in v if head[:7] in t]
    zero=[t for t in athead if re.search(r'ACTIONABLE FINDINGS:?\**\s*:?\s*\**\s*(0|none)\b',t,re.I)]
    if p['state']=='MERGED' and not zero:
        bad.append((p['number'],p['headRefName'],'verdicts',len(v),'at head',len(athead),[re.search(r'ACTIONABLE FINDINGS[^\n]{0,40}',t).group(0) for t in athead][:2]))
print('merged without a zero-findings verdict naming the merged head:',len(bad))
for b in bad: print(' ',b)
print('not merged:',[(p['number'],p['state'],p['headRefName']) for p in prs if p['state']!='MERGED'])
