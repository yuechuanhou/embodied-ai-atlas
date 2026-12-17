import {correctedParagraph} from './conflicts.js';
import {canonical, requireValue, sha256, text} from './common.js';
import {checkAddition} from './proposal-preparation.js';
import {newArticleFiles} from './article-placement.js';
import {READING_PATH, withReadingEntries} from './reading-entries.js';

export const PUBLIC_REPOSITORY = 'yuechuanhou/embodied-ai-atlas';
export const REQUIRED_PUBLIC_CHECKS = ['check', 'Validate private runtime from a clean checkout', 'Validate Orbit knowledge change'];
export const publicationFiles = projection => projection.files || [projection.file];

async function projectNewArticle(detail, snapshot) {
  const {review, files} = detail, first = files[0];
  const prefix = '# ' + review.new_article?.title + '\n\n';
  requireValue(first?.before_utf8 === null && first.after_utf8.startsWith(prefix), 409, 'publication_projection_invalid');
  const body = first.after_utf8.slice(prefix.length); checkAddition(body);
  const expected = await newArticleFiles(review.new_article, review.primary_domain, body, snapshot);
  requireValue(expected.article.id === review.article_id, 409, 'publication_projection_invalid');
  const calculated = await withReadingEntries(expected.files, snapshot, review.article_id, review.reading_domains);
  verifyChanges(detail, calculated);
  return projectRegistryChange(detail, calculated, '新知识文章：' + expected.article.title,
    '新增经本人审阅的知识正文及既有体系中的分类、锚点与关联登记。');
}

function verifyChanges({proposal, files}, calculated) {
  requireValue(calculated.length && calculated.length === files.length &&
    proposal.file_changes.length === files.length && calculated.every((f, i) => f.path === files[i].path &&
      f.before_utf8 === files[i].before_utf8 && f.after_utf8 === files[i].after_utf8 &&
      canonical({path:f.path,before_sha256:f.before_sha256,after_utf8:f.after_utf8}) === canonical(proposal.file_changes[i])),
  409, 'publication_projection_invalid');
}

async function projectRegistryChange({proposal, review}, calculated, title, description) {
  const isNew = review.operation === 'new_article';
  const projected = [];
  for (const f of calculated) projected.push({path: f.path, before_sha256: f.before_sha256, after_sha256: await sha256(f.after_utf8), after_utf8: f.after_utf8});
  const receipt = {schema_version: isNew ? 2 : 4, operation: review.operation, base_commit: proposal.base_commit, contract_digest: proposal.contract_digest,
    article_id: review.article_id, files: projected.map(({path,before_sha256,after_sha256}) => ({path,before_sha256,after_sha256}))};
  const projection = {repository: PUBLIC_REPOSITORY, base_commit: proposal.base_commit,
    branch: 'orbit/content-' + (await sha256(canonical(receipt) + proposal.patch_digest)).slice(0,32),
    title, body: description + '\n\n' + projected.map(f => '- `' + f.path + '`').join('\n') +
      '\n\n全部文件作为同一版本由 CI 检查。' + (proposal.publication.release_scope === 'merge_and_deploy' ? '本人已授权此准确版本在检查通过后合并发布。' : '本次仅创建 PR，合并发布需要另行确认。'),
    commit_message: 'Atlas knowledge update\n\nAtlas-Publication: ' + canonical(receipt),
    file: projected[0], files: projected};
  return {...projection, public_digest: await sha256(canonical(projection))};
}

// An allowlisted public projection, never a sanitized copy of the private envelope.
// In particular: no candidate/session/source IDs, evidence list or editorial notes.
export async function publicProjection(detail, snapshot) {
  const {proposal, review, files} = detail;
  requireValue(['open_pr', 'merge_and_deploy'].includes(proposal.publication.release_scope), 409, 'publication_operation_unsupported');
  if (review.operation === 'new_article') return projectNewArticle(detail, snapshot);
  const correcting = review.operation === 'correct_article';
  const readingOnly = review.operation === 'reading_entries';
  requireValue((correcting || readingOnly || review.operation === 'extend_article') &&
    review.graph_changes === 'none' && review.topic_assignment === 'unchanged', 409, 'publication_operation_unsupported');
  const article = snapshot?.articles.find(a => a.id === review.article_id && a.primary_domain === review.primary_domain);
  requireValue(article && /^[a-z0-9][a-z0-9_-]*\.md$/.test(article.file), 409, 'publication_projection_invalid');
  if (readingOnly) {
    const calculated = await withReadingEntries([], snapshot, article.id, review.reading_domains);
    verifyChanges(detail, calculated);
    return projectRegistryChange(detail, calculated, '阅读分类：' + article.title, '调整这篇文章的阅读入口，保留正文及历史链接。');
  }
  const file = files[0];
  requireValue(file?.path === 'content/' + article.file &&
    file.before_utf8 === article.markdown && text(file.addition, 13000) && (correcting ? file.addition === review.replacement && file.after_utf8 === correctedParagraph(file.before_utf8,review.original,file.addition) : file.after_utf8 === file.before_utf8 + file.addition) &&
    file.before_utf8.length < 120000 && file.after_utf8.length < 135000, 409, 'publication_projection_invalid');
  checkAddition(file.addition);
  const beforeHash = await sha256(article.markdown);
  const calculated = await withReadingEntries([{...file, before_sha256: beforeHash}], snapshot, article.id, review.reading_domains);
  verifyChanges(detail, calculated);
  if (calculated.length > 1) {
    return projectRegistryChange(detail, calculated, (correcting ? '知识纠错：' : '知识增补：') + article.title,
      (correcting ? '修订经本人审阅的一处正文' : '补充经本人审阅的知识内容') + '，并同步调整这篇文章的阅读入口。');
  }
  const receipt = {schema_version: correcting ? 3 : 1, operation: review.operation, base_commit: proposal.base_commit,
    contract_digest: proposal.contract_digest, article_id: article.id, path: file.path,
    before_sha256: beforeHash, after_sha256: await sha256(file.after_utf8)};
  const branch = 'orbit/content-' + (await sha256(canonical(receipt) + proposal.patch_digest)).slice(0, 32);
  const projection = {repository: PUBLIC_REPOSITORY, base_commit: proposal.base_commit, branch,
    title: (correcting ? '知识纠错：' : '知识增补：') + article.title,
    body: (correcting ? '修订经本人审阅的一处正文。' : '为现有文章补充经本人审阅的知识内容。\n\n本 PR 仅包含下列文件的正文增补：') + '\n\n- `' + file.path +
      '`\n\n结构、内容、构建与渲染检查由 GitHub CI 执行。' + (proposal.publication.release_scope === 'merge_and_deploy' ? '本人已授权此准确版本在检查通过后合并发布。' : '本次仅创建 PR，合并发布需要另行确认。'),
    commit_message: 'Atlas knowledge update\n\nAtlas-Publication: ' + canonical(receipt),
    file: {path: file.path, before_sha256: receipt.before_sha256, after_sha256: receipt.after_sha256, after_utf8: file.after_utf8}};
  return {...projection, public_digest: await sha256(canonical(projection))};
}

// A reading-only commit has no Markdown file. Check the rendered memberships
// as well as the exact source bytes before marking any registry update indexed.
export async function verifyIndexedProjection(projection, snapshot) {
  const files = publicationFiles(projection);
  const receipt = JSON.parse(projection.commit_message.split('Atlas-Publication: ')[1]);
  const article = snapshot.articles.find(a => a.id === receipt.article_id);
  requireValue(article && files.length, 409, 'publication_index_mismatch');
  for (const file of files) {
    if (file.path === 'content/' + article.file) {
      requireValue(article.content_digest === file.after_sha256 && article.markdown === file.after_utf8,
        409, 'publication_index_mismatch');
      continue;
    }
    const actual = snapshot.proposal_context?.[file.path];
    requireValue(file.path.endsWith('.json') && typeof actual === 'string' &&
      await sha256(actual) === file.after_sha256, 409, 'publication_index_mismatch');
    if (file.path === READING_PATH) {
      const domains = JSON.parse(actual).reading_domains;
      requireValue(canonical(domains) === canonical(snapshot.architecture.reading_domains) &&
        (receipt.schema_version !== 4 || domains?.some(d => d.entries.some(e => e.article === article.id))),
      409, 'publication_index_mismatch');
    }
  }
}
