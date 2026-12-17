import {renderMarkdown} from './markdown.js';
import {createValidationPanel} from './validation-panel.js';
import {createPublicationPanel} from './publication-panel.js';

export function createProposalEditor({get, api, isBusy, onBusy, announce, draftVerification, editReadings}) {
  const dialog = get('proposal-dialog');
  const validationPanel = createValidationPanel({get, api});
  let candidate = null, metadata = null, trigger = null, pending = null, working = false;
  const publicationPanel = createPublicationPanel({api, announce, onScopeChanged: version => show(version), onBusy: value => {working = value; controls();}});
  const node = (tag, text = '', cls = '') => {const el = document.createElement(tag); el.textContent = text; if (cls) el.className = cls; return el;};
  const errors = {proposal_evidence_required: '请重新打开笔记，点击整理成稿。', proposal_content_required: '笔记内容或归类已变化，请重新打开并整理成稿。',
    proposal_placement_review_required: '归属尚未明确或需要架构讨论；候选已私有保存，不会强行入库。',
    proposal_existing_article_required: '请重新打开笔记，选择分类并点击整理成稿，由 Orbit 判断追加或新建。',
    invalid_placement_decision: '知识去向判断与已比较内容不一致，请核对材料后重新整理。',
    invalid_reading_domains: '请回到笔记核对阅读入口，至少保留一个适用领域。',
    reading_entries_unchanged: '这篇文章已经包含所选入口，无需重复发布。',
    proposal_reading_target_required: '请回到笔记选择已有技术文章，再调整阅读入口。',
    article_identity_exists: '该文章或知识主题已存在，请沿用现有正式位置。',
    invalid_new_article: '新文章的标题、章节或归属不完整，未保存提案。',
    invalid_new_article_relation: '新文章关联未能对应现有知识，请重新整理。',
    invalid_new_article_view: '新文章入口未能对应现有导航，请重新整理。',
    proposal_rules_unavailable: '当前快照尚未包含完整入库规范，请同步最新网站内容。',
    proposal_contract_changed: '规范摘要不一致，请同步后重新核对。', proposal_sync_required: '暂时无法确认最新网站版本，请同步后重新打开。',
    proposal_base_changed: '生成期间网站已更新，本次未保存提案；请对照新版本重新准备。',
    candidate_version_changed: '候选已更新，请关闭并重新打开，读取已保存的最新版本。',
    proposal_model_required: '需要先配置模型，才能按行文标准整理提案。', daily_model_budget_exceeded: '今天的模型调用预算已用完。',
    proposal_context_too_large: '完整规范与文章超出当前请求或预算上限，未发起模型调用。',
    session_busy: '当前会话仍在处理请求，请稍后打开。', request_in_progress: '生成仍在进行，请稍后核对结果。',
    request_outcome_unknown: '上次生成结果不明，请先核对已保存版本；重新生成会再次调用模型。',
    model_output_truncated: '模型输出达到上限，本次未保存提案。', model_output_incomplete: '模型没有完整返回，本次未保存提案。',
    unsafe_proposal_content: '生成内容包含此通道不支持的 HTML 或链接，本次未保存提案。',
    proposal_workflow_content: '正文仍包含私人整理或发布流程说明，本次未保存提案；请核对材料后重新整理。',
    authentication_required: '登录已失效，请重新登录工作台。'};
  function controls() {
    get('proposal-close').disabled = working; get('proposal-version').disabled = working;
    get('proposal-generate').disabled = working || !!pending || !metadata;
    get('proposal-check').hidden = !pending || working;
    get('proposal-progress').hidden = !working;
    onBusy(working);
  }
  const error = e => {get('proposal-error').textContent = errors[e.message] || '操作未完成，请先核对生成结果，避免重复调用。';};
  function clear() {validationPanel.stop(); publicationPanel.stop(); get('proposal-content').replaceChildren(); get('proposal-export').hidden = true; get('proposal-version').replaceChildren();}
  function readingRecap(review, summary) {
    const names = new Map(review.reading_labels.map(d => [d.id, d.name]));
    const before = review.previous_reading_domains, after = review.reading_domains;
    const box = node('section', '', 'reading-recap');
    const operation = {new_article: '新建独立文章', extend_article: '追加已有文章', correct_article: '局部纠错', reading_entries: '仅调整阅读入口'};
    box.append(node('p', operation[review.operation], 'reading-operation'), node('h3', review.article_title || summary), node('p', review.reason));
    const list = node('div', '', 'reading-options');
    list.setAttribute('role', 'group'); list.setAttribute('aria-label', '阅读入口变更');
    for (const id of after) {
      const added = !before.includes(id);
      list.append(node('span', (added ? '新增 · ' : '') + (names.get(id) || id), added ? 'added' : ''));
    }
    for (const id of before) if (!after.includes(id)) list.append(node('span', '移除 · ' + (names.get(id) || id), 'removed'));
    box.append(list);
    if (review.operation === 'reading_entries') box.append(node('p', '文章正文和原有链接保持不变。本次未调用模型。', 'muted'));
    return box;
  }
  async function show(version) {
    const detail = await api('/api/proposals/' + candidate.id + '?version=' + version);
    const {proposal, review, files} = detail;
    clear();
    get('proposal-version').replaceChildren(...detail.versions.map(v => {
      const option = node('option', 'v' + v.proposal_version); option.value = String(v.proposal_version); return option;
    }));
    get('proposal-version').value = String(proposal.proposal_version);
    const readingOnly = review.operation === 'reading_entries';
    get('proposal-generate').hidden = readingOnly;
    const usage = !readingOnly && metadata?.saved_result?.proposal_version === proposal.proposal_version && metadata.saved_result.model_usage;
    get('proposal-export').hidden = false; get('proposal-export').href = '/api/proposals/' + candidate.id + '/export?version=' + proposal.proposal_version;
    get('proposal-status').textContent = '私人提案 v' + proposal.proposal_version + ' · ' + (detail.stale ? '依据已更新，请查看下方发布状态' : '待校验与审阅');
    const content = get('proposal-content');
    const isNew = review.operation === 'new_article', correcting=review.operation==='correct_article';
    if (review.reading_domains) content.append(readingRecap(review, proposal.summary));
    else content.append(node('h3', proposal.summary), node('p', (correcting ? '局部纠错' : isNew ? '新建独立文章' : '追加已有文章') + ' · ' + review.narrative_title),
      node('p', review.reason), node('p', '归属：' + (review.primary_domain_title || review.primary_domain)),
      node('p', correcting ? '比较下面两段，确认后发布。' : isNew ? '原始私人笔记已保留；以下是拟发布的新文章。' : '原始私人笔记已保留；以下只展示拟增补的部分。', 'muted'));
    if (isNew) {
      const links = node('details'); links.append(node('summary', '关联与入口（沿用现有体系）'));
      for (const edge of review.new_article.relations) links.append(node('p', '关联：' + edge.reason));
      for (const view of review.new_article.views) links.append(node('p', '入口：' + view.reason));
      if (review.new_article.relations.length || review.new_article.views.length) content.append(links);
    }
    const notes = node('details', '', 'proposal-review'); notes.append(node('summary', '整理说明与参考资料（选看）'), node('p', review.editorial_notes));
    for (const evidence of proposal.evidence) notes.append(node('p', evidence.kind + ' · 本人核对记录：' + evidence.reference), node('p', '支持范围：' + evidence.supports.join('；')));
    for (const reference of proposal.material_selection?.references || []) notes.append(node('p', reference));
    if (usage) notes.append(node('p', usage.status === 'measured' ? '本稿生成用量 ' + usage.total_tokens + ' Token（输入 ' + (usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens) + ' · 输出 ' + usage.output_tokens + '）；打开预览与发布不调用模型。' : '本次用量待确认，保守预留 ' + usage.reserved_tokens + ' Token。', 'muted'));
    if (!readingOnly) content.append(notes);
    for (const file of files) {
      if (file.path.endsWith('.json')) {
        const registry = node('details'); registry.append(node('summary', '登记变更 · ' + file.path),
          node('pre', '修改前\n' + file.before_utf8 + '\n修改后\n' + file.after_utf8, 'proposal-diff'));
        content.append(registry); continue;
      }
      if(correcting) {
        content.append(node('h3','原文'),node('blockquote',review.original,'proposal-addition'),node('h3','拟替换为'));
        const revised=node('section','','message-content proposal-addition'); revised.append(renderMarkdown(review.replacement,document));
        const full=node('details'); full.append(node('summary','完整修改后文件'),node('pre',file.after_utf8,'proposal-diff'));
        content.append(revised,full); continue;
      }
      content.append(node('h3', '拟新增正文'));
      const addition = node('section', '', 'message-content proposal-addition'); addition.append(renderMarkdown(file.addition, document)); content.append(addition);
      const diff = node('details'); diff.append(node('summary', isNew ? '完整差异 · 新建文章' : '完整差异 · 保留原文，仅新增'));
      const pre = node('pre', '--- ' + file.path + '\n+++ ' + file.path + '\n' +
        (file.before_utf8 || '').split('\n').map(line => ' ' + line).join('\n') + '\n' + file.addition.split('\n').map(line => '+' + line).join('\n'), 'proposal-diff');
      diff.append(pre); content.append(diff);
      const after = node('details'); after.append(node('summary', '完整修改后文件'));
      after.append(node('pre', file.after_utf8, 'proposal-diff')); content.append(after);
    }
    if(!correcting && !readingOnly)content.append(node('p', isNew ? '新正文和所列登记变更将一起发布；分类体系与既有知识身份保持不变。' : '本版保留原文并补充章节；没有分配新 Topic 或修改关系。确认正文和归类后即可选择发布。', 'proposal-limits'));
    if (detail.validation?.enabled) await validationPanel.show(detail);
    else await publicationPanel.show(detail, content);
    get('proposal-generate').textContent = '重新整理（消耗 Token）'; get('proposal-generate').classList.remove('send');
    return !detail.stale;
  }
  async function open(item, source, {prepare = false, readingOnly = false} = {}) {
    if (isBusy() || working) return;
    candidate = item; trigger = source; metadata = null; pending = null; clear(); get('proposal-error').textContent = '';
    get('proposal-status').textContent = '正在读取已保存的提案…'; get('proposal-generate').textContent = '整理成稿';
    get('proposal-generate').hidden = readingOnly;
    get('proposal-generate').classList.add('send'); dialog.showModal(); working = true; controls();
    try {
      metadata = await api('/api/candidates/' + candidate.id + '/proposals');
      if (prepare && metadata.candidate_version !== item.version) {
        metadata = null;
        throw Error('candidate_version_changed');
      }
      if (readingOnly) get('proposal-status').textContent = '正在核对阅读入口…';
      else if (metadata.saved_result && !metadata.saved_result.proposal_version) await handleResult({...metadata.saved_result, reused: true});
      else if (metadata.latest) metadata.latest_is_current = await show(metadata.latest);
      else if (!metadata.latest) get('proposal-status').textContent = '准备整理 · 保留原笔记，整理你选择的内容';
    } catch (e) {error(e);}
    finally {working = false; controls(); get('proposal-close').focus();}
    if (readingOnly && metadata) await generate(true);
    else if (prepare && metadata?.saved_result?.decision === 'reading_entries') {
      // A prior entry-only preview does not imply permission to spend tokens.
      get('proposal-generate').hidden = false;
      get('proposal-generate').textContent = '整理正文（消耗 Token）';
    }
    else if (prepare && metadata && !metadata.latest_is_current && !metadata.saved_result) await generate();
  }
  async function handleResult(result) {
    metadata.saved_result = result;
    if (result.proposal_version) {await show(result.proposal_version); pending = null; announce('私人提案已准备，尚未批准或发布。');}
    else {clear(); pending = null; get('proposal-status').textContent = result.reused ? '已复用私人整理结果 · 不新增模型调用' : '整理判断已保存 · 暂不发布'; get('proposal-generate').textContent = '重新整理（消耗 Token）'; get('proposal-error').textContent = (result.decision === 'duplicate' ? '已有内容覆盖该知识，未创建重复提案。' : '仍需补充材料或处理冲突，未创建提案。') + ' ' + result.reason + '\n' + result.editorial_notes;
      if (result.conflict_review && result.decision==='needs_review') {
        const c=result.conflict_review, panel=node('section','','proposal-review');
        panel.append(node('h3','待核实'),node('blockquote',c.original),node('p','对照材料：'+c.material));
        const verify=node('button','帮我核实'); verify.type='button'; verify.onclick=()=>{dialog.close(); draftVerification(c.original,c.material);};
        panel.append(verify); get('proposal-content').append(panel);
      }
      if (result.existing_article) {
        const link = node('a', '查看已有知识：' + result.existing_article.title);
        link.href = 'https://www.yuechuanhou.com/embodied-ai-atlas/?page=' + encodeURIComponent(result.existing_article.id);
        link.target = '_blank'; link.rel = 'noopener noreferrer'; get('proposal-content').append(link);
        if (result.decision === 'duplicate' && candidate.placement_view?.reading_domains && editReadings) {
          const edit = node('button', '调整这篇文章的阅读入口', 'proposal-edit-entries');
          edit.type = 'button'; edit.onclick = () => {dialog.close(); editReadings(candidate.id, trigger, result.existing_article.id);};
          get('proposal-content').append(edit);
        }
      }
    }
  }
  async function generate(readingOnly = false) {
    if (working || pending || !metadata || !readingOnly && get('proposal-generate').hidden) return;
    pending = {request_id: crypto.randomUUID(), candidate_version: metadata.candidate_version, snapshot_revision: metadata.snapshot_revision,
      ...(readingOnly ? {reading_only:true} : metadata.saved_result || !get('proposal-export').hidden ? {regenerate: true} : {})};
    working = true; controls(); get('proposal-error').textContent = '';
    try {await handleResult(await api('/api/candidates/' + candidate.id + '/proposals', 'POST', pending));}
    catch (e) {
      if (['proposal_evidence_required', 'proposal_content_required', 'proposal_placement_review_required', 'proposal_existing_article_required', 'proposal_rules_unavailable', 'proposal_contract_changed',
        'proposal_sync_required', 'candidate_version_changed', 'proposal_model_required', 'proposal_context_too_large',
        'invalid_reading_domains', 'reading_entries_unchanged', 'proposal_reading_target_required'].includes(e.message)) pending = null;
      if (readingOnly) get('proposal-status').textContent = '入口调整尚未完成，未授权公开。';
      error(e);
    } finally {working = false; controls();}
  }
  get('proposal-generate').onclick = () => generate();
  get('proposal-check').onclick = async () => {
    if (working || !pending) return; working = true; controls();
    try {
      const {request} = await api('/api/candidates/' + candidate.id + '/proposals?request_id=' + pending.request_id);
      if (request.status === 'completed') await handleResult(request.result);
      else if (request.status === 'failed') {pending = null; error(new Error(request.error_code));}
      else error(new Error('request_in_progress'));
    } catch (e) {if (e.message === 'request_not_found') {pending = null; get('proposal-error').textContent = '服务端未找到该请求，可明确发起一次新的生成。';} else error(e);}
    finally {working = false; controls();}
  };
  get('proposal-version').onchange = async () => {if (working) return; working = true; controls(); try {await show(Number(get('proposal-version').value));} catch (e) {error(e);} finally {working = false; controls();}};
  get('proposal-close').onclick = () => {if (!working) dialog.close();};
  dialog.addEventListener('cancel', event => {if (working) event.preventDefault();});
  dialog.addEventListener('close', () => {validationPanel.stop(); publicationPanel.stop(); if (trigger?.isConnected) trigger.focus(); else get('close-candidates').focus();});
  return {open};
}
