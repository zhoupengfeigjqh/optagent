import { describe, expect, it } from 'vitest';

import type { FileAccess, FileEntry } from '../../src/domain/file-access';
import type { Scenario } from '../../src/domain/dirs';
import { buildWorkspaceView } from '../../src/domain/workspace-view';

function scenario(): Scenario {
  return {
    name: '测试场景',
    dataPrepDirs: ['算法规则', '生产计划', '算法规则备份'],
    dataPrepFields: {},
    dataPrepUploads: {},
  };
}

function access(data: Record<string, FileEntry[]> = {}): FileAccess {
  return {
    list: async (dir: string) => data[dir] ?? [],
  } as unknown as FileAccess;
}

function file(name: string, size = 1): FileEntry {
  return { name, size, isDirectory: false, modifiedAt: '2026-10-29T00:00:00.000Z' };
}

async function viewOf(accessImpl: FileAccess) {
  const view = await buildWorkspaceView(scenario(), accessImpl);
  const dir = (path: string) => {
    const found = view.spaces.flatMap((space) => space.dirs).find((item) => item.dir === path);
    if (!found) throw new Error(`目录不存在: ${path}`);
    return found;
  };
  return { view, dir };
}

describe('buildWorkspaceView —— 空间清单（2026-11-18 / 025：共享空间下线）', () => {
  it('只回数据准备与临时空间两个空间，且顺序固定', async () => {
    const { view } = await viewOf(access());

    expect(view.spaces.map((space) => space.name)).toEqual(['数据准备', '临时空间']);
  });

  it('不再存在只读空间：所有目录项 deletable 恒为 true', async () => {
    const { view } = await viewOf(access());

    const all = view.spaces.flatMap((space) => space.dirs);
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((item) => item.deletable)).toBe(true);
  });
});

describe('buildWorkspaceView —— predefined 标记（014）', () => {
  it('数据准备：预定义目录为 true，自定义目录为 false', async () => {
    const { dir } = await viewOf(access());

    expect(dir('数据准备/算法规则').predefined).toBe(true);
    expect(dir('数据准备/生产计划').predefined).toBe(false);
  });

  it('扁平空间（临时空间）恒为 false', async () => {
    const { dir } = await viewOf(access());

    expect(dir('临时空间').predefined).toBe(false);
  });

  it('空目录不改变标记：性质与"有没有文件"相互独立', async () => {
    const { dir } = await viewOf(access());

    expect(dir('数据准备/算法规则').files).toEqual([]);
    expect(dir('数据准备/算法规则').predefined).toBe(true);
  });

  it('名称相近但不属于预定义清单的目录 → false（不做模糊匹配）', async () => {
    const { dir } = await viewOf(access());

    expect(dir('数据准备/算法规则备份').predefined).toBe(false);
  });

  it('既有的文件清单与目录级上传类型不受新字段影响', async () => {
    const { dir } = await viewOf(
      access({ '数据准备/生产计划': [file('计划.csv', 64), file('子目录', 0)] }),
    );

    expect(dir('数据准备/生产计划').files).toEqual([
      { filename: '计划.csv', size: 64, updated_at: '2026-10-29T00:00:00.000Z' },
      { filename: '子目录', size: 0, updated_at: '2026-10-29T00:00:00.000Z' },
    ]);
    expect(dir('数据准备/生产计划').upload_extensions.length).toBeGreaterThan(0);
  });
});

describe('buildWorkspaceView —— 后台产出可见（文件空间）', () => {
  it('临时空间包含「临时空间」根目录与「临时空间/后台产出」两个目录项（顺序固定）', async () => {
    const { view, dir } = await viewOf(
      access({
        '临时空间': [file('in.txt')],
        '临时空间/后台产出': [
          file('th_1_out.xlsx', 12),
          file('th_1_out.meta.json', 3),
        ],
      }),
    );

    const tmp = view.spaces.find((space) => space.name === '临时空间')!;
    expect(tmp.dirs.map((item) => item.dir)).toEqual(['临时空间', '临时空间/后台产出']);
    expect(dir('临时空间').label).toBe('临时空间');
    expect(dir('临时空间').files.map((f) => f.filename)).toEqual(['in.txt']);

    const produced = dir('临时空间/后台产出');
    expect(produced.label).toBe('后台产出');
    expect(produced.files.map((f) => f.filename)).toEqual(['th_1_out.xlsx']);
    expect(produced.deletable).toBe(true);
    expect(produced.predefined).toBe(false);
  });
});
