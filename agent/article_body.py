"""Conservative public-article workflow markers; technical uncertainty is valid."""
import json
from pathlib import Path
import re
import unicodedata

POLICY = json.loads((Path(__file__).resolve().parent / 'contracts/article-body-policy.json').read_text(encoding='utf-8'))


def normalized(value):
    return re.sub('[\u200b-\u200d\ufeff]', '', unicodedata.normalize('NFKC', value).lower())


LABELS = {normalized(value) for value in POLICY['metadata_labels']}
PATTERNS = [re.compile(source, re.IGNORECASE) for source in POLICY['forbidden_patterns']]


def workflow_label(line):
    plain = re.sub(r'[*_`#>]', '', normalized(line)).strip()
    plain = re.sub(r'^(?:状态|整理状态|说明|status|note)\s*[:：]\s*', '', plain)
    plain = re.sub(r'[。.!！]$', '', plain).strip()
    if plain in LABELS:
        return True
    parts = [part.strip() for part in re.split(r'[，,、/·;；]+', plain) if part.strip()]
    return len(parts) > 1 and all(part in LABELS or re.fullmatch(r'v\d+', part) for part in parts) and any(part in LABELS for part in parts)


def has_workflow_content(markdown):
    plain = re.sub(r'[*_`]', '', normalized(markdown))
    return any(pattern.search(plain) for pattern in PATTERNS) or any(
        workflow_label(line) or re.match(r'^\s*#{1,6}\s+', line) and any(
            workflow_label(suffix) for suffix in re.findall(r'[（(]([^()（）]*)[）)]', line))
        for line in plain.splitlines())
