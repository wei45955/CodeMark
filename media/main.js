const vscode = acquireVsCodeApi();

let uiState = { initialized: false, groups: [], tags: [], items: [], errors: [], stats: {} };
let filter = { text: '', group: '', status: '' };
let collapsed = {};
let editingId = null;
let dirtyForm = false;
let activeEl = null;
let lastActiveId;
let expandedIds = new Set();
let expandAll = false;
let lastExpandToken = 0;
let pendingScrollId = null;
let rowClickTimer = null;

const $ = (id) => document.getElementById(id);

function post(message) {
  vscode.postMessage(message);
}

function basename(p) {
  const parts = String(p).split('/');
  return parts[parts.length - 1] || p;
}

function itemById(id) {
  return uiState.items.find((i) => i.id === id);
}

function descendantsOf(id) {
  const out = new Set();
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop();
    for (const item of uiState.items) {
      if (item.parentId === cur && !out.has(item.id)) {
        out.add(item.id);
        stack.push(item.id);
      }
    }
  }
  return out;
}

function matches(item) {
  const text = filter.text.trim().toLowerCase();
  if (text) {
    const haystack = [item.label, item.summary, item.detail, item.file, item.tags.join(' ')]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    if (!haystack.includes(text)) {
      return false;
    }
  }
  if (filter.group && item.group !== filter.group) {
    return false;
  }
  if (filter.status === 'open' && item.status === 'done') {
    return false;
  }
  if (filter.status === 'done' && item.status !== 'done') {
    return false;
  }
  if (filter.status === 'issue' && !['stale', 'missing', 'fuzzy'].includes(item.resolveStatus)) {
    return false;
  }
  return true;
}

function resetFilters() {
  filter = { text: '', group: '', status: '' };
  $('search').value = '';
  $('groupFilter').value = '';
  for (const chip of $('statusFilter').querySelectorAll('button')) {
    chip.classList.toggle('active', !chip.dataset.status);
  }
}

function displayDepths(items) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const depths = new Map();
  const resolve = (item, guard) => {
    if (depths.has(item.id)) {
      return depths.get(item.id);
    }
    if (!item.parentId || !byId.has(item.parentId) || guard.has(item.id)) {
      depths.set(item.id, 0);
      return 0;
    }
    guard.add(item.id);
    const d = Math.min(resolve(byId.get(item.parentId), guard) + 1, 8);
    depths.set(item.id, d);
    return d;
  };
  for (const item of items) {
    resolve(item, new Set());
  }
  return depths;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

function rowOf(id) {
  return $('list').children.find((node) => node.dataset && node.dataset.id === id);
}

function scrollRowTo(row, center) {
  if (!row) {
    return;
  }
  const list = $('list');
  if (!list || !row.getBoundingClientRect || !list.getBoundingClientRect) {
    if (row.scrollIntoView) {
      row.scrollIntoView({ block: center ? 'center' : 'nearest' });
    }
    return;
  }
  const apply = () => {
    const r = row.getBoundingClientRect();
    const l = list.getBoundingClientRect();
    if (!l.height) {
      return;
    }
    if (center) {
      list.scrollTop = Math.max(0, list.scrollTop + (r.top - l.top) - Math.max(8, (l.height - r.height) / 3));
    } else if (r.top < l.top || r.bottom > l.bottom) {
      list.scrollTop = Math.max(0, list.scrollTop + (r.top - l.top) - 8);
    }
  };
  apply();
  // 侧栏刚被 focus 时布局可能还没稳定，补两次
  setTimeout(apply, 80);
  setTimeout(apply, 260);
}

function renderedIds() {
  const ids = [];
  for (const row of $('list').children) {
    if (row.dataset && row.dataset.id) {
      ids.push(row.dataset.id);
    }
  }
  return ids;
}

function applyExpanded(scrollId) {
  const list = $('list');
  for (const row of list.children) {
    if (!row.dataset || !row.dataset.id) {
      continue;
    }
    const open = expandAll || expandedIds.has(row.dataset.id);
    row.classList.toggle('expanded', open);
    const detail = row.querySelector ? row.querySelector('.detail') : null;
    if (detail) {
      detail.classList.toggle('hidden', !open);
    }
  }
  const toggle = $('toggleAll');
  if (toggle) {
    const anyOpen = expandAll || expandedIds.size > 0;
    toggle.textContent = anyOpen ? '⌃' : '⌄';
    toggle.title = anyOpen ? '收起全部详情' : '展开全部详情';
  }
  if (scrollId) {
    const row = rowOf(scrollId);
    if (row) {
      scrollRowTo(row, true);
    }
  }
}

function isOpen(id) {
  return expandAll || expandedIds.has(id);
}

function expandItem(id) {
  if (expandAll) {
    applyExpanded(id);
    return;
  }
  expandedIds.add(id);
  applyExpanded(id);
}

function toggleItem(id) {
  if (expandAll) {
    // 全部展开时点某一条：其余保持展开，只收起被点的这一条
    expandAll = false;
    expandedIds = new Set(renderedIds());
    expandedIds.delete(id);
    applyExpanded();
    return;
  }
  if (expandedIds.has(id)) {
    expandedIds.delete(id);
    applyExpanded();
  } else {
    expandedIds.add(id);
    applyExpanded(id);
  }
}

function toggleAll() {
  if (expandAll || expandedIds.size > 0) {
    expandAll = false;
    expandedIds.clear();
  } else {
    expandAll = true;
    expandedIds.clear();
  }
  applyExpanded();
}

function closeContextMenu() {
  $('ctxMenu').classList.add('hidden');
}

function openContextMenu(x, y, item) {
  if (rowClickTimer) {
    clearTimeout(rowClickTimer);
    rowClickTimer = null;
  }
  const menu = $('ctxMenu');
  menu.textContent = '';
  const add = (label, handler) => {
    const btn = el('button', 'ctx-item', label);
    btn.onclick = (e) => {
      e.stopPropagation();
      closeContextMenu();
      handler();
    };
    menu.append(btn);
  };
  const sep = () => menu.append(el('div', 'ctx-sep'));

  if (item.status !== 'done') {
    add('标记已读', () => post({ type: 'status', id: item.id, status: 'done' }));
  }
  if (item.status !== 'todo') {
    add('标记未读', () => post({ type: 'status', id: item.id, status: 'todo' }));
  }
  if (item.status !== 'reading') {
    add('标记在读', () => post({ type: 'status', id: item.id, status: 'reading' }));
  }
  sep();
  add(isOpen(item.id) ? '收起详情' : '展开详情', () => toggleItem(item.id));
  add('编辑', () => openEdit(item));
  sep();
  add('删除', () => post({ type: 'delete', id: item.id }));

  menu.classList.remove('hidden');
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;
  if (menu.getBoundingClientRect && typeof window !== 'undefined' && typeof window.innerWidth === 'number') {
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - rect.width - 8))}px`;
    menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - rect.height - 8))}px`;
  }
}

function render() {
  const list = $('list');
  const empty = $('empty');
  list.textContent = '';
  activeEl = null;

  if (!uiState.initialized) {
    empty.classList.remove('hidden');
    $('activeHint').classList.add('hidden');
    empty.textContent = '';
    empty.append(
      el('div', null, '这个工作区还没有 CodeMark 笔记。'),
      el('div', null, '初始化会在 .vscode/.codemark/ 下建立 bookmarks.jsonl、skills.md 和一个示例分组。'),
    );
    const btn = el('button', null, '初始化');
    btn.onclick = () => post({ type: 'init' });
    empty.append(btn);
    $('stats').textContent = '';
    return;
  }

  const items = uiState.items.filter(matches);
  const depths = displayDepths(items);

  for (const id of [...expandedIds]) {
    if (!uiState.items.some((item) => item.id === id)) {
      expandedIds.delete(id);
    }
  }

  const activeItem = uiState.items.find((item) => item.id === uiState.activeId);
  const activeVisible = items.some((item) => item.id === uiState.activeId);
  const hint = $('activeHint');
  hint.textContent = '';
  if (activeItem && !activeVisible) {
    hint.classList.remove('hidden');
    hint.append(el('span', null, `当前选中「${activeItem.label}」被筛选隐藏 `));
    const show = el('button', 'link', '显示');
    show.onclick = () => {
      resetFilters();
      render();
    };
    hint.append(show);
  } else {
    hint.classList.add('hidden');
  }

  if (items.length === 0) {
    empty.classList.remove('hidden');
    empty.textContent = '';
    empty.append(
      el('div', null, uiState.items.length === 0 ? '还没有书签。' : '没有匹配的书签。'),
      el('div', null, '在编辑器里把光标放到关键行，按 Ctrl+Alt+K（Mac 为 Cmd+Alt+K）。'),
    );
    const btn = el('button', null, '在当前行添加');
    btn.onclick = () => post({ type: 'add', groupId: filter.group || undefined });
    empty.append(btn);
  } else {
    empty.classList.add('hidden');
  }

  const groups = uiState.groups.length > 0 ? uiState.groups : [{ id: 'inbox', name: '未分类', color: '#888' }];
  for (const group of groups) {
    const groupItems = items.filter((i) => i.group === group.id);
    if (groupItems.length === 0) {
      continue;
    }
    const head = el('div', 'group-head');
    const arrow = el('span', 'collapsed-arrow', collapsed[group.id] ? '▸' : '▾');
    const swatch = el('span', 'swatch');
    swatch.style.background = group.color;
    const count = el('span', 'count', String(groupItems.length));
    head.append(arrow, swatch, el('span', null, group.name), count);
    head.onclick = () => {
      collapsed[group.id] = !collapsed[group.id];
      render();
    };
    list.append(head);
    if (collapsed[group.id]) {
      continue;
    }
    for (const item of groupItems) {
      list.append(renderItem(item, depths.get(item.id) || 0));
    }
  }

  if (activeEl && uiState.activeId !== lastActiveId) {
    scrollRowTo(activeEl, false);
  }
  if (activeEl || !uiState.activeId) {
    lastActiveId = uiState.activeId;
  }
  applyExpanded();

  const stats = uiState.stats || {};
  $('stats').textContent = `${stats.total || 0} 条 · 已读 ${stats.done || 0} · 待修复 ${stats.stale || 0}`;

  const banner = $('banner');
  if (uiState.errors && uiState.errors.length > 0) {
    banner.classList.remove('hidden');
    banner.textContent = `解析告警 ${uiState.errors.length} 条：${uiState.errors[0]}`;
  } else {
    banner.classList.add('hidden');
  }
}

function renderItem(item, depth) {
  const row = el('div', 'item');
  if (item.id === uiState.activeId) {
    row.classList.add('selected');
  }
  if (isOpen(item.id)) {
    row.classList.add('expanded');
  }
  row.dataset.id = item.id;
  row.style.paddingLeft = `${8 + depth * 13}px`;
  if (item.id === uiState.activeId) {
    activeEl = row;
  }

  const row1 = el('div', 'row1');
  const dot = el('span', `dot ${item.status}`);
  if (['stale', 'missing'].includes(item.resolveStatus)) {
    dot.classList.add('issue');
  }
  dot.onclick = (e) => {
    e.stopPropagation();
    const next = item.status === 'done' ? 'todo' : item.status === 'todo' ? 'reading' : 'done';
    post({ type: 'status', id: item.id, status: next });
  };

  const label = el('span', item.status === 'done' ? 'label done' : 'label', item.label);
  dot.title =
    item.status === 'done' ? '已读（点击切换）' : item.status === 'reading' ? '在读（点击切换）' : '未读（点击切换）';
  row1.append(dot, label);

  if (item.source === 'ai') {
    const ai = el('span', 'badge ai', 'AI');
    ai.title = '由 AI 写入';
    row1.append(ai);
  }
  if (item.confidence === 'low') {
    const low = el('span', 'badge low', '?');
    low.title = 'AI 标注为低置信度，建议人工复核';
    row1.append(low);
  }
  if (item.status === 'done') {
    row1.append(el('span', 'badge done', '已读'));
  } else if (item.status === 'reading') {
    row1.append(el('span', 'badge reading', '在读'));
  }
  if (item.resolvedLine !== item.line) {
    const delta = item.resolvedLine - item.line;
    const drift = el('span', 'badge drift', `${delta > 0 ? '+' : ''}${delta}`);
    drift.title = `行号漂移 ${delta > 0 ? '+' : ''}${delta}：原行 ${item.line}，当前解析到 ${item.resolvedLine}`;
    row1.append(drift);
  } else if (item.resolveStatus === 'fuzzy') {
    const fuzzy = el('span', 'badge drift', '?');
    fuzzy.title = '模糊命中：该行内容有改动，建议校验后重新锚定';
    row1.append(fuzzy);
  }

  const actions = el('div', 'actions');
  const mkAction = (text, title, handler) => {
    const b = el('button', null, text);
    b.title = title;
    b.onclick = (e) => {
      e.stopPropagation();
      handler();
    };
    return b;
  };
  actions.append(
    mkAction('＋', '添加子节点', () => post({ type: 'add', parentId: item.id, groupId: item.group })),
    mkAction('✎', '编辑', () => openEdit(item)),
    mkAction('×', '删除（可从“恢复已删除”找回）', () => post({ type: 'delete', id: item.id })),
  );
  row1.append(actions);

  const row2 = el('div', 'row2');
  const path = el('span', 'path', `${basename(item.file)}:${item.resolvedLine}`);
  path.title = `${item.file}:${item.resolvedLine}`;
  row2.append(path);
  if (item.tags.length > 0) {
    const tags = el('span', 'tags');
    for (const tag of item.tags.slice(0, 4)) {
      tags.append(el('span', 'tag', `#${tag}`));
    }
    row2.append(tags);
  }
  if (item.refLabel) {
    const ref = el('span', 'badge ref', item.refLabel);
    ref.title = item.ref?.kind === 'commit' ? `绑定 Commit ${item.ref.name}` : `绑定分支 ${item.ref?.name || ''}`;
    row2.append(ref);
  }
  if (item.error) {
    const err = el('span', 'tag', '读取失败');
    err.style.color = 'var(--vscode-errorForeground, #f14c4c)';
    err.title = item.error;
    row2.append(err);
  }
  if (item.resolveStatus === 'stale' || item.resolveStatus === 'missing') {
    const warn = el('span', 'tag', item.resolveText);
    warn.style.color = 'var(--vscode-errorForeground, #f14c4c)';
    if (item.error) {
      warn.title = item.error;
    }
    row2.append(warn);
  }

  row.append(row1, row2);
  if (item.summary) {
    row.append(el('div', 'summary', item.summary));
  }

  const detail = el('div', 'detail hidden');
  detail.append(el('div', 'detail-label', item.label));
  if (item.summary) {
    detail.append(el('div', 'detail-summary', item.summary));
  }
  if (item.detail) {
    detail.append(el('div', 'detail-body', item.detail));
  }
  const meta = el('div', 'detail-meta');
  const statusLabel = { done: '已读', reading: '在读', todo: '未读' }[item.status] || item.status;
  meta.append(el('span', null, `${item.file}:${item.resolvedLine} · ${statusLabel}`));
  if (item.refLabel) {
    meta.append(el('span', null, ` · ${item.refLabel}`));
  }
  if (item.tags.length > 0) {
    meta.append(el('span', null, ` · ${item.tags.map((t) => `#${t}`).join(' ')}`));
  }
  if (item.source === 'ai') {
    meta.append(el('span', null, ' · AI 写入'));
  }
  if (item.resolvedLine !== item.line) {
    const delta = item.resolvedLine - item.line;
    meta.append(el('span', null, ` · 行号漂移 ${delta > 0 ? '+' : ''}${delta}（原 ${item.line}）`));
  }
  detail.append(meta);
  if (item.error) {
    detail.append(el('div', 'detail-error', item.error));
  }
  detail.addEventListener('click', (e) => e.stopPropagation());
  row.append(detail);

  row.onclick = () => {
    // 单击跳代码；延迟 250ms，给双击留出取消窗口
    if (rowClickTimer) {
      clearTimeout(rowClickTimer);
    }
    rowClickTimer = setTimeout(() => {
      rowClickTimer = null;
      uiState.activeId = item.id;
      post({ type: 'reveal', id: item.id });
    }, 250);
  };
  row.addEventListener('dblclick', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (rowClickTimer) {
      clearTimeout(rowClickTimer);
      rowClickTimer = null;
    }
    toggleItem(item.id);
  });
  row.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openContextMenu(e.clientX || 0, e.clientY || 0, item);
  });
  return row;
}

function openEdit(item) {
  editingId = item.id;
  dirtyForm = false;
  $('modalTitle').textContent = '编辑书签';
  $('f-label').value = item.label || '';
  $('f-summary').value = item.summary || '';
  $('f-detail').value = item.detail || '';
  $('f-tags').value = (item.tags || []).join(', ');
  $('f-status').value = item.status || 'todo';
  const ref = item.ref;
  $('f-ref-kind').value = ref ? ref.kind : '';
  $('f-ref-name').value = ref ? ref.name : '';
  $('f-ref-name').disabled = !ref;
  $('f-anchor').textContent = `锚点：${item.file}:${item.line}（解析到 ${item.resolvedLine}，${item.resolveText}）`;

  const groupSelect = $('f-group');
  groupSelect.textContent = '';
  for (const g of uiState.groups) {
    const opt = document.createElement('option');
    opt.value = g.id;
    opt.textContent = g.name;
    groupSelect.append(opt);
  }
  groupSelect.value = item.group;

  const parentSelect = $('f-parent');
  parentSelect.textContent = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = '（无，作为根节点）';
  parentSelect.append(none);
  const banned = descendantsOf(item.id);
  banned.add(item.id);
  for (const candidate of uiState.items) {
    if (banned.has(candidate.id)) {
      continue;
    }
    const opt = document.createElement('option');
    opt.value = candidate.id;
    opt.textContent = `${'　'.repeat(candidate.depth || 0)}${candidate.label}`;
    parentSelect.append(opt);
  }
  parentSelect.value = item.parentId || '';

  $('modal').classList.remove('hidden');
}

function closeModal() {
  $('modal').classList.add('hidden');
  editingId = null;
  dirtyForm = false;
}

function saveEdit() {
  if (!editingId) {
    return;
  }
  const label = $('f-label').value.trim();
  if (!label) {
    $('f-label').focus();
    return;
  }
  const kindSel = $('f-ref-kind').value;
  const refName = $('f-ref-name').value.trim();
  let ref = null;
  if (kindSel || refName) {
    if (!refName) {
      $('f-anchor').textContent = '绑定了分支/Commit 就必须填名称；留空请选“当前工作区”';
      return;
    }
    const kind =
      kindSel === 'commit' || (!kindSel && /^[0-9a-f]{6,40}$/i.test(refName)) ? 'commit' : 'branch';
    if (kind === 'commit' && !/^[0-9a-f]{6,40}$/i.test(refName)) {
      $('f-anchor').textContent = 'Commit 需要至少 6 位十六进制';
      return;
    }
    ref = { kind, name: refName };
  }
  const patch = {
    label,
    summary: $('f-summary').value.trim(),
    detail: $('f-detail').value.trim(),
    group: $('f-group').value,
    status: $('f-status').value,
    tags: $('f-tags')
      .value.split(/[,，]/)
      .map((t) => t.trim())
      .filter(Boolean),
    parentId: $('f-parent').value || null,
    ref,
  };
  post({ type: 'update', id: editingId, patch });
  closeModal();
}

function bind() {
  $('search').addEventListener('input', (e) => {
    filter.text = e.target.value;
    render();
  });
  $('groupFilter').addEventListener('change', (e) => {
    filter.group = e.target.value;
    render();
  });
  $('toggleAll').addEventListener('click', toggleAll);
  $('fetchRefs').addEventListener('click', () =>
    post({ type: 'fetchRefs', groupId: filter.group || undefined }),
  );
  $('checkoutMode').addEventListener('change', (e) =>
    post({ type: 'checkoutMode', value: e.target.checked }),
  );
  document.addEventListener('click', closeContextMenu);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeContextMenu();
    }
  });
  $('list').addEventListener('scroll', closeContextMenu);
  $('f-ref-kind').addEventListener('change', (e) => {
    const kind = e.target.value;
    $('f-ref-name').disabled = !kind;
    if (!kind) {
      $('f-ref-name').value = '';
    }
  });
  $('statusFilter').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-status]');
    if (!btn) {
      return;
    }
    filter.status = btn.dataset.status;
    for (const chip of $('statusFilter').querySelectorAll('button')) {
      chip.classList.toggle('active', chip === btn);
    }
    render();
  });
  $('add').onclick = () => post({ type: 'add', groupId: filter.group || undefined });
  $('validate').onclick = () => post({ type: 'validate' });
  $('export').onclick = () => post({ type: 'export' });
  $('undo').onclick = () => post({ type: 'undo' });
  $('redo').onclick = () => post({ type: 'redo' });

  $('importOpen').onclick = async () => {
    $('importModal').classList.remove('hidden');
    $('importText').value = '';
    try {
      const text = await navigator.clipboard.readText();
      if (text && text.trim().startsWith('{')) {
        $('importText').value = text;
      }
    } catch {
      /* 剪贴板不可读时留空 */
    }
  };
  $('i-cancel').onclick = () => $('importModal').classList.add('hidden');
  $('i-apply').onclick = () => {
    const text = $('importText').value;
    if (!text.trim()) {
      return;
    }
    post({ type: 'import', text });
    $('importModal').classList.add('hidden');
  };

  $('m-cancel').onclick = closeModal;
  $('m-save').onclick = saveEdit;
  $('modal').addEventListener('click', (e) => {
    if (e.target === $('modal')) {
      closeModal();
    }
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      $('search').focus();
      $('search').select();
    }
    if (e.key === 'Escape') {
      closeModal();
      $('importModal').classList.add('hidden');
    }
  });
}

window.addEventListener('message', (event) => {
  const message = event.data;
  if (message.type !== 'state') {
    return;
  }
  uiState = message;
  const checkoutBox = $('checkoutMode');
  if (checkoutBox) {
    checkoutBox.checked = Boolean(message.checkoutMode);
  }
  const checkoutBar = $('checkoutBar');
  if (checkoutBar) {
    checkoutBar.classList.toggle('active', Boolean(message.checkoutMode));
  }
  if (message.activeId && message.activeId !== lastActiveId) {
    const active = (message.items || []).find((item) => item.id === message.activeId);
    if (active && collapsed[active.group]) {
      collapsed[active.group] = false;
    }
  }
  if (message.expandToken && message.expandToken !== lastExpandToken) {
    lastExpandToken = message.expandToken;
    if (message.expandId) {
      expandedIds.add(message.expandId);
      pendingScrollId = message.expandId;
    }
    const target = (message.items || []).find((item) => item.id === message.expandId);
    if (target && collapsed[target.group]) {
      collapsed[target.group] = false;
    }
  }
  const groupFilter = $('groupFilter');
  const current = groupFilter.value;
  groupFilter.textContent = '';
  const all = document.createElement('option');
  all.value = '';
  all.textContent = '全部分组';
  groupFilter.append(all);
  for (const g of uiState.groups) {
    const opt = document.createElement('option');
    opt.value = g.id;
    opt.textContent = g.name;
    groupFilter.append(opt);
  }
  groupFilter.value = current;
  filter.group = groupFilter.value;
  render();
});

bind();
post({ type: 'ready' });
