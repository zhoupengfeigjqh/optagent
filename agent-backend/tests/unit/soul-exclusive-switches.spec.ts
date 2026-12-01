/**
 * 单元测试：「任务规划」与「下一步提示」互斥（2026-11-30）的运行侧落点
 *
 * ① `resolveNextActionsConfig`（domain）：单次读 SOUL 同时判两个开关，规划开启即不生效；
 * ② `buildAttachments().nextActionsConfig`（装配）：SOUL → 本轮配置的接线同样守互斥。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../src/config.js';
import { agentDir } from '../../src/domain/dirs.js';
import { resolveNextActionsConfig } from '../../src/domain/soul.js';
import { buildAttachments } from '../../src/server-attachments.js';

let root: string;
const UID = 'u1';
const AGENT = '生产计划助手';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'soul-exclusive-'));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function writeSoul(frontmatter: string): void {
  const dir = agentDir(root, UID, AGENT);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SOUL.md'), `---\n${frontmatter}\n---\n\n## 主要使命\n\n你是助手。\n`, 'utf8');
}

describe('resolveNextActionsConfig：下一步提示是否生效', () => {
  it('只开下一步提示 → 生效并带条数上限', () => {
    writeSoul('intent_focus: true\nnext_action_hints: true\nnext_action_hints_count: 4');
    expect(resolveNextActionsConfig(root, UID, AGENT)).toEqual({ enabled: true, max: 4 });
  });

  it('只开任务规划 → 不生效（互斥：规划优先）', () => {
    writeSoul('intent_focus: true\ntask_planning: true');
    expect(resolveNextActionsConfig(root, UID, AGENT)).toBeNull();
  });

  it('两者同开（存量 SOUL）→ 不生效（规划优先，不下发下一步提示）', () => {
    writeSoul('intent_focus: true\ntask_planning: true\nnext_action_hints: true');
    expect(resolveNextActionsConfig(root, UID, AGENT)).toBeNull();
  });

  it('两者都不开 → 不生效', () => {
    writeSoul('intent_focus: true');
    expect(resolveNextActionsConfig(root, UID, AGENT)).toBeNull();
  });

  it('规划开但意图聚焦关 → 规划缺前提不生效，下一步提示照常', () => {
    writeSoul('intent_focus: false\ntask_planning: true\nnext_action_hints: true');
    expect(resolveNextActionsConfig(root, UID, AGENT)).toEqual({ enabled: true, max: 3 });
  });

  it('SOUL.md 缺失 → null + 告警（fail-closed，不抛）', () => {
    const logger = { warn: vi.fn() };
    expect(resolveNextActionsConfig(root, UID, AGENT, logger)).toBeNull();
    expect(logger.warn).toHaveBeenCalled();
  });
});

describe('buildAttachments().nextActionsConfig：SOUL → 本轮配置', () => {
  function attachments() {
    const configPath = path.join(root, 'config.yaml');
    fs.writeFileSync(configPath, 'models:\n  - model: test-model\n    api_key: test-key\n', 'utf8');
    const config = loadConfig({
      env: { PUBLIC_BASE_URL: 'http://backend:3000', OPT_AGENT_ROOT: root },
      configPath,
    });
    const logger = pino({ level: 'silent' }, new Writable({ write: (_c, _e, cb) => cb() }));
    return buildAttachments({
      root,
      config,
      logger,
      llm: () => ({}) as never,
    });
  }

  it('规划开启 → 本轮不配置下一步提示（不产卡片、不追加收尾指令）', () => {
    writeSoul('intent_focus: true\ntask_planning: true\nnext_action_hints: true');
    expect(attachments().nextActionsConfig(UID, AGENT)).toBeNull();
  });

  it('只开下一步提示 → 本轮照常配置', () => {
    writeSoul('intent_focus: true\nnext_action_hints: true\nnext_action_hints_count: 2');
    expect(attachments().nextActionsConfig(UID, AGENT)).toEqual({ enabled: true, max: 2 });
  });
});
