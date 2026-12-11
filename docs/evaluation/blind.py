"""Build a reviewer CSV and a separate organizer-only decoding key."""
import csv
import json
import random
import sys
from pathlib import Path

if len(sys.argv) != 4:
    sys.exit('Usage: python3 blind.py OLD.json NEW.json NEW_RUN_DIRECTORY')
with Path(__file__).with_name('drafts.tsv').open(encoding='utf-8') as f:
    drafts = list(csv.DictReader(f, delimiter='\t'))
ids = {d['id'] for d in drafts}
outputs = [json.loads(Path(p).read_text(encoding='utf-8')) for p in sys.argv[1:3]]
if len(ids) != 30 or len(drafts) != 30 or any(not isinstance(o, dict) or set(o) != ids or
        not all(isinstance(v, str) and v.strip() for v in o.values()) for o in outputs):
    sys.exit('Need one nonempty result per draft ID per version.')
rng = random.SystemRandom()
rng.shuffle(drafts)
sides = [0, 1] * 15
rng.shuffle(sides)
run = Path(sys.argv[3]); run.mkdir(parents=True, exist_ok=False)
with (run/'review.csv').open('x', newline='', encoding='utf-8') as r, (run/'private-key.csv').open('x', newline='') as k:
    review, key = csv.writer(r), csv.writer(k)
    review.writerow(['id','draft','must_keep','A','B','A_fidelity','B_fidelity','invented_details','prefer_A_B_tie','reason'])
    key.writerow(['id','A_version','B_version'])
    for draft, a in zip(drafts, sides):
        i = draft['id']
        review.writerow([i, draft['draft'], draft['must_keep'], outputs[a][i], outputs[1-a][i], '', '', '', '', ''])
        key.writerow([i, ('v2','candidate')[a], ('v2','candidate')[1-a]])
