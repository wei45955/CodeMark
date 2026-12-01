export type BookmarkStatus = 'todo' | 'reading' | 'done';
export type BookmarkSource = 'human' | 'ai';

export interface GitRef {
  kind: 'branch' | 'commit';
  name: string;
}

export interface Anchor {
  /** 工作区相对路径，统一使用 / */
  file: string;
  /** 1-based */
  line: number;
  /** 锚点行去掉首尾空白后的原文 */
  text: string;
  /** 锚点前若干行（去掉首尾空白，保留顺序） */
  before?: string[];
  /** 锚点后若干行 */
  after?: string[];
  /** 所在符号，如 handleDescribeEventCenterEvents */
  symbol?: string;
  /** 结构面包屑，如 ["func handleSystemRequest", "switch systemRequest.Action", "case DescribeEventCenterEvents"] */
  scope?: string[];
  /** 绑定到某个分支或 commit；没有则使用当前工作区文件 */
  ref?: GitRef;
}

export interface Bookmark {
  v: 1;
  id: string;
  group: string;
  tags: string[];
  label: string;
  summary?: string;
  detail?: string;
  status: BookmarkStatus;
  role?: 'entry' | 'impl' | 'op' | 'note';
  parentId?: string | null;
  order?: number;
  anchor: Anchor;
  source: BookmarkSource;
  /** AI 写入时可用 low 表示"没把握，请人工确认" */
  confidence?: 'high' | 'low';
  createdAt: string;
  updatedAt: string;
}

export interface Group {
  id: string;
  name: string;
  color: string;
  order: number;
}

export interface Config {
  v: 1;
  groups: Group[];
  tags: string[];
  lastGroup?: string;
}

export type ResolveStatus = 'exact' | 'moved' | 'fuzzy' | 'stale' | 'missing';

export interface Resolution {
  status: ResolveStatus;
  /** 解析后的行号，1-based */
  line: number;
  delta: number;
  score: number;
  /** ref 读取失败、锚点未命中等明确原因 */
  error?: string;
}

export const DEFAULT_GROUP = 'inbox';

export const DEFAULT_CONFIG: Config = {
  v: 1,
  groups: [
    { id: 'inbox', name: '未分类', color: '#8A8A8A', order: 1 },
    { id: 'data-plane', name: '数据面', color: '#4E9A06', order: 2 },
    { id: 'troubleshooting', name: '排查常见位置', color: '#C4A000', order: 3 },
  ],
  tags: ['入口', '实现', '存储', '出站', '易错'],
};
