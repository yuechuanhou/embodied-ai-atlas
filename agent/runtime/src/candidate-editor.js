import {renderMarkdown} from './markdown.js';
import {candidateAdvice} from './candidate-advice.js';
import {knowledgeOnlyNote} from './article-body.js';

export function createCandidateEditor({get, api, announce, onSaved, onPrepare, isBusy}) {
  let detail = null, saving = false, loading = false, trigger = null;
  const dialog = get('candidate-dialog'), form = get('candidate-form');
  const readingOptions = get('candidate-reading-options'), previewEntries = get('candidate-reading-only');
  const hasReadings = () => !!detail?.reading_domains?.length;
  const target = () => detail?.articles.find(a => a.id === get('candidate-article').value);
  const edited = new Map();
  const selectedIds = () => [...readingOptions.querySelectorAll('[aria-pressed=true]')].map(b => b.dataset.readingId);
  const error = e => {get('candidate-error').textContent = ({
    candidate_version_changed: '笔记已在其他页面更新。输入仍保留，请重新打开最新版本。',
    candidate_review_conflict: '笔记或会话状态已变化，未保存；请稍后重试。',
    candidate_snapshot_changed: '网站已更新，输入仍保留，请重新打开最新内容。',
    candidate_sync_required: '暂时无法确认网站版本，可以先保存笔记。',
    candidate_content_required: '请先选择知识分类，再整理成稿。',
    invalid_candidate_references: '参考链接请使用不含账号凭据的完整 HTTPS 地址；也可以留空。',
    invalid_candidate_placement: '归类与当前结构不一致，请重新选择。',
    invalid_candidate_reading_domains: '请核对阅读入口，每篇技术文章至少保留一个入口。',
    candidate_architecture_review_required: '请确认按现有架构归档；架构建议另行讨论。',
    authentication_required: '请重新登录工作台。',
  })[e.message] || '暂时无法保存，请保留输入，稍后重试。';};
  const option = (value, label) => {const el = document.createElement('option'); el.value = value; el.textContent = label; return el;};
  function articleOptions(selected = '') {
    const domain = get('candidate-domain').value, select = get('candidate-article');
    select.replaceChildren(option('', '自动判断：追加已有文章或新建文章'));
    const candidates = hasReadings() ? detail.articles.filter(a => detail.domains.some(d => a.primary_domain === d.id))
      : detail.articles.filter(a => a.primary_domain === domain);
    for (const article of candidates) select.append(option(article.id, article.title));
    select.value = [...select.options].some(o => o.value === selected) ? selected : '';
    renderReadings();
    controls();
  }
  function updateReadings() {
    const ids = selectedIds(), article = target(), view = detail.candidate.placement_view;
    const prior = article?.reading_domains || [];
    const changed = ids.length !== prior.length || prior.some(id => !ids.includes(id));
    previewEntries.hidden = get('candidate-readings').hidden || !article || !ids.length || !changed;
    get('candidate-action-hint').textContent = previewEntries.hidden ? '仅保存不调用模型。整理时会比较已有知识，判断追加、新建或纠错。'
      : '仅预览入口变更会保存私人笔记，不调用模型，也不改动文章正文。';
    const manual = edited.has(article?.id || '') || view.reading_manual && article?.id === view.article?.id;
    const hint = get('candidate-reading-hint');
    if (view.reading_needs_review) hint.textContent = view.reading_reason;
    else if (manual) hint.textContent = '已选 ' + ids.length + ' 个入口。成稿时会保留你的选择。';
    else if (article && article.id !== view.reading_article_id && ids.length) hint.textContent = '已保留所选文章的现有入口，可按需要增减。';
    else if (ids.length) hint.textContent = view.reading_reason || '可多选。所有入口都指向同一篇文章。';
    else hint.textContent = '尚未确定阅读入口。可先保存私人笔记，或选择合适的领域。';
  }
  function renderReadings() {
    const article = target(), view = detail.candidate.placement_view;
    get('candidate-primary').hidden = hasReadings();
    get('candidate-targets').classList.toggle('reading-targets', hasReadings());
    get('candidate-readings').hidden = !hasReadings() || article?.primary_domain === 'industry';
    readingOptions.replaceChildren();
    if (get('candidate-readings').hidden) {updateReadings(); return;}
    const suggested = detail.articles.find(a => a.id === view.reading_article_id);
    const useTarget = get('candidate-reading-target');
    useTarget.hidden = !!article || !suggested;
    if (!useTarget.hidden) {
      useTarget.textContent = '选择建议文章 · ' + suggested.title;
      useTarget.onclick = () => {get('candidate-article').value = suggested.id; renderReadings(); controls(); get('candidate-article').focus();};
    }
    // Keep edits scoped to the chosen article. Switching the target never silently
    // removes an existing entry or transfers an earlier manual removal.
    const key = article?.id || '';
    const sameSuggestion = article && !view.article && article.id === suggested?.id;
    if (sameSuggestion && edited.has('') && !edited.has(key)) edited.set(key, edited.get(''));
    const current = article && article.id !== view.article?.id && !sameSuggestion ? article.reading_domains || [] : view.reading_domains || [];
    const selected = edited.get(key) || current;
    for (const domain of detail.reading_domains) {
      const chip = document.createElement('button');
      chip.type = 'button'; chip.textContent = domain.name; chip.dataset.readingId = domain.id;
      chip.title = domain.en + ' · ' + domain.summary; chip.setAttribute('aria-pressed', String(selected.includes(domain.id)));
      chip.onclick = () => {
        const removing = chip.getAttribute('aria-pressed') === 'true';
        if (removing && selectedIds().length === 1) {
          get('candidate-reading-hint').textContent = '至少保留一个阅读入口。请先选好新入口，再移除原入口。';
          return;
        }
        chip.setAttribute('aria-pressed', String(!removing));
        edited.set(key, selectedIds()); updateReadings(); controls();
      };
      readingOptions.append(chip);
    }
    updateReadings();
  }
  function controls() {
    for (const field of form.querySelectorAll('input,textarea,select,button')) field.disabled = saving || loading;
    get('candidate-save').textContent = saving ? '正在保存…' : '保存笔记';
    get('candidate-save').disabled = saving || loading || !detail; get('candidate-export').hidden = !detail || loading;
    get('candidate-prepare').disabled = saving || loading || !detail ||
      !(get('candidate-domain').value || hasReadings() && (target() || selectedIds().length));
  }
  function preview() {get('candidate-preview').replaceChildren(renderMarkdown(get('candidate-body').value || '尚无正文。', document));}
  async function open(id, source, articleId = '') {
    if (isBusy() || loading || saving) return;
    trigger = source; detail = null; loading = true; edited.clear(); previewEntries.hidden = true; get('candidate-error').textContent = '';
    get('candidate-fields').hidden = true; get('candidate-loading').hidden = false; dialog.showModal(); controls();
    try {
      detail = await api('/api/candidates/' + id);
      const c = detail.candidate, placement = JSON.parse(c.placement_json);
      get('candidate-title').value = c.title; get('candidate-body').value = knowledgeOnlyNote(c.draft_markdown);
      get('candidate-domain').replaceChildren(option('', '尚未归类'), ...detail.domains.map(d => option(d.id, d.title)));
      get('candidate-domain').value = placement.primary_domain || ''; articleOptions(articleId || placement.article_id || '');
      const org = c.placement_view.organization;
      get('candidate-organization').replaceChildren();
      if (!hasReadings() || org.status !== 'fits' || org.advice) get('candidate-organization').append(candidateAdvice(document, c));
      get('candidate-architecture-resolution').hidden = placement.organization?.status !== 'architecture_review';
      get('candidate-architecture-reviewed').checked = false;
      get('candidate-references').value = (detail.references || []).join('\n');
      get('candidate-reference-details').open = false;
      get('candidate-version').textContent = '学习笔记 · v' + c.version;
      get('candidate-export').href = '/api/candidates/' + c.id + '/export?version=' + c.version;
      get('candidate-fields').hidden = false; preview();
    } catch (e) {error(e);}
    finally {loading = false; get('candidate-loading').hidden = true; controls(); get(detail ? 'candidate-title' : 'candidate-cancel').focus();}
  }
  get('candidate-domain').onchange = () => articleOptions();
  get('candidate-article').onchange = () => {renderReadings(); controls();};
  get('candidate-body').oninput = preview;
  get('candidate-cancel').onclick = () => {if (!saving) dialog.close();};
  dialog.addEventListener('cancel', e => {if (saving) e.preventDefault();});
  dialog.addEventListener('close', () => {
    const replacement = detail && [...get('candidates').querySelectorAll('button[data-candidate-id]')].find(b => b.dataset.candidateId === detail.candidate.id);
    (trigger?.isConnected ? trigger : replacement || get('close-candidates')).focus();
  });
  form.onsubmit = async event => {
    event.preventDefault(); if (saving || !detail || isBusy()) return;
    const readingOnly = event.submitter === previewEntries;
    if (readingOnly && (previewEntries.hidden || !target())) return;
    const prepare = readingOnly || event.submitter?.id === 'candidate-prepare', prior = detail.candidate;
    const placement = JSON.parse(prior.placement_json);
    const articleId = get('candidate-article').value || null;
    const manual = !get('candidate-readings').hidden && (readingOnly || edited.has(articleId || ''));
    const primary = hasReadings() ? target()?.primary_domain || null : get('candidate-domain').value || null;
    const references = [...new Set(get('candidate-references').value.split(/\r?\n/).map(s => s.trim()).filter(Boolean))];
    const unchanged = get('candidate-title').value.trim() === prior.title && get('candidate-body').value === prior.draft_markdown &&
      !manual && (hasReadings() || primary === placement.primary_domain) && articleId === placement.article_id &&
      JSON.stringify(references) === JSON.stringify(detail.references || []);
    const ready = prepare || unchanged && prior.status === 'ready' && prior.placement_view.selection_is_current;
    const body = {version: prior.version, snapshot_revision: detail.snapshot_revision,
      title: get('candidate-title').value, draft_markdown: get('candidate-body').value,
      primary_domain: primary, article_id: articleId, ...(manual ? {reading_domains: selectedIds()} : {}),
      status: ready ? 'ready' : 'drafting', evidence: null, references, inclusion_confirmed: ready};
    if (!get('candidate-architecture-resolution').hidden) body.architecture_reviewed = get('candidate-architecture-reviewed').checked;
    saving = true; controls(); get('candidate-error').textContent = ''; let next = null;
    try {
      const saved = await api('/api/candidates/' + prior.id, 'PATCH', body); next = saved.candidate; onSaved(next);
      announce('笔记已保存。'); dialog.close();
    } catch (e) {error(e);}
    finally {saving = false; controls();}
    if (prepare && next) await onPrepare(next, {readingOnly});
  };
  return {open};
}
