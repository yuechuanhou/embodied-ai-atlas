"""Check an explicitly public Orbit commit using only its public Git objects.

Run from the trusted PR base checkout. No private envelope, evidence record,
candidate/session ID, D1 access, publisher credential or model call is required.
"""
import hashlib
import json
from pathlib import Path
import re
import subprocess

from agent.change_validation import require, validate_article_edit, validate_content_changes
from agent.revisions import CONTRACT_FILES, canonical_bytes, contract_digest

PREFIX = 'Atlas-Publication: '
FIELDS = {'schema_version', 'operation', 'base_commit', 'contract_digest',
          'article_id', 'path', 'before_sha256', 'after_sha256'}
NEW_FIELDS = {'schema_version', 'operation', 'base_commit', 'contract_digest', 'article_id', 'files'}


def receipt_changes(root, base, head, source, source_base, synchronized, files, new_path=None):
    """Bind every file to the original public receipt and any synchronized commit."""
    names = [f['path'] for f in files]
    require(set(git(root, 'diff', '--name-only', '-z', base, head).decode().split('\0')[:-1]) == set(names), 'Unexpected file changes')
    if synchronized:
        require(set(git(root, 'diff', '--name-only', '-z', source_base, source).decode().split('\0')[:-1]) == set(names), 'Original paths changed')
        for name in names:
            for earlier, later in ((source_base, base), (source, head)):
                require(git(root, 'ls-tree', earlier, '--', name) == git(root, 'ls-tree', later, '--', name), 'Synchronized file differs')
    changes = []
    for file in files:
        require(set(file) == {'path', 'before_sha256', 'after_sha256'}, 'Unexpected receipt file field')
        name = file['path']
        before = (root / name).read_bytes() if (root / name).exists() else None
        require((before is None) == (name == new_path), 'Only the new article may be created')
        require((hashlib.sha256(before).hexdigest() if before is not None else None) == file['before_sha256'], 'Before-image changed')
        require(git(root, 'ls-tree', head, '--', name).decode().startswith('100644 blob '), 'Expected regular content file')
        after = git(root, 'show', head + ':' + name)
        limit = 60_000 if name == new_path else (560_000 if name.endswith('.md') else 180_000)
        require(0 < len(after) <= limit and
                hashlib.sha256(after).hexdigest() == file['after_sha256'], 'After-image changed')
        changes.append({'path': name, 'before_sha256': file['before_sha256'], 'after_utf8': after.decode('utf-8')})
    return changes


def validate_reading_change(root, base, head, receipt, source, source_base, synchronized):
    article_id, files, operation = receipt['article_id'], receipt['files'], receipt['operation']
    manifest = json.loads((root / 'content/manifest.json').read_text(encoding='utf-8'))
    article = next((p for p in manifest['pages'] if p['id'] == article_id), None)
    require(article and re.fullmatch(r'[a-z0-9][a-z0-9_-]*\.md', article['file']), 'Canonical article mismatch')
    paths = ['content/architecture.json']
    if operation != 'reading_entries':
        paths.insert(0, 'content/' + article['file'])
    require(isinstance(files, list) and all(isinstance(f, dict) for f in files) and
            [f.get('path') for f in files] == paths, 'Unexpected reading change files')
    changes = receipt_changes(root, base, head, source, source_base, synchronized, files)
    return validate_content_changes(changes, root=root, target=(operation, article_id), require_reading=True)


def validate_new_article(root, base, head, receipt, source, source_base, synchronized):
    article_id, files = receipt['article_id'], receipt['files']
    require(isinstance(article_id, str) and re.fullmatch(r'[a-z][a-z0-9]*(?:-[a-z0-9]+)*', article_id) and
            len(article_id) <= 64 and article_id != 'home', 'Invalid new article identity')
    require(isinstance(files, list) and 3 <= len(files) <= 5 and
            all(isinstance(f, dict) and isinstance(f.get('path'), str) for f in files), 'Invalid new article file set')
    names = [f['path'] for f in files]
    markdown_path = 'content/' + article_id + '.md'
    allowed = {markdown_path, 'content/manifest.json', 'content/anchors.json', 'content/topics.json', 'content/architecture.json'}
    require(len(names) == len(set(names)) and set(names) <= allowed and
            {markdown_path, 'content/manifest.json', 'content/anchors.json'} <= set(names), 'Unexpected new article paths')
    changes = receipt_changes(root, base, head, source, source_base, synchronized, files, markdown_path)
    changed = {f['path']: f['after_utf8'] for f in changes}
    before = {name: json.loads((root / ('content/' + name + '.json')).read_text(encoding='utf-8'))
              for name in ('manifest', 'topics', 'anchors', 'architecture')}
    after = {name: json.loads(changed['content/' + name + '.json']) if 'content/' + name + '.json' in changed else value
             for name, value in before.items()}
    old, new = before['manifest'], after['manifest']
    require({k:v for k,v in old.items() if k != 'pages'} == {k:v for k,v in new.items() if k != 'pages'} and
            new['pages'][:-1] == old['pages'] and len(new['pages']) == len(old['pages']) + 1, 'Only one article registration may be appended')
    page = new['pages'][-1]
    require(set(page) == {'id','file','title','summary','section','primary_domain','tags','related','maturity','kind'} and
            page['id'] == article_id and page['file'] == article_id + '.md' and page['primary_domain'] == page['section'] and
            any(s['id'] == page['primary_domain'] and not s.get('auxiliary') for s in old['sections']) and
            page['related'] == [] and page['kind'] == 'concept' and page['maturity'] == '已整理', 'Invalid article registration')
    require(changed[markdown_path].startswith('# ' + page['title'] + '\n\n'), 'Article title mismatch')
    require(after['anchors'][:len(before['anchors'])] == before['anchors'] and len(after['anchors']) > len(before['anchors']), 'Existing anchors changed')
    for anchor in after['anchors'][len(before['anchors']):]:
        require(set(anchor) == {'article','heading','id','aliases'} and anchor['article'] == article_id and anchor['aliases'] == [], 'Foreign anchor change')
    old, new = before['topics'], after['topics']
    require({k:v for k,v in old.items() if k != 'relations'} == {k:v for k,v in new.items() if k != 'relations'} and
            new['relations'][:len(old['relations'])] == old['relations'] and len(new['relations']) <= len(old['relations']) + 4, 'Existing topics or relations changed')
    for edge in new['relations'][len(old['relations']):]:
        require(set(edge) == {'from','type','to','reason'} and edge['from'] == article_id and
                isinstance(edge['reason'], str) and 0 < len(edge['reason']) <= 500, 'Invalid new article relation')
    def containers(value):
        return ([t for s in value['lifecycle'] for t in s['topics']] +
                [s for l in value['loops'] for s in l['steps']] + value['contexts'])
    count = 0
    for old, new in zip(containers(before['architecture']), containers(after['architecture'])):
        refs, previous = new['articles'], old['articles']
        require(refs[:len(previous)] == previous and len(refs) <= len(previous) + 1, 'Existing navigation changed')
        for ref in refs[len(previous):]:
            require(set(ref) == {'article','reason'} and ref['article'] == article_id and
                    isinstance(ref['reason'], str) and 0 < len(ref['reason']) <= 500, 'Foreign navigation reference')
            count += 1
    require(count <= 6, 'Too many view references')
    # Shared gate additionally freezes every architecture definition, checks all
    # identities/links, and builds and renders the complete resulting website.
    return validate_content_changes(changes, root=root, target=('new_article', article_id))


def git(root, *args):
    result = subprocess.run(['git', *args], cwd=root, capture_output=True, check=True)
    require(len(result.stdout) <= 800_000, 'Git object too large')
    return result.stdout


def validate_publication(*, root, base, head):
    root = Path(root).resolve()
    require(all(re.fullmatch(r'[a-f0-9]{40}', value or '') for value in (base, head)), 'Invalid Git revision')
    require(git(root, 'rev-parse', 'HEAD').decode().strip() == base, 'Validator must run from the trusted base checkout')
    parents = git(root, 'show', '-s', '--format=%P', head).decode().split()
    synchronized = len(parents) == 2 and parents[1] == base
    require(parents == [base] or synchronized, 'Unexpected publication commit parents')
    source = parents[0] if synchronized else head
    if synchronized and git(root, 'rev-parse', '--is-shallow-repository').strip() == b'true':
        # The depth-two CI checkout contains the parents but not the original receipt's baseline.
        git(root, 'fetch', '--quiet', '--no-tags', '--unshallow', 'origin', base, head)
    source_parents = git(root, 'show', '-s', '--format=%P', source).decode().split()
    require(len(source_parents) == 1, 'Original public append must have one parent')
    source_base = source_parents[0]
    message = git(root, 'show', '-s', '--format=%B', source).decode('utf-8').strip()
    require(message.startswith('Atlas knowledge update\n\n' + PREFIX), 'Missing public publication receipt')
    encoded = message[len('Atlas knowledge update\n\n' + PREFIX):]
    receipt = json.loads(encoded)
    require(isinstance(receipt, dict) and type(receipt.get('schema_version')) is int and
            ((set(receipt) == FIELDS and receipt['schema_version'] == 1 and receipt['operation'] == 'extend_article') or
             (set(receipt) == FIELDS and receipt['schema_version'] == 3 and receipt['operation'] == 'correct_article') or
             (set(receipt) == NEW_FIELDS and receipt['schema_version'] == 2 and receipt['operation'] == 'new_article') or
             (set(receipt) == NEW_FIELDS and receipt['schema_version'] == 4 and
              receipt['operation'] in ('reading_entries', 'extend_article', 'correct_article'))), 'Unsupported public receipt')
    require(encoded.encode() == canonical_bytes(receipt), 'Receipt must be canonical')
    require(receipt['base_commit'] == source_base, 'Original receipt base changed')
    if synchronized:
        git(root, 'merge-base', '--is-ancestor', source_base, base)
        changed_rules = git(root, 'diff', '--name-only', '-z', source_base, base, '--', *CONTRACT_FILES).decode().split('\0')[:-1]
        require(set(changed_rules) <= {'agent/publication_gate.py'}, 'Content or editorial rules changed')
        old_rules = {name: hashlib.sha256(git(root, 'show', source_base + ':' + name)).hexdigest() for name in CONTRACT_FILES}
        require(receipt['contract_digest'] == hashlib.sha256(canonical_bytes(old_rules)).hexdigest(), 'Original contract changed')
    else:
        require(receipt['contract_digest'] == contract_digest(root), 'Base or contract changed')
    if receipt['operation'] == 'new_article':
        return validate_new_article(root, base, head, receipt, source, source_base, synchronized)
    if receipt['schema_version'] == 4:
        return validate_reading_change(root, base, head, receipt, source, source_base, synchronized)
    for key in ('before_sha256', 'after_sha256'):
        require(isinstance(receipt[key], str) and re.fullmatch(r'[a-f0-9]{64}', receipt[key]), 'Invalid content digest')
    name = receipt['path']
    require(isinstance(name, str) and re.fullmatch(r'content/[a-z0-9][a-z0-9_-]*\.md', name), 'Unsupported content path')
    manifest = json.loads((root / 'content/manifest.json').read_text())
    article = next((page for page in manifest['pages'] if page['id'] == receipt['article_id']), None)
    require(article and 'content/' + article['file'] == name, 'Canonical article mismatch')
    changed = git(root, 'diff', '--name-only', '-z', base, head).decode().split('\0')
    require(changed == [name, ''], 'Unexpected file changes')
    require(git(root, 'ls-tree', head, '--', name).decode().startswith('100644 blob '), 'Article must be a regular file')
    if synchronized:
        require(git(root, 'diff', '--name-only', '-z', source_base, source).decode().split('\0') == [name, ''], 'Original change touched other files')
        for earlier, later in ((source_base, base), (source, head)):
            require(git(root, 'ls-tree', earlier, '--', name) == git(root, 'ls-tree', later, '--', name), 'Synchronized article differs')
    before = (root / name).read_bytes()
    after = git(root, 'show', head + ':' + name)
    validate_article_edit(receipt['operation'], before, after)
    require(hashlib.sha256(before).hexdigest() == receipt['before_sha256'] and
            hashlib.sha256(after).hexdigest() == receipt['after_sha256'], 'Public content digest mismatch')
    return validate_content_changes([{'path': name, 'before_sha256': receipt['before_sha256'], 'after_utf8': after.decode('utf-8')}], root=root)


if __name__ == '__main__':
    import os
    try:
        validate_publication(root='.', base=os.environ.get('ATLAS_REVIEW_BASE'), head=os.environ.get('ATLAS_REVIEW_HEAD'))
        print('PASS: approved public diff passed structural, content, build and render checks.')
    except Exception:
        # Fixed diagnostics suffice; the public receipt never imports private data.
        raise SystemExit('FAIL: Orbit public change validation did not complete. Review the exact base/head diff.')
