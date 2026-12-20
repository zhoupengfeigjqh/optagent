import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../src/domain/api-error.js';
import { ERROR_CODES } from '../../src/domain/error-codes.js';
import { resolveMarketOntologyDir } from '../../src/domain/onto-market-layout.js';

const SCENARIO = '生产调度';
const ONTOLOGY = '原材料采购和库存';

let root: string;

function ontologyRoot(scenario = SCENARIO, ontology = ONTOLOGY): string {
  return path.join(root, scenario, ontology);
}

function writeMeta(content: string, scenario = SCENARIO, ontology = ONTOLOGY): void {
  fs.mkdirSync(ontologyRoot(scenario, ontology), { recursive: true });
  fs.writeFileSync(path.join(ontologyRoot(scenario, ontology), 'meta.json'), content);
}

function errorCodeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    return err instanceof ApiError ? err.code : undefined;
  }
  return undefined;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'market-layout-'));
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('生效版本目录解析（与 optonto active_dir 契约一致）', () => {
  it('active_version 为字符串 → versions/<版本>', () => {
    writeMeta(JSON.stringify({ active_version: 'v1.1', name: ONTOLOGY }));

    expect(resolveMarketOntologyDir(root, SCENARIO, ONTOLOGY)).toEqual({
      dir: path.join(ontologyRoot(), 'versions', 'v1.1'),
      version: 'v1.1',
    });
  });

  it('meta.json 带 BOM 也能解析', () => {
    writeMeta(`\uFEFF${JSON.stringify({ active_version: 'v1.0' })}`);

    expect(resolveMarketOntologyDir(root, SCENARIO, ONTOLOGY).version).toBe('v1.0');
  });

  it('缺 meta.json → 旧布局沿用本体根目录', () => {
    fs.mkdirSync(ontologyRoot(), { recursive: true });

    expect(resolveMarketOntologyDir(root, SCENARIO, ONTOLOGY)).toEqual({
      dir: ontologyRoot(),
      version: null,
    });
  });

  it('meta.json 无 active_version 字段或非对象 → 旧布局沿用本体根目录', () => {
    writeMeta(JSON.stringify({ name: ONTOLOGY }));
    expect(resolveMarketOntologyDir(root, SCENARIO, ONTOLOGY).version).toBeNull();

    writeMeta('[]');
    expect(resolveMarketOntologyDir(root, SCENARIO, ONTOLOGY).dir).toBe(ontologyRoot());
  });

  it('active_version 为 null → VALIDATION_FAILED（尚无生效版本）', () => {
    writeMeta(JSON.stringify({ active_version: null }));

    expect(errorCodeOf(() => resolveMarketOntologyDir(root, SCENARIO, ONTOLOGY))).toBe(
      ERROR_CODES.VALIDATION_FAILED,
    );
  });

  it('非法版本目录名 → VALIDATION_FAILED（拒绝越界与单段之外的写法）', () => {
    for (const version of ['', ' ', ' v1.0', 'v1.0 ', 'v1.0.', '../x', 'a/b', 'v:1', 'v|1', 1]) {
      writeMeta(JSON.stringify({ active_version: version }));
      expect(errorCodeOf(() => resolveMarketOntologyDir(root, SCENARIO, ONTOLOGY))).toBe(
        ERROR_CODES.VALIDATION_FAILED,
      );
    }
  });

  it('meta.json 非法 JSON → VALIDATION_FAILED', () => {
    writeMeta('{ 坏 JSON');

    expect(errorCodeOf(() => resolveMarketOntologyDir(root, SCENARIO, ONTOLOGY))).toBe(
      ERROR_CODES.VALIDATION_FAILED,
    );
  });

  it('versions 容器为链接 → VALIDATION_FAILED', () => {
    writeMeta(JSON.stringify({ active_version: 'v1.0' }));
    const spy = vi.spyOn(fs, 'lstatSync').mockReturnValue({
      isSymbolicLink: () => true,
    } as unknown as ReturnType<typeof fs.lstatSync>);

    expect(errorCodeOf(() => resolveMarketOntologyDir(root, SCENARIO, ONTOLOGY))).toBe(
      ERROR_CODES.VALIDATION_FAILED,
    );
    expect(spy).toHaveBeenCalled();
  });

  it('场景名/本体目录名含 .. 或分隔符 → VALIDATION_FAILED', () => {
    const bad = [
      { scenario: '..', ontology: ONTOLOGY },
      { scenario: SCENARIO, ontology: '../x' },
      { scenario: 'a/b', ontology: ONTOLOGY },
    ];
    for (const ref of bad) {
      expect(errorCodeOf(() => resolveMarketOntologyDir(root, ref.scenario, ref.ontology))).toBe(
        ERROR_CODES.VALIDATION_FAILED,
      );
    }
  });
});
