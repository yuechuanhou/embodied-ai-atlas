"""Synthetic Git-based regression for the public publication gate."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
import sys
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from agent.publication_gate import validate_publication
from agent.revisions import canonical_bytes, contract_digest, copy_contract_files

ROOT = Path(__file__).resolve().parent.parent


class PublicPublicationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        for name in ('content', 'assets', 'scripts'):
            shutil.copytree(ROOT / name, self.root / name, ignore=shutil.ignore_patterns('__pycache__'))
        shutil.copy(ROOT / 'build.py', self.root)
        copy_contract_files(ROOT, self.root)
        self.git('init', '-q')
        self.git('config', 'user.name', 'Synthetic fixture')
        self.git('config', 'user.email', 'fixture@example.test')
        self.git('add', '.')
        self.git('commit', '-qm', 'Synthetic base')
        self.base = self.git('rev-parse', 'HEAD').strip()
        manifest = json.loads((self.root / 'content/manifest.json').read_text())
        self.article = next(p for p in manifest['pages'] if p['id'] == 'sensors-and-estimation')
        self.path = 'content/' + self.article['file']
        self.before = (self.root / self.path).read_text()

    def git(self, *args):
        return subprocess.run(['git', *args], cwd=self.root, capture_output=True, text=True, check=True).stdout

    def commit(self, *, after=None, change=None, extra=False):
        after = after if after is not None else self.before + '\n## Synthetic public appendix\n\nA bounded synthetic observation.\n'
        receipt = {'schema_version': 1, 'operation': 'extend_article', 'base_commit': self.base,
                   'contract_digest': contract_digest(self.root), 'article_id': self.article['id'], 'path': self.path,
                   'before_sha256': hashlib.sha256(self.before.encode()).hexdigest(),
                   'after_sha256': hashlib.sha256(after.encode()).hexdigest(), **(change or {})}
        (self.root / self.path).write_text(after)
        if extra:
            with (self.root / 'content/topics.json').open('a') as stream:
                stream.write('\n')
        self.git('add', '.')
        self.git('commit', '-qm', 'Atlas knowledge update\n\nAtlas-Publication: ' + canonical_bytes(receipt).decode())
        head = self.git('rev-parse', 'HEAD').strip()
        self.git('checkout', '-q', '--detach', self.base)
        return head

    def test_exact_public_append_reuses_content_build_and_render_checks(self):
        result = validate_publication(root=self.root, base=self.base, head=self.commit())
        manifest = json.loads((self.root / 'content/manifest.json').read_text())
        topics = json.loads((self.root / 'content/topics.json').read_text())
        self.assertEqual(result['articles'], len(manifest['pages']))
        self.assertGreaterEqual(result['topics'], len(topics['topics']))

    def test_bounded_paragraph_correction_receipt(self):
        line = next(s for s in self.before.splitlines() if s.startswith('Encoder '))
        head = self.commit(after=self.before.replace(line, 'A narrower synthetic claim.'), change={'schema_version': 3, 'operation': 'correct_article'})
        self.assertGreater(validate_publication(root=self.root, base=self.base, head=head)['articles'], 0)

    def test_correction_rejects_structure_changes(self):
        head = self.commit(after=self.before.replace('## Encoder', '## Different'), change={'schema_version': 3, 'operation': 'correct_article'})
        with self.assertRaises(ValueError):
            validate_publication(root=self.root, base=self.base, head=head)

    def commit_new_article(self, mutate=None):
        files = {name: json.loads((self.root / ('content/' + name + '.json')).read_text(encoding='utf-8'))
                 for name in ('manifest','topics','anchors','architecture')}
        article_id = 'synthetic-independent-mechanism'
        domain = self.article['primary_domain']
        files['manifest']['pages'].append({'id':article_id,'file':article_id+'.md','title':'Synthetic independent mechanism',
            'summary':'A bounded independent mechanism.','section':domain,'primary_domain':domain,'tags':[],
            'related':[],'maturity':'已整理','kind':'concept'})
        files['anchors'].append({'article':article_id,'heading':'Synthetic mechanism','id':'topic-section-1','aliases':[]})
        files['topics']['relations'].append({'from':article_id,'type':'related','to':self.article['id'],'reason':'Uses a measurement interface.'})
        files['architecture']['loops'][0]['steps'][0]['articles'].append({'article':article_id,'reason':'Provides observations.'})
        if mutate:
            mutate(files)
        changes = {'content/'+article_id+'.md':'# Synthetic independent mechanism\n\n## Synthetic mechanism\n\nA bounded independent observation and its limits.\n',
                   **{'content/'+name+'.json':json.dumps(value,ensure_ascii=False,indent=2)+'\n' for name,value in files.items()}}
        return self.commit_files(2, 'new_article', article_id, changes)

    def commit_files(self, version, operation, article_id, changes, mutate_receipt=None):
        receipt = {'schema_version': version, 'operation': operation, 'base_commit': self.base,
                   'contract_digest': contract_digest(self.root), 'article_id': article_id, 'files': []}
        for name, body in changes.items():
            target = self.root / name
            receipt['files'].append({'path':name,'before_sha256':hashlib.sha256(target.read_bytes()).hexdigest() if target.exists() else None,
                                     'after_sha256':hashlib.sha256(body.encode()).hexdigest()})
            target.write_text(body,encoding='utf-8',newline='\n')
        if mutate_receipt:
            mutate_receipt(receipt)
        self.git('add','.')
        self.git('commit','-qm','Atlas knowledge update\n\nAtlas-Publication: '+canonical_bytes(receipt).decode())
        head = self.git('rev-parse','HEAD').strip()
        self.git('checkout','-q','--detach',self.base)
        return head

    def commit_reading(self, operation='reading_entries', *, body=None, mutate=None, mutate_receipt=None):
        name = 'content/architecture.json'
        arch = json.loads((self.root / name).read_text(encoding='utf-8'))
        domain = next(d for d in arch['reading_domains'] if d['id'] == 'ai')
        domain['entries'].append({'article': self.article['id'], 'reason': domain['summary']})
        if mutate:
            mutate(arch)
        changes = {} if body is None else {self.path: body}
        changes[name] = json.dumps(arch, ensure_ascii=False, indent=2) + '\n'
        return self.commit_files(4, operation, self.article['id'], changes, mutate_receipt)

    def test_reading_receipts_cover_pure_mapping_append_and_correction(self):
        line = next(s for s in self.before.splitlines() if s.startswith('Encoder '))
        for operation, body in [
            ('reading_entries', None),
            ('extend_article', self.before + '\n## Synthetic extension\n\nA verified increment.\n'),
            ('correct_article', self.before.replace(line, 'A narrower synthetic claim.')),
        ]:
            with self.subTest(operation=operation):
                head = self.commit_reading(operation, body=body)
                self.assertGreater(validate_publication(root=self.root, base=self.base, head=head)['articles'], 0)

    def test_reading_receipt_rejects_rewrites_extraneous_files_and_false_bindings(self):
        for name, options in [
            ('hidden markdown', {'body': self.before + '\nExtra text.\n'}),
            ('wrong operation', {'operation': 'correct_article', 'body': self.before + '\nAppended.\n'}),
            ('non-append', {'operation': 'extend_article', 'body': 'Prefixed\n' + self.before}),
            ('changed view', {'mutate': lambda a: a['contexts'][0]['articles'].append(self.article['id'])}),
            ('hidden private data', {'mutate_receipt': lambda r: r['files'][0].update(notes='private')}),
            ('changed digest', {'mutate_receipt': lambda r: r['files'][0].update(after_sha256='0' * 64)}),
            ('wrong target', {'mutate_receipt': lambda r: r.update(article_id='data-pipeline')}),
        ]:
            with self.subTest(name=name):
                head = self.commit_reading(**options)
                with self.assertRaises(ValueError):
                    validate_publication(root=self.root, base=self.base, head=head)

    def test_synchronized_reading_change_is_exact(self):
        head = self.commit_reading()
        self.git('commit', '--allow-empty', '-qm', 'Independent engineering change')
        base = self.git('rev-parse', 'HEAD').strip()
        self.git('checkout', '-q', '--detach', head)
        self.git('merge', '--no-ff', '-qm', 'Synchronize current main', base)
        synced = self.git('rev-parse', 'HEAD').strip()
        self.git('checkout', '-q', '--detach', base)
        self.assertGreater(validate_publication(root=self.root, base=base, head=synced)['articles'], 0)

    def test_new_article_can_add_its_own_whole_article_links_only(self):
        def add_links(files, target):
            for domain in files['architecture']['reading_domains'][:2]:
                domain['entries'].append({'article': target, 'reason': domain['summary']})
        head = self.commit_new_article(lambda files: add_links(files, 'synthetic-independent-mechanism'))
        self.assertGreater(validate_publication(root=self.root, base=self.base, head=head)['articles'], 0)
        head = self.commit_new_article(lambda files: add_links(files, 'data-taxonomy'))
        with self.assertRaises(ValueError):
            validate_publication(root=self.root, base=self.base, head=head)

    def test_new_article_receipt_builds_all_registrations_as_one_change(self):
        old_count = len(json.loads((self.root/'content/manifest.json').read_text())['pages'])
        result = validate_publication(root=self.root,base=self.base,head=self.commit_new_article())
        self.assertEqual(result['articles'],old_count+1)

    def test_new_article_cannot_rewrite_existing_metadata_or_extend_an_unrelated_view(self):
        def change_domain(f):
            f['manifest']['sections'][0]['name'] = 'Unauthorized taxonomy'
        def move_topic(f):
            f['topics']['topics'][0]['article'] = 'synthetic-independent-mechanism'
        def unrelated_ref(f):
            f['architecture']['lifecycle'][0]['topics'][0]['articles'].append('sensors-and-estimation')
        def overwrite_page(f):
            f['manifest']['pages'][0]['title'] = 'Unapproved title'
        for mutate in (change_domain,move_topic,unrelated_ref,overwrite_page):
            with self.subTest(mutation=mutate.__name__):
                with self.assertRaises(ValueError):
                    validate_publication(root=self.root,base=self.base,head=self.commit_new_article(mutate))

    def test_new_article_synchronization_preserves_the_exact_multifile_change(self):
        head = self.commit_new_article()
        self.git('commit','--allow-empty','-qm','Independent engineering change')
        base = self.git('rev-parse','HEAD').strip()
        self.git('checkout','-q','--detach',head)
        self.git('merge','--no-ff','-qm','Synchronize current main',base)
        synced = self.git('rev-parse','HEAD').strip()
        self.git('checkout','-q','--detach',base)
        self.assertGreater(validate_publication(root=self.root,base=base,head=synced)['articles'],0)

    def test_sync_keeps_original_receipt_and_validates_the_current_tree(self):
        head = self.commit()
        self.git('commit', '--allow-empty', '-qm', 'Website maintenance')
        updated = self.git('rev-parse', 'HEAD').strip()
        self.git('checkout', '-q', '--detach', head)
        self.git('merge', '--no-ff', '-qm', 'Sync latest main', updated)
        synced = self.git('rev-parse', 'HEAD').strip()
        self.git('checkout', '-q', '--detach', updated)
        self.assertGreater(validate_publication(root=self.root, base=updated, head=synced)['articles'], 0)
        self.git('checkout', '-q', '--detach', synced)
        with (self.root / self.path).open('a') as stream:
            stream.write('Unreviewed material')
        self.git('commit', '-qam', 'tampered', '--amend')
        tampered = self.git('rev-parse', 'HEAD').strip()
        self.git('checkout', '-q', '--detach', updated)
        with self.assertRaises(ValueError):
            validate_publication(root=self.root, base=updated, head=tampered)

    def test_extra_private_fields_or_wrong_contract_are_rejected(self):
        for change in ({'candidate_id': 'private-id'}, {'contract_digest': '0' * 64}, {'after_sha256': '0' * 64}, {'operation': 'delete_article'}):
            with self.subTest(change=change):
                head = self.commit(change=change)
                with self.assertRaises(ValueError):
                    validate_publication(root=self.root, base=self.base, head=head)

    def test_public_git_after_image_cannot_introduce_workflow_text(self):
        head = self.commit(after=self.before + '\n## 参数（私人草稿，未经验证）\n\n某个知识结论。\n')
        with self.assertRaisesRegex(ValueError, 'drafting or publication workflow'):
            validate_publication(root=self.root, base=self.base, head=head)

    def test_original_content_rewrite_and_extra_file_are_rejected(self):
        for options in ({'after': 'Synthetic rewrite\n' + self.before}, {'extra': True}):
            with self.subTest(options=list(options)):
                with self.assertRaises(ValueError):
                    validate_publication(root=self.root, base=self.base, head=self.commit(**options))

    def test_untrusted_checkout_or_non_single_commit_cannot_supply_validator_code(self):
        head = self.commit()
        self.git('checkout', '-q', head)
        with self.assertRaises(ValueError):
            validate_publication(root=self.root, base=self.base, head=head)
        self.git('commit', '--allow-empty', '-qm', 'Unreviewed additional commit')
        later = self.git('rev-parse', 'HEAD').strip()
        self.git('checkout', '-q', self.base)
        with self.assertRaises(ValueError):
            validate_publication(root=self.root, base=self.base, head=later)

    def test_public_workflow_uses_base_code_read_permissions_and_no_private_inputs(self):
        workflow = (ROOT / '.github/workflows/check.yml').read_text().split('  orbit-publication:\n', 1)[1]
        self.assertIn('github.event.pull_request.base.sha', workflow)
        self.assertIn('persist-credentials: false', workflow)
        self.assertIn('python -m agent.publication_gate', workflow)
        self.assertNotIn('secrets.', workflow)
        self.assertNotIn('pull_request_target', workflow)
        self.assertNotIn('upload-artifact', workflow)


if __name__ == '__main__':
    unittest.main()
