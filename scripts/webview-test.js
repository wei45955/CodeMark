/* eslint-disable no-console */
/** 用极简 DOM 跑 media/main.js，验证状态渲染、过滤和消息发送不抛异常。 */
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class El {
  constructor(tag = 'div') {
    this.tagName = tag;
    this.children = [];
    this.style = {};
    this.dataset = {};
    this.listeners = {};
    this._text = '';
    this.title = '';
    this.value = '';
    const classes = new Set();
    Object.defineProperty(this, 'className', {
      get: () => [...classes].join(' '),
      set: (value) => {
        classes.clear();
        String(value || '')
          .split(/\s+/)
          .filter(Boolean)
          .forEach((name) => classes.add(name));
      },
    });
    this.classList = {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      toggle: (name, force) => {
        const on = force === undefined ? !classes.has(name) : force;
        if (on) classes.add(name);
        else classes.delete(name);
        return on;
      },
      contains: (name) => classes.has(name),
    };
  }
  set textContent(value) {
    this._text = value === undefined || value === null ? '' : String(value);
    this.children = [];
  }
  get textContent() {
    return this._text;
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  appendChild(node) {
    this.children.push(node);
    return node;
  }
  addEventListener(type, fn) {
    this.listeners[type] = fn;
  }
  querySelector(selector) {
    const classes = selector.startsWith('.') ? selector.slice(1).split('.').filter(Boolean) : [];
    const walk = (node) => {
      for (const child of node.children) {
        if (classes.length > 0 && classes.every((name) => child.classList.contains(name))) {
          return child;
        }
        const found = walk(child);
        if (found) {
          return found;
        }
      }
      return null;
    };
    return walk(this);
  }
  querySelectorAll() {
    return [];
  }
  closest() {
    return null;
  }
  setAttribute() {}
  focus() {}
  select() {}
  scrollIntoView() {
    this.scrolledIntoView = true;
  }
  dispatch(type, event = {}) {
    if (this.listeners[type]) this.listeners[type]({ target: this, ...event });
  }
}

const ids = new Map();
const document = {
  getElementById(id) {
    if (!ids.has(id)) ids.set(id, new El());
    return ids.get(id);
  },
  createElement(tag) {
    return new El(tag);
  },
  addEventListener() {},
};

const posted = [];
const listeners = {};
const sandbox = {
  console,
  setTimeout,
  clearTimeout,
  document,
  navigator: { clipboard: { readText: async () => '' } },
  acquireVsCodeApi: () => ({ postMessage: (m) => posted.push(m) }),
  window: {
    addEventListener(type, fn) {
      listeners[type] = fn;
    },
  },
};
vm.createContext(sandbox);
const code = fs.readFileSync(path.join(__dirname, '..', 'media', 'main.js'), 'utf8');
vm.runInContext(code, sandbox);

assert.deepEqual(posted[0], { type: 'ready' }, '加载后应发送 ready');

const state = {
  type: 'state',
  initialized: true,
  activeId: 'a',
  expandId: 'a',
  expandToken: 1,
  checkoutMode: true,
  groups: [
    { id: 'data-plane', name: '数据面', color: '#4E9A06', order: 1 },
    { id: 'troubleshooting', name: '排查常见位置', color: '#C4A000', order: 2 },
  ],
  tags: ['入口', '实现'],
  errors: [],
  stats: { total: 3, done: 1, stale: 0 },
  items: [
    {
      id: 'a',
      label: 'Action 总分发',
      summary: '入口',
      detail: '详细说明 A',
      group: 'data-plane',
      groupName: '数据面',
      color: '#4E9A06',
      tags: ['入口'],
      status: 'reading',
      parentId: null,
      depth: 0,
      file: 'sandhub/internal/api/handlers/api.go',
      line: 1009,
      resolvedLine: 1009,
      resolveStatus: 'exact',
      resolveText: '精确',
      delta: 0,
      scope: ['func handleSystemRequest', 'switch systemRequest.Action'],
      source: 'human',
    },
    {
      id: 'b',
      label: '实现',
      summary: '',
      ref: { kind: 'branch', name: 'feat/x' },
      refLabel: '⎇ feat/x',
      group: 'data-plane',
      groupName: '数据面',
      color: '#4E9A06',
      tags: ['实现'],
      status: 'done',
      parentId: 'a',
      depth: 1,
      file: 'sandhub/internal/api/handlers/event.go',
      line: 20,
      resolvedLine: 24,
      resolveStatus: 'moved',
      resolveText: '已漂移',
      delta: 4,
      scope: [],
      source: 'ai',
      confidence: 'low',
    },
  ],
};

listeners.message({ data: state });

const list = document.getElementById('list');
assert.ok(list.children.length >= 3, `列表应有分组头和条目，实际 ${list.children.length}`);

const empty = document.getElementById('empty');
assert.ok(empty.classList.contains('hidden'), '有条目时应隐藏空状态');

const activeRow = list.children.find((c) => c.dataset && c.dataset.id === 'a');
assert.ok(document.getElementById('checkoutMode').checked, '检出模式应回显');
assert.ok(
  document.getElementById('checkoutBar').classList.contains('active'),
  '检出模式开启时应有醒目样式',
);
document.getElementById('checkoutMode').dispatch('change', { target: { checked: false } });
assert.ok(
  posted.some((m) => m.type === 'checkoutMode' && m.value === false),
  '取消检出模式应发送消息',
);
assert.ok(activeRow, '应渲染出 activeId 对应行');
assert.ok(activeRow.classList.contains('selected'), 'activeId 对应行应高亮');
assert.ok(activeRow.scrolledIntoView, 'activeId 变化时应滚到可见区域');

assert.ok(activeRow.classList.contains('expanded'), 'expandId 对应行应展开');
const detail = activeRow.querySelector('.detail');
assert.ok(detail && !detail.classList.contains('hidden'), '详情区应可见');
assert.ok(detail.children.length >= 2, '详情区应包含摘要/正文');

const rowB = list.children.find((c) => c.dataset && c.dataset.id === 'b');
const refBadge = rowB.querySelector('.badge.ref');
assert.ok(refBadge && refBadge.textContent.includes('feat/x'), '应显示 ref 徽标');

// 右键菜单：标记已读
activeRow.dispatch('contextmenu', {
  clientX: 10,
  clientY: 10,
  preventDefault() {},
  stopPropagation() {},
});
const menu = document.getElementById('ctxMenu');
assert.ok(!menu.classList.contains('hidden'), '右键应打开上下文菜单');
const readBtn = menu.children.find((node) => node.textContent === '标记已读');
assert.ok(readBtn, '右键菜单应有标记已读');
readBtn.onclick({ stopPropagation() {} });
assert.ok(
  posted.some((m) => m.type === 'status' && m.id === 'a' && m.status === 'done'),
  '标记已读应发送 status=done',
);
assert.ok(menu.classList.contains('hidden'), '点击后菜单应关闭');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

(async () => {
  document.getElementById('stats').textContent.includes('3 条');

  // 顶部按钮：有展开项时先收起全部，再点展开全部
  const toggleAllBtn = document.getElementById('toggleAll');
  toggleAllBtn.dispatch('click');
  assert.ok(!activeRow.classList.contains('expanded'), '有展开项时点顶部按钮应收起全部');
  toggleAllBtn.dispatch('click');
  assert.ok(activeRow.classList.contains('expanded'), '无展开项时点顶部按钮应展开全部');
  assert.ok(rowB.classList.contains('expanded'), '展开全部应覆盖其它条目');
  toggleAllBtn.dispatch('click');
  assert.ok(!activeRow.classList.contains('expanded'), '再点应收起全部');

  // hover 不再展开
  activeRow.dispatch('mouseenter');
  await sleep(1600);
  assert.ok(!activeRow.classList.contains('expanded'), 'hover 不应再展开');

  const dbl = { preventDefault() {}, stopPropagation() {} };

  // 多条独立展开：先双击 a，再双击 b，两条都保持展开
  activeRow.dispatch('dblclick', dbl);
  assert.ok(activeRow.classList.contains('expanded'), '双击 a 应展开');
  rowB.dispatch('dblclick', dbl);
  assert.ok(activeRow.classList.contains('expanded'), '展开 b 不应收起 a');
  assert.ok(rowB.classList.contains('expanded'), 'b 应展开');
  rowB.dispatch('dblclick', dbl);
  assert.ok(!rowB.classList.contains('expanded'), '再次双击 b 应只收起 b');
  assert.ok(activeRow.classList.contains('expanded'), '收起 b 不应影响 a');

  // 单击只跳转，不改变展开状态
  const revealsBefore = posted.filter((m) => m.type === 'reveal').length;
  activeRow.onclick();
  assert.ok(activeRow.classList.contains('expanded'), '单击不应收起');
  await sleep(300);
  assert.equal(posted.filter((m) => m.type === 'reveal').length, revealsBefore + 1, '单击应发送 reveal');
  assert.ok(
    posted.some((m) => m.type === 'reveal' && m.id === 'a' && m.preserveFocus !== true),
    '单击应把焦点交给代码编辑器',
  );

  // 双击展开/收起
  activeRow.dispatch('dblclick', dbl);
  assert.ok(!activeRow.classList.contains('expanded'), '双击已展开条目应收起');
  activeRow.dispatch('dblclick', dbl);
  assert.ok(activeRow.classList.contains('expanded'), '双击未展开条目应展开');

  // 点击添加按钮应发消息
  document.getElementById('add').onclick();
  assert.ok(posted.some((m) => m.type === 'add'), '添加按钮应发送 add');

  // 搜索过滤
  document.getElementById('search').value = 'event.go';
  document.getElementById('search').dispatch('input', { target: { value: 'event.go' } });
  assert.ok(list.children.length < 4, '搜索应过滤掉不匹配项');
  assert.ok(
    !document.getElementById('activeHint').classList.contains('hidden'),
    '当前选中项被筛选隐藏时应给出提示',
  );

  console.log('webview 渲染测试通过');
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
