export function createPublicationPanel({api, onBusy, announce, onScopeChanged}) {
  let root = null, detail = null, state = null, timer = null, serial = 0, busy = false, uncertain = false;
  const node = (tag, text = '', cls = '') => {const el = document.createElement(tag); el.textContent = text; if (cls) el.className = cls; return el;};
  const labels = {awaiting_ci: '公开 PR 已创建 · 等待 GitHub 启动检查', renewal_required: '发布授权已到期 · 可重新授权原 PR', renewal_sync_required: '发布授权已到期 · 原 PR 需同步最新 main', not_configured: '公开 PR 身份尚未接入 · 可先审阅', private_review: '私人审阅 · 尚未公开', creating: '正在创建已确认的公开 PR',
    awaiting_resume: '已核对完成的阶段 · 可继续原任务', pending: '公开 PR 已创建 · CI 检查中', passed: 'CI 检查通过 · 待独立确认合并',
    failed: 'CI 未通过 · PR 内容已经公开，尚未上线', outcome_unknown: '执行结果待核对 · 暂不重复创建',
    closed: '公开 PR 已关闭', base_changed: 'main 已变化 · 需要重新核对', merged_externally: 'PR 已在外部合并 · 部署与索引尚需核对', deploying: '已合并 · 正在核对部署与知识索引', published: '已发布 · 网站与知识索引已更新', deployment_changed: '合并后 main 又有更新 · 请核对最新网站', publication_merge_not_ready: 'GitHub 合并条件尚未就绪 · 等待下次核对'};
  const errors = {publication_merge_mismatch: '合并结果核对未通过；原任务已保留，后台将继续核对。',
    publication_merge_revision_invalid: 'GitHub 尚未返回有效的合并版本；原任务已保留。',
    publication_merge_parents_mismatch: '合并的基线或 PR 提交不匹配；请保留原任务供核对。',
    publication_merge_tree_mismatch: '合并后的文件树与已批准版本不匹配；请保留原任务供核对。',
    publication_merge_content_mismatch: '合并后的文件与已批准版本不匹配，请保留原任务供核对。',
    publication_index_mismatch: '网站知识索引与该发布版本不一致，请核对文章及阅读入口。',
    publication_branch_sync_required: '请先同步原 PR，再审阅并授权。', publication_renewal_unavailable: '此任务暂时无法重新授权，请核对原 PR 状态。', publication_review_required: '请确认这一版正文可以公开放入网站。', publication_basis_changed: '依据已变化，请同步并重新准备提案。',
    proposal_workflow_content: '此版本正文包含私人整理或发布流程说明，请返回重新整理后审阅。',
    publication_scope_changed: '拟公开内容已变化，请重新打开审阅。', publication_reconcile_required: '请先核对已有任务，避免重复创建。',
    publication_not_configured: '创建 PR 的服务身份尚未接入。', publication_approval_expired: '原批准已到期，请保留已完成阶段并重新核对。',
    publication_github_unavailable: '暂时无法读取 GitHub 状态。', publication_head_changed: '公开分支已被修改，请核对准确差异。'};
  function stop() {clearTimeout(timer); serial++; root?.remove(); root = null; detail = null; state = null; busy = false; uncertain = false;}
  const path = () => '/api/proposals/' + detail.proposal.proposal_id + '/publication';
  function render() {
    if (!root) return;
    root.replaceChildren(node('h3', '发布这一版'), node('p', labels[state?.status] || errors[state?.status] || '任务需要核对，请查看状态。', 'publication-status'));
    root.setAttribute('aria-busy', String(busy));
    if (state?.stale && !['published','deploying'].includes(state.status)) root.append(node('p', '候选、基线或规范已变化；当前版本不可继续创建 PR。', 'dialog-error'));
    const p = state?.preview;
    if (p) {
      const meta = node('details'); meta.append(node('summary', '拟公开的 PR 与提交信息'));
      meta.append(node('p', '仓库：' + p.repository), node('p', '分支：' + p.branch), node('p', 'PR 标题：' + p.title),
        node('pre', p.body, 'proposal-diff'), node('pre', p.commit_message, 'proposal-diff'));
      root.append(meta, node('p', '拟公开范围见上方文件变更。创建公开分支或提交后，其他人即可访问这些变更，即使 CI 失败也可能已公开。', 'publication-disclosure'));
    }
    const pr = state?.pr;
    if (pr && /^https:\/\/github\.com\/yuechuanhou\/embodied-ai-atlas\/pull\/[1-9]\d*$/.test(pr.url)) {
      const link = node('a', '查看公开 PR #' + pr.number); link.href = pr.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; root.append(link);
    }
    const auto = state?.release_scope === 'merge_and_deploy';
    const canCreate = !!p && state.enabled && !state.stale && !state.job_id && !uncertain;
    const actions = node('div', '', 'dialog-actions');
    const refresh = node('button', '核对任务与 CI 状态'); refresh.type = 'button'; refresh.disabled = busy; refresh.onclick = () => refreshState(serial);
    actions.append(refresh);
    if (state?.renewal && p && onScopeChanged) {
      const sync = state.renewal.sync_required;
      root.append(node('p', '原 PR #' + pr.number + ' · main ' + state.renewal.base.slice(0, 7) + ' · PR ' + state.renewal.head.slice(0, 7)));
      const renew = node('button', sync ? '同步原 PR 到最新 main' : '重新授权并发布此版本', 'send');
      renew.type = 'button'; renew.disabled = busy;
      renew.onclick = async () => {
        const ticket = serial;
        busy = true; onBusy(true); render();
        try {
          const result = await api(path() + (sync ? '/sync-branch' : '/renew'), 'POST',
            {...state.binding, digest: state.renewal.digest, confirmed: true});
          if (ticket !== serial) return;
          if (sync) announce('已请求同步原 PR，完成后即可重新授权。');
          else {announce('已重新授权原 PR，系统将核对检查并发布。'); await onScopeChanged(result.version);}
        } catch (e) {if (ticket === serial) state = {...state, error_code: e.message};}
        finally {if (ticket === serial) {busy = false; onBusy(false); render(); if (sync) schedule(ticket);} else onBusy(false);}
      };
      actions.append(renew);
    }
    if (canCreate || state?.resume_available) {
      const resume = !!state.resume_available, create = node('button', resume ? '继续已确认任务' : auto ? '确认公开并发布此版本' : '确认公开并仅创建 PR', 'send'); create.type = 'button';
      create.disabled = busy;
      create.onclick = () => submit(resume, serial); actions.append(create);
    }
    if (canCreate && onScopeChanged) {
      const scope = node('button', auto ? '改为仅创建 PR（测试）' : '改为检查通过后发布'); scope.type = 'button'; scope.disabled = busy;
      scope.onclick = async () => {
        busy = true; onBusy(true); render();
        try {const next = await api('/api/proposals/' + detail.proposal.proposal_id + '/release-scope', 'POST', {...state.binding, release_scope: auto ? 'open_pr' : 'merge_and_deploy'}); await onScopeChanged(next.version);}
        catch (e) {state = {...state, error_code: e.message};}
        finally {busy = false; onBusy(false); render();}
      }; actions.append(scope);
    }
    const scope = detail.review.operation === 'reading_entries' ? '仅更新这篇文章的阅读入口，正文不变' :
      detail.review.reading_domains ? '一并更新正文和已审阅的阅读入口' : '将这一版正文放入网站';
    root.append(actions, node('p', auto ? '确认后系统会自动检查、合并和发布，' + scope + '。私人笔记和整理备注保持私有。' : '点击即表示你已审阅并允许以上内容公开。本次只创建 PR 用于测试，不会自动合并。', 'muted'));
    if (state?.error_code && (state.error_code !== state.status || !errors[state.status])) root.append(node('p', errors[state.error_code] || '阶段尚未完成：' + state.error_code, 'dialog-error'));
  }
  function schedule(ticket) {
    clearTimeout(timer);
    if (['creating','awaiting_ci','pending','renewal_sync_required','outcome_unknown','deploying','publication_merge_not_ready'].includes(state?.status)) timer = setTimeout(() => refreshState(ticket), 6000);
  }
  function accept(next) {
    const p = next.preview;
    const projected = p && (p.files || [p.file]);
    if (next.binding?.patch_digest !== detail.proposal.patch_digest || (p && (projected.length !== detail.files.length || projected.some((f,i) => f.path !== detail.files[i].path || f.after_utf8 !== detail.files[i].after_utf8))))
      throw Error('publication_scope_changed');
    state = next; uncertain = false;
  }
  async function refreshState(ticket) {
    if (!root || busy || ticket !== serial) return;
    busy = true; render();
    try {const next = await api(path() + '?version=' + detail.proposal.proposal_version); if (ticket === serial) accept(next);}
    catch (e) {if (ticket === serial) state = {...state, status: e.message, error_code: e.message};}
    finally {if (ticket === serial) {busy = false; render(); schedule(ticket);}}
  }
  async function submit(resume, ticket) {
    if (busy || !state?.preview || ticket !== serial) return;
    busy = true; onBusy(true); render();
    try {
      const next = await api(path(), 'POST', {...state.binding, public_digest: state.preview.public_digest,
        content_confirmed: true, public_scope_confirmed: true, release_scope: state.release_scope || 'open_pr', ...(resume ? {resume: true} : {})});
      if (ticket === serial) {accept(next); announce(next.pr ? state.release_scope === 'merge_and_deploy' ? '已授权这一版发布，正在检查和部署。' : '测试 PR 已创建，不自动合并。' : '任务已保存，请核对执行阶段。');}
    } catch (e) {if (ticket === serial) {uncertain = true; state = {...state, status: 'outcome_unknown', error_code: e.message};}}
    finally {if (ticket === serial) {busy = false; onBusy(false); render(); schedule(ticket);}}
  }
  return {stop, async show(value, container) {
    stop(); detail = value; root = node('section', '', 'proposal-review publication-review'); root.setAttribute('aria-label', '公开 PR 审阅');
    container.append(root); state = {status: 'private_review'}; await refreshState(serial);
  }};
}
