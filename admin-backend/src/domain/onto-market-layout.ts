import fs from 'node:fs';
import path from 'node:path';
import { ApiError } from './api-error.js';
import { ERROR_CODES } from './error-codes.js';

/** optonto 本体市场的版本布局：本体根目录下 meta.json.active_version 指向 versions/<版本>。 */
export const MARKET_META_FILE = 'meta.json';
export const MARKET_VERSIONS_DIR = 'versions';

export interface MarketOntologyDir {
  /** 生效版本目录；旧布局（无 active_version 字段）为本体根目录 */
  dir: string;
  /** 生效版本号；旧布局为 null */
  version: string | null;
}

function invalid(message: string): ApiError {
  return new ApiError(ERROR_CODES.VALIDATION_FAILED, message);
}

function assertSegment(kind: string, value: string): void {
  if (
    typeof value !== 'string' ||
    value === '' ||
    value.length > 128 ||
    value === '.' ||
    value === '..' ||
    /[/\\]/.test(value) ||
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    throw invalid(`${kind}不合法：${JSON.stringify(value)}`);
  }
}

/** 版本号必须是单个目录名（与 optonto `version_path` 的判据一致） */
function assertVersion(value: unknown, label: string): string {
  if (
    typeof value !== 'string' ||
    value === '' ||
    value.length > 128 ||
    value !== value.trim() ||
    value.endsWith('.') ||
    /[/\\:*?"<>|]/.test(value) ||
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    throw invalid(`本体生效版本目录名不合法（${label}）：${JSON.stringify(value)}`);
  }
  return value;
}

function isSymlink(target: string): boolean {
  return fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
}

/**
 * 解析市场中某本体的生效目录。
 *
 * - `meta.json.active_version` 为字符串 → `本体根/versions/<版本>`；
 * - 显式 `null` → 尚无生效版本（optonto 语义：待构建），不可导入；
 * - 缺 `meta.json` / 无该字段 → 旧布局，沿用本体根目录（兼容存量市场与测试夹具）。
 */
export function resolveMarketOntologyDir(
  root: string,
  scenario: string,
  ontologyDir: string,
): MarketOntologyDir {
  assertSegment('场景名', scenario);
  assertSegment('本体目录名', ontologyDir);
  const base = path.join(root, scenario, ontologyDir);
  const resolvedRoot = path.resolve(root);
  if (!path.resolve(base).startsWith(resolvedRoot + path.sep)) {
    throw invalid(`路径越界（本体市场目录之外）：${scenario}/${ontologyDir}`);
  }

  let meta: unknown;
  try {
    const text = fs.readFileSync(path.join(base, MARKET_META_FILE), 'utf8').replace(/^\uFEFF/, '');
    meta = JSON.parse(text);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { dir: base, version: null };
    throw invalid(`本体市场 meta.json 不可读（${scenario}/${ontologyDir}）：${err instanceof Error ? err.message : String(err)}`);
  }
  if (typeof meta !== 'object' || meta === null || !('active_version' in meta)) {
    return { dir: base, version: null };
  }

  const active = (meta as { active_version: unknown }).active_version;
  if (active === null) {
    throw invalid(`本体尚无生效版本（meta.json.active_version 为 null）：${scenario}/${ontologyDir}`);
  }
  const version = assertVersion(active, `${scenario}/${ontologyDir}`);
  const versionsDir = path.join(base, MARKET_VERSIONS_DIR);
  const dir = path.join(versionsDir, version);
  if (isSymlink(versionsDir) || isSymlink(dir)) {
    throw invalid(`本体版本目录不能是链接：${scenario}/${ontologyDir}/${MARKET_VERSIONS_DIR}/${version}`);
  }
  if (!path.resolve(dir).startsWith(resolvedRoot + path.sep)) {
    throw invalid(`路径越界（本体市场目录之外）：${scenario}/${ontologyDir}`);
  }
  return { dir, version };
}
