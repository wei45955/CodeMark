const vscode = acquireVsCodeApi();

let uiState = { initialized: false, groups: [], tags: [], items: [], errors: [], stats: {} };
let filter = { text: '', group: '', status: '' };
let collapsed = {};
let editingId = null;
let dirtyForm = false;
let activeEl = null;
let lastActiveId;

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
    activeEl.scrollIntoView({ block: 'nearest' });
  }
  if (activeEl || !uiState.activeId) {
    lastActiveId = uiState.activeId;
  }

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
  const row = el('div', item.id === uiState.activeId ? 'item selected' : 'item');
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
  dot.title = item.status === 'done' ? '已读（点击切换）' : '未读/在读（点击切换）';
  dot.onclick = (e) => {
    e.stopPropagation();
    const next = item.status === 'done' ? 'todo' : item.status === 'todo' ? 'reading' : 'done';
    post({ type: 'status', id: item.id, status: next });
  };

  const label = el('span', item.status === 'done' ? 'label done' : 'label', item.label);
  label.title = item.label;
  row1.append(dot, label);

  if (item.source === 'ai') {
    row1.append(el('span', 'badge ai', 'AI'));
  }
  if (item.confidence === 'low') {
    row1.append(el('span', 'badge low', '?'));
  }
  if (item.resolvedLine !== item.line) {
    const delta = item.resolvedLine - item.line;
    row1.append(el('span', 'badge drift', `${delta > 0 ? '+' : ''}${delta}`));
  } else if (item.resolveStatus === 'fuzzy') {
    row1.append(el('span', 'badge drift', '?'));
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
  if (item.resolveStatus === 'stale' || item.resolveStatus === 'missing') {
    const warn = el('span', 'tag', item.resolveText);
    warn.style.color = 'var(--vscode-errorForeground, #f14c4c)';
    row2.append(warn);
  }

  row.append(row1, row2);
  if (item.summary) {
    row.append(el('div', 'summary', item.summary));
  }
  const tip = [item.label, item.summary, `${item.file}:${item.resolvedLine}`];
  if (item.scope && item.scope.length > 0) {
    tip.push(item.scope.join(' › '));
  }
  row.title = tip.filter(Boolean).join('\n');
  row.onclick = () => {
    uiState.activeId = item.id;
    render();
    post({ type: 'reveal', id: item.id });
  };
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
  if (message.activeId && message.activeId !== lastActiveId) {
    const active = (message.items || []).find((item) => item.id === message.activeId);
    if (active && collapsed[active.group]) {
      collapsed[active.group] = false;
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
