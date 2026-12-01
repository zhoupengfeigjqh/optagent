/**
 * 单元测试：「任务规划」与「下一步提示」互斥（2026-11-30）
 *
 * 三层落点：
 * ① 保存期拒绝同开（`normalizeSoulDesign`）——管理员自己决定留哪一个，不静默剔除；
 * ② 物化兜底（`renderSoulMd`）——绕过保存期校验的调用（存量文档 / 脚本）也只下发一个；
 * ③ 读路径归一（`AgentDesignService`）——存量同真文档在界面上收敛为「任务规划」优先。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiError } from '../../src/domain/api-error.js';
import { AgentDesignService } from '../../src/domain/config-center/agent-design.js';
import { createReferenceIndex } from '../../src/domain/config-center/reference-index.js';
import { normalizeSoulDesign, renderSoulMd } from '../../src/domain/config-center/soul-design.js';
import { ERROR_CODES } from '../../src/domain/error-codes.js';
import { PlatformStore } from '../../src/infra/platform-store.js';
import { soulDesign } from '../helpers/soul.js';

const OPTIONS = {
  enabledTools: ['read_file'],
  mcpTools: new Map<string, ReadonlySet<string>>(),
};

const index = createReferenceIndex({
  builtinTools: ['read_file'],
  mcpServices: [],
  skills: [],
  mcpTools: [],
});

function validRaw(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    intro: '订单交付助理',
    welcome: '你好',
    starters: [],
    mission: '你是交付助理。',
    capability_tags: ['订单排程'],
    forbidden: [],
    prompt_extra: '',
    ...extra,
  };
}

function frontmatterOf(md: string): string[] {
  const end = md.indexOf('\n---', 3);
  return md.slice(4, end).split('\n');
}

describe('互斥 —— 保存期（normalizeSoulDesign）', () => {
  it('两者同开 → 拒绝式失败（VALIDATION_FAILED），消息点明互斥', () => {
    let caught: unknown;
    try {
      normalizeSoulDesign(
        validRaw({ intent_focus: true, task_planning: true, next_action_hints: true }),
        OPTIONS,
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect((caught as ApiError).message).toContain('互斥');
  });

  it('只开任务规划 → 原样保留，下一步提示为关', () => {
    const soul = normalizeSoulDesign(
      validRaw({ intent_focus: true, task_planning: true, next_action_hints: false }),
      OPTIONS,
    );
    expect(soul.task_planning).toBe(true);
    expect(soul.next_action_hints).toBe(false);
  });

  it('只开下一步提示 → 原样保留，任务规划为关', () => {
    const soul = normalizeSoulDesign(
      validRaw({ intent_focus: true, task_planning: false, next_action_hints: true }),
      OPTIONS,
    );
    expect(soul.next_action_hints).toBe(true);
    expect(soul.task_planning).toBe(false);
  });

  it('两者都关 → 不受影响（默认态零变化）', () => {
    const soul = normalizeSoulDesign(validRaw(), OPTIONS);
    expect(soul.task_planning).toBe(false);
    expect(soul.next_action_hints).toBe(false);
  });

  it('意图聚焦关闭时同开仍被拒（互斥先于依赖判据生效）', () => {
    expect(() =>
      normalizeSoulDesign(
        validRaw({ intent_focus: false, task_planning: true, next_action_hints: true }),
        OPTIONS,
      ),
    ).toThrowError(ApiError);
  });

  it('非布尔仍按原口径拒绝（互斥校验不吞掉类型错误）', () => {
    for (const value of ['true', 1, 0, null, {}, []]) {
      let caught: unknown;
      try {
        normalizeSoulDesign(validRaw({ task_planning: value }), OPTIONS);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ApiError);
      expect((caught as ApiError).code).toBe(ERROR_CODES.VALIDATION_FAILED);
    }
  });
});

describe('互斥 —— 物化（renderSoulMd）', () => {
  it('绕过保存期校验传入两者同真 → 只写任务规划，不写下一步提示', () => {
    const soul = soulDesign('你是交付助理。', {
      intro: '订单交付助理',
      intent_focus: true,
      task_planning: true,
      next_action_hints: true,
    });
    const frontmatter = frontmatterOf(renderSoulMd(soul));

    expect(frontmatter).toContain('task_planning: true');
    expect(frontmatter.some((line) => line.startsWith('next_action_hints'))).toBe(false);
  });

  it('只开下一步提示 → 照常写键与条数', () => {
    const soul = soulDesign('你是交付助理。', {
      intro: '订单交付助理',
      intent_focus: true,
      task_planning: false,
      next_action_hints: true,
      next_action_hints_count: 4,
    });
    const frontmatter = frontmatterOf(renderSoulMd(soul));

    expect(frontmatter).toContain('next_action_hints: true');
    expect(frontmatter).toContain('next_action_hints_count: 4');
    expect(frontmatter.some((line) => line.startsWith('task_planning'))).toBe(false);
  });
});

describe('互斥 —— 读路径（存量同真文档的收敛）', () => {
  let root: string;
  let store: PlatformStore;
  let service: AgentDesignService;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-exclusive-'));
    store = new PlatformStore(root);
    store.ensureLayout();
    service = new AgentDesignService(store);
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function writeLegacy(name: string, soul: Record<string, unknown>): void {
    store.writeJson(`agents/${name}.json`, {
      name,
      soul,
      enabled_tools: [],
      mcp_services: [],
      skills: [],
      ontologies: [],
      scenario: { scenario: '生产', data_prep_dirs: ['生产计划', '算法规则'] },
      updated_at: '2026-11-29T00:00:00.000Z',
    });
  }

  it('存量两者同真 → 读取时以任务规划为准，下一步提示收敛为关', () => {
    writeLegacy(
      'both',
      soulDesign('你是助手。', {
        intent_focus: true,
        task_planning: true,
        next_action_hints: true,
      }),
    );

    const soul = service.read('both').soul;
    expect(soul.task_planning).toBe(true);
    expect(soul.next_action_hints).toBe(false);
  });

  it('读路径归一后保存 → 落盘收敛（下次读取不再有同真态）', () => {
    writeLegacy(
      'both',
      soulDesign('你是助手。', {
        intent_focus: true,
        task_planning: true,
        next_action_hints: true,
      }),
    );

    const current = service.read('both');
    service.update(
      'both',
      {
        name: 'both',
        soul: current.soul,
        enabled_tools: [],
        mcp_services: [],
        skills: [],
        scenario: current.scenario,
      },
      index,
      store.revision(),
    );

    const stored = store.readJson<{ soul: { task_planning: boolean; next_action_hints: boolean } }>(
      'agents/both.json',
    );
    expect(stored?.soul.task_planning).toBe(true);
    expect(stored?.soul.next_action_hints).toBe(false);
  });

  it('只开下一步提示的存量文档不受影响', () => {
    writeLegacy(
      'hints',
      soulDesign('你是助手。', {
        intent_focus: true,
        task_planning: false,
        next_action_hints: true,
      }),
    );

    const soul = service.read('hints').soul;
    expect(soul.next_action_hints).toBe(true);
    expect(soul.task_planning).toBe(false);
  });
});
