/* eslint-disable no-console */
const assert = require('node:assert');
const { parseBookmarks, serializeBookmarks, parseConfig } = require('../out/schema');
const { resolveAnchor, similarity } = require('../out/anchors');
const { arrange } = require('../out/arrange');
const { pushEntry, undoIndex, redoIndex, emptyIndex } = require('../out/history');
const {
  buildSkillsMd,
  buildOutlineIndex,
  buildGroupOutline,
  buildReport,
  buildAiPrompt,
  groupFileName,
  hashText,
  skillsState,
} = require('../out/aiDocs');

function test(name, fn) {
  try {
    fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`FAIL  ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

const sampleLines = [
  'package handlers',
  '',
  '// 根据Action分发请求',
  'switch systemRequest.Action {',
  'case "DescribeEventCenterEvents":',
  '\th.handleDescribeEventCenterEvents(c)',
  '',
  'case "Other":',
  '\th.handleOther(c)',
  '}',
];

const baseAnchor = {
  file: 'api.go',
  line: 6,
  text: 'h.handleDescribeEventCenterEvents(c)',
  before: ['switch systemRequest.Action {', 'case "DescribeEventCenterEvents":'],
  after: [''],
};

console.log('schema');
test('解析正常行并补齐默认值', () => {
  const content = JSON.stringify({
    v: 1,
    id: 'bm-a',
    label: '测试',
    anchor: { file: 'a.go', line: 3, text: 'x' },
  });
  const parsed = parseBookmarks(content);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.bookmarks.length, 1);
  assert.equal(parsed.bookmarks[0].group, 'inbox');
  assert.equal(parsed.bookmarks[0].status, 'todo');
  assert.deepEqual(parsed.bookmarks[0].tags, []);
});

test('坏行只报错不中断', () => {
  const parsed = parseBookmarks('{"id":"a"\n' + JSON.stringify({ id: 'b', label: 'b', anchor: { file: 'b.go', line: 1, text: 'b' } }));
  assert.equal(parsed.errors.length, 1);
  assert.equal(parsed.bookmarks.length, 1);
});

test('重复 id 被跳过', () => {
  const line = JSON.stringify({ id: 'dup', label: 'x', anchor: { file: 'a.go', line: 1, text: 'x' } });
  const parsed = parseBookmarks(`${line}\n${line}`);
  assert.equal(parsed.bookmarks.length, 1);
  assert.equal(parsed.errors.length, 1);
});

test('序列化后能读回', () => {
  const parsed = parseBookmarks(
    JSON.stringify({ id: 'bm-x', label: 'x', anchor: { file: 'a.go', line: 1, text: 'x' }, tags: ['t'] }),
  );
  const text = serializeBookmarks(parsed.bookmarks);
  const again = parseBookmarks(text);
  assert.equal(again.bookmarks.length, 1);
  assert.equal(again.bookmarks[0].tags[0], 't');
});

test('config 容错', () => {
  const cfg = parseConfig('{ bad json');
  assert.ok(cfg.groups.length >= 1);
});

console.log('anchors');
test('T0 精确命中', () => {
  const r = resolveAnchor(sampleLines, baseAnchor);
  assert.equal(r.status, 'exact');
  assert.equal(r.line, 6);
});

test('T1 附近漂移并可自愈', () => {
  const shifted = ['// new line 1', '// new line 2', '// new line 3', ...sampleLines];
  const r = resolveAnchor(shifted, baseAnchor);
  assert.equal(r.status, 'moved');
  assert.equal(r.line, 9);
  assert.equal(r.delta, 3);
});

test('T2 全文件唯一匹配', () => {
  const far = [...Array(90).fill('// filler'), '\th.handleDescribeEventCenterEvents(c)'];
  const r = resolveAnchor(far, baseAnchor);
  assert.equal(r.status, 'moved');
  assert.equal(r.line, 91);
});

test('T3 行内容微改仍能模糊命中', () => {
  const edited = [...sampleLines];
  edited[5] = '\th.handleDescribeEventCenterEvents(c) // renamed later';
  const r = resolveAnchor(edited, baseAnchor);
  assert.ok(r.status === 'fuzzy' || r.status === 'moved', `actual ${r.status}`);
  assert.equal(r.line, 6);
});

test('T4 内容彻底变化判定失效', () => {
  const edited = sampleLines.map((line, i) => (i === 5 ? '\treturn nil' : line));
  const r = resolveAnchor(edited, baseAnchor);
  assert.equal(r.status, 'stale');
});

test('相似度为 1 与 0 的边界', () => {
  assert.equal(similarity('abc', 'abc'), 1);
  assert.equal(similarity('a', 'b'), 0);
});

console.log('arrange');
test('父子按 order 排序并计算深度', () => {
  const now = new Date().toISOString();
  const mk = (id, parentId, order) => ({
    v: 1,
    id,
    group: 'g',
    tags: [],
    label: id,
    status: 'todo',
    parentId,
    order,
    anchor: { file: 'a.go', line: 1, text: 'x' },
    source: 'human',
    createdAt: now,
    updatedAt: now,
  });
  const arr = arrange([mk('b', 'a', 2), mk('a', null, 1), mk('c', 'a', 1)]);
  assert.deepEqual(arr.ordered.map((x) => x.id), ['a', 'c', 'b']);
  assert.equal(arr.depthOf.get('c'), 1);
});

test('断环不会死循环', () => {
  const now = new Date().toISOString();
  const a = {
    v: 1,
    id: 'a',
    group: 'g',
    tags: [],
    label: 'a',
    status: 'todo',
    parentId: 'b',
    anchor: { file: 'a.go', line: 1, text: 'x' },
    source: 'human',
    createdAt: now,
    updatedAt: now,
  };
  const b = { ...a, id: 'b', label: 'b', parentId: 'a' };
  const arr = arrange([a, b]);
  assert.equal(arr.ordered.length, 2);
});

console.log('history');
test('压栈 / 撤销 / 重做', () => {
  let idx = emptyIndex();
  idx = pushEntry(idx, { snap: 's0', ts: '0', action: '初始' }, 50);
  idx = pushEntry(idx, { snap: 's1', ts: '1', action: '添加' }, 50);
  idx = pushEntry(idx, { snap: 's2', ts: '2', action: '删除' }, 50);
  assert.equal(idx.cursor, 2);
  const u = undoIndex(idx);
  assert.equal(u.entry.snap, 's1');
  const r = redoIndex(u.index);
  assert.equal(r.entry.snap, 's2');
});

test('撤销后新改动丢弃重做分支', () => {
  let idx = emptyIndex();
  idx = pushEntry(idx, { snap: 's0', ts: '0', action: 'a' }, 50);
  idx = pushEntry(idx, { snap: 's1', ts: '1', action: 'b' }, 50);
  idx = undoIndex(idx).index;
  idx = pushEntry(idx, { snap: 's3', ts: '3', action: 'c' }, 50);
  assert.equal(idx.entries.length, 2);
  assert.equal(idx.entries[1].snap, 's3');
});

test('超过上限裁剪并修正 cursor', () => {
  let idx = emptyIndex();
  for (let i = 0; i < 10; i += 1) {
    idx = pushEntry(idx, { snap: `s${i}`, ts: String(i), action: 'x' }, 5);
  }
  assert.equal(idx.entries.length, 5);
  assert.equal(idx.cursor, 4);
});

console.log('aiDocs');
const bookmarks = parseBookmarks(
  [
    {
      id: 'bm-1',
      group: 'data-plane',
      label: '入口',
      summary: '总入口',
      anchor: { file: 'api.go', line: 6, text: 'h.handleDescribeEventCenterEvents(c)' },
    },
    {
      id: 'bm-2',
      group: 'data-plane',
      label: '实现',
      parentId: 'bm-1',
      anchor: { file: 'event.go', line: 20, text: 'func (h *APIHandler) handleDescribeEventCenterEvents(c *gin.Context) {' },
    },
  ]
    .map((x) => JSON.stringify(x))
    .join('\n'),
).bookmarks;

test('skills.md 含关键约束与指纹', () => {
  const skill = buildSkillsMd('.vscode/.codemark');
  assert.ok(skill.startsWith('<!-- codemark-skills:'), '缺少内容指纹');
  assert.ok(skill.includes('只追加'));
  assert.ok(skill.includes('anchor.text'));
  assert.ok(skill.includes('parentId'));
  assert.ok(skill.includes('不要读其它分组'));
  assert.ok(skill.includes('groups/<group-id>.jsonl'));
});

test('skills 指纹能区分 current / outdated / edited', () => {
  const current = buildSkillsMd('.vscode/.codemark');
  assert.equal(skillsState(current, current), 'current');

  const oldBody = '# 旧版契约\n';
  const old = `<!-- codemark-skills:${hashText(oldBody)} -->\n${oldBody}`;
  assert.equal(skillsState(old, current), 'outdated');

  assert.equal(skillsState('# 我手改过\n', current), 'edited');
});

test('分组文件名安全化', () => {
  assert.equal(groupFileName('data-plane'), 'data-plane.jsonl');
  assert.equal(groupFileName('数据面'), 'group.jsonl');
});

test('outline 索引按分组拆开', () => {
  const cfg = parseConfig('{"groups":[{"id":"data-plane","name":"数据面","color":"#4E9A06","order":1}],"tags":[]}');
  const iso = new Date().toISOString();
  const index = buildOutlineIndex(bookmarks, cfg, iso);
  assert.ok(index.includes('数据面'));
  assert.ok(index.includes('outline/data-plane.md'));
  const group = buildGroupOutline(bookmarks, cfg, 'data-plane', iso);
  assert.ok(group.includes('入口'));
  assert.ok(group.includes('  - [ ] **实现**'), group);
});

test('report 只列问题项', () => {
  const resolutions = new Map([
    ['bm-1', { status: 'exact', line: 6, delta: 0, score: 1 }],
    ['bm-2', { status: 'stale', line: 20, delta: 0, score: 0 }],
  ]);
  const payload = JSON.parse(buildReport(bookmarks, resolutions, [], new Date().toISOString()));
  assert.equal(payload.summary.total, 2);
  assert.equal(payload.issues.length, 1);
  assert.equal(payload.issues[0].id, 'bm-2');
  assert.equal(payload.issues[0].group, 'data-plane');
});

test('prompt 只指向目标分组文件', () => {
  const cfg = parseConfig('{"groups":[{"id":"data-plane","name":"数据面","color":"#4E9A06","order":1}],"tags":[]}');
  const prompt = buildAiPrompt(bookmarks, cfg, 'data-plane', '.vscode/.codemark', '梳理事件中心链路');
  assert.ok(prompt.includes('梳理事件中心链路'));
  assert.ok(prompt.includes('data-plane'));
  assert.ok(prompt.includes('api.go:6'));
  assert.ok(prompt.includes('groups/data-plane.jsonl'));
  assert.ok(prompt.includes('不要读其它分组'));
});

console.log(process.exitCode ? '\n有失败用例' : '\n全部通过');
