#!/usr/bin/python3
"""Compare original GitHub archives with committed MySQL receipts and article identities."""
import argparse
from collections import defaultdict
import hashlib
import json
import subprocess

from news_batch_pull import NAME, download, metadata, trusted


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--shadow', action='store_true')
    parser.add_argument('runs', nargs='+', type=int)
    args = parser.parse_args()
    schema = 'stock_news_batch_rehearsal' if args.shadow else 'stock'
    def sql(statement):
        result = subprocess.check_output(['docker', 'exec', 'mufengtongxue-stock-db-mysql-1', 'mysql',
            '--defaults-extra-file=/run/secrets/mysql-root-client', '-BN', schema, '-e', statement], text=True)
        return result.splitlines()
    expected = defaultdict(set)
    observations = 0
    artifacts = set()
    for run in args.runs:
        if not trusted(metadata(f'/runs/{run}')):
            raise ValueError('Unexpected workflow')
        data = metadata(f'/runs/{run}/artifacts?per_page=100')
        if data['total_count'] != len(data['artifacts']):
            raise ValueError('Incomplete run artifact listing')
        kinds = set()
        for item in data['artifacts']:
            match = NAME.fullmatch(item['name'])
            if not match:
                continue
            kind = match[1]
            kinds.add(kind)
            source = 'sina' if kind == 'sina' else 'bloomberg'
            raw = download(item['id'], item['digest'], source)
            keys = {hashlib.sha256(article['id'].encode()).hexdigest() for article in json.loads(raw)['items']}
            digest = hashlib.sha256('\n'.join(sorted(keys)).encode()).hexdigest()
            expected[source].update(keys)
            observations += len(keys)
            artifact = int(item['id'])
            rows = sql(f'SELECT run_id,source,item_count,keys_hash,digest FROM t_news_batch_receipt WHERE artifact_id={artifact}')
            assert rows == ['\t'.join(map(str, [run, source, len(keys), digest, item['digest'][7:]]))], artifact
            artifacts.add(artifact)
        if kinds != {'sina','bloomberg','translation'}:
            raise ValueError(f'Acceptance run {run} lacks one of the three expected archives')
    for source, keys in expected.items():
        quoted = ','.join("'" + key + "'" for key in keys)
        rows = sql(f"SELECT dedupe_key,COUNT(*) FROM t_news_item WHERE source='{source}' AND dedupe_key IN ({quoted}) GROUP BY dedupe_key")
        assert {line.split('\t')[0] for line in rows} == keys
        assert all(line.endswith('\t1') for line in rows)
    print(json.dumps({'schema':schema, 'runs':args.runs, 'receipts':len(artifacts),
          'articleOccurrences':observations, 'uniqueArticles':{s:len(v) for s,v in expected.items()},
          'missing':0, 'duplicates':0}))

if __name__ == '__main__':
    main()
