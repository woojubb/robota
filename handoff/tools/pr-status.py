#!/usr/bin/env python3
"""One reader of pull request state for every session, so that eight sessions do not each poll GitHub.

Every INTERVAL seconds it asks GitHub ONCE for all open pull requests of woojubb/robota (number, branch, head,
mergeable state, the rollup of the checks of the head commit) and writes pr-status.json beside this file,
replacing it atomically. A session reads that file instead of calling `gh pr checks`, `gh pr view` or
`gh pr list`, and calls `gh` only to act (open, comment, merge) or to look at ONE failed pull request.

Run it from inside the repository checkout (the gh wrapper needs that):  python3 pr-status.py
"""
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import time

INTERVAL = 120
OUT = pathlib.Path(__file__).with_name('pr-status.json')
QUERY = """
query($cursor: String) {
  repository(owner: "woojubb", name: "robota") {
    pullRequests(states: OPEN, first: 100, after: $cursor, orderBy: {field: CREATED_AT, direction: ASC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title headRefName headRefOid baseRefName isDraft mergeable mergeStateStatus updatedAt
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      }
    }
  }
  rateLimit { remaining resetAt cost }
}
"""


def ask(cursor):
    args = ['gh', 'api', 'graphql', '-f', 'query=' + QUERY]
    if cursor:
        args += ['-f', 'cursor=' + cursor]
    done = subprocess.run(args, capture_output=True, text=True, timeout=90)
    if done.returncode:
        raise RuntimeError((done.stderr or done.stdout).strip().splitlines()[-1][:200] if (done.stderr or done.stdout).strip() else 'gh failed')
    return json.loads(done.stdout)['data']


def once():
    pulls, cursor, limit = {}, None, None
    while True:
        data = ask(cursor)
        limit = data['rateLimit']
        page = data['repository']['pullRequests']
        for node in page['nodes']:
            commits = node['commits']['nodes']
            rollup = (commits[0]['commit']['statusCheckRollup'] or {}).get('state') if commits else None
            pulls[str(node['number'])] = {
                'title': node['title'],
                'branch': node['headRefName'],
                'head': node['headRefOid'],
                'base': node['baseRefName'],
                'draft': node['isDraft'],
                'mergeable': node['mergeable'],
                'mergeState': node['mergeStateStatus'],
                'checks': rollup,
                'updatedAt': node['updatedAt'],
            }
        if not page['pageInfo']['hasNextPage']:
            break
        cursor = page['pageInfo']['endCursor']
    return pulls, limit


def write(document):
    handle, temporary = tempfile.mkstemp(prefix='.pr-status-', dir=OUT.parent)
    with os.fdopen(handle, 'w') as out:
        json.dump(document, out, indent=1)
    os.replace(temporary, OUT)


def main():
    last = {}
    while True:
        stamp = time.strftime('%Y-%m-%dT%H:%M:%S%z')
        try:
            pulls, limit = once()
            last = pulls
            write({'readAt': stamp, 'ok': True, 'graphqlRemaining': limit['remaining'], 'graphqlResetAt': limit['resetAt'], 'open': len(pulls), 'pulls': pulls})
            ready = sum(1 for p in pulls.values() if p['checks'] == 'SUCCESS' and p['mergeState'] == 'CLEAN')
            failed = sum(1 for p in pulls.values() if p['checks'] in ('FAILURE', 'ERROR'))
            print(f"{stamp} open {len(pulls)} ready {ready} failed {failed} graphql left {limit['remaining']}", flush=True)
        except Exception as error:  # the file keeps the last good reading and says that it is stale
            write({'readAt': stamp, 'ok': False, 'error': str(error)[:200], 'open': len(last), 'pulls': last})
            print(f'{stamp} NOT READ: {str(error)[:160]}', flush=True)
        time.sleep(INTERVAL)


if __name__ == '__main__':
    sys.exit(main())
