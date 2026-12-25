import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';

import {
  classifyMcpError,
  isTransportFailure,
  McpManager,
  McpUnavailableError,
  type McpClientLike,
  type McpToolInfo,
} from '../../src/infra/mcp/mcp-manager.js';
import type { McpServerConfig } from '../../src/types.js';

const CFG: McpServerConfig = {
  name: 'ocr',
  transport: 'streamable-http',
  url: 'http://ocr:8000/mcp',
};

function fakeClient(script: {
  callTool?: (name: string, args: unknown) => Promise<unknown>;
  listTools?: () => Promise<{ tools: McpToolInfo[] }>;
  ping?: () => Promise<unknown>;
}): McpClientLike & { close: () => Promise<void> } {
  return {
    listTools: script.listTools ?? (async () => ({ tools: [] })),
    callTool: script.callTool ?? (async () => 'ok'),
    close: async () => {},
    onClose: () => {},
    ...(script.ping ? { ping: script.ping } : {}),
  };
}

function transportError(message = 'Streamable HTTP error: Session not found'): Error {
  return Object.assign(new Error(message), { code: 404 });
}

describe('McpManager —— 连接级失败即降级（十五次调整）', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('callTool 两次尝试均连接级失败 → 服务降级：状态 failed、推送 failed、不再可用', async () => {
    const callTool = vi.fn(async () => {
      throw new Error('connect ECONNREFUSED');
    });
    const statuses: Array<[string, string]> = [];
    const manager = new McpManager({
      timeoutMs: 1000,
      createClient: async () => fakeClient({ callTool }),
      onStatusChange: (server, status) => statuses.push([server, status]),
    });
    await manager.connectAll([CFG]);
    expect(manager.statusOf('ocr')).toBe('connected');

    await expect(manager.callTool('ocr', 'ocr_image', {})).rejects.toThrow('connect ECONNREFUSED');

    expect(callTool).toHaveBeenCalledTimes(2);
    expect(manager.statusOf('ocr')).toBe('failed');
    expect(manager.isAvailable('ocr')).toBe(false);
    expect(statuses).toContainEqual(['ocr', 'failed']);
    await manager.closeAll();
  });

  it('服务重启场景：旧 session 被拒（404）→ 降级 → 退避重连拿到新 session 自动恢复', async () => {
    let session = fakeClient({
      callTool: async () => {
        throw transportError();
      },
    });
    const statuses: Array<[string, string]> = [];
    const manager = new McpManager({
      timeoutMs: 1000,
      createClient: async () => session,
      onStatusChange: (server, status) => statuses.push([server, status]),
    });
    await manager.connectAll([CFG]);

    await expect(manager.callTool('ocr', 'ocr_image', {})).rejects.toThrow('Session not found');
    expect(manager.statusOf('ocr')).toBe('failed');

    session = fakeClient({ callTool: async () => '识别结果' });
    await vi.advanceTimersByTimeAsync(5_000);

    expect(manager.statusOf('ocr')).toBe('connected');
    expect(statuses.filter(([, s]) => s === 'failed')).toHaveLength(1);
    expect(statuses.filter(([, s]) => s === 'connected')).toHaveLength(2);
    await expect(manager.callTool('ocr', 'ocr_image', {})).resolves.toBe('识别结果');
    await manager.closeAll();
  });

  it('McpError（服务端活着、协议错误）不降级：避免对活服务重连抖动', async () => {
    const statuses: Array<[string, string]> = [];
    const manager = new McpManager({
      timeoutMs: 1000,
      createClient: async () =>
        fakeClient({
          callTool: async () => {
            throw new McpError(ErrorCode.InvalidParams, '参数不合法');
          },
        }),
      onStatusChange: (server, status) => statuses.push([server, status]),
    });
    await manager.connectAll([CFG]);

    await expect(manager.callTool('ocr', 'ocr_image', {})).rejects.toThrow('参数不合法');

    expect(manager.statusOf('ocr')).toBe('connected');
    expect(statuses.filter(([, s]) => s === 'failed')).toHaveLength(0);
    await manager.closeAll();
  });

  it('listTools 连接级失败同样降级（工具装配路径，真实 404 日志走的就是这里）', async () => {
    const manager = new McpManager({
      timeoutMs: 1000,
      createClient: async () =>
        fakeClient({
          listTools: async () => {
            throw transportError();
          },
        }),
    });
    await manager.connectAll([CFG]);

    await expect(manager.listTools('ocr')).rejects.toThrow('Session not found');

    expect(manager.statusOf('ocr')).toBe('failed');
    await manager.closeAll();
  });

  it('降级后下次使用即惰性恢复：requireClient 顺势补连，且**那次调用直接成功**', async () => {
    let session = fakeClient({
      callTool: async () => {
        throw new Error('connect ECONNREFUSED');
      },
    });
    const manager = new McpManager({ timeoutMs: 1000, createClient: async () => session });
    await manager.connectAll([CFG]);
    await expect(manager.callTool('ocr', 'ocr_image', {})).rejects.toThrow('ECONNREFUSED');
    expect(manager.statusOf('ocr')).toBe('failed');

    session = fakeClient({ callTool: async () => 'ok' });
    await expect(manager.callTool('ocr', 'ocr_image', {})).resolves.toBe('ok');

    expect(manager.statusOf('ocr')).toBe('connected');
    await manager.closeAll();
  });

  it('幂等：重复失败不叠加状态推送与重连定时器', async () => {
    const statuses: Array<[string, string]> = [];
    const manager = new McpManager({
      timeoutMs: 1000,
      createClient: async () => {
        throw new Error('connect ECONNREFUSED');
      },
      onStatusChange: (server, status) => statuses.push([server, status]),
    });
    await manager.connectAll([CFG]);
    expect(statuses.filter(([, s]) => s === 'failed')).toHaveLength(1);

    await expect(manager.callTool('ocr', 'ocr_image', {})).rejects.toThrow('当前不可用');
    await expect(manager.callTool('ocr', 'ocr_image', {})).rejects.toThrow('当前不可用');

    expect(statuses.filter(([, s]) => s === 'failed')).toHaveLength(1);
    await manager.closeAll();
  });
});

describe('MCP 调用错误分类（2026-09-23：供统计落库的粗粒度枚举）', () => {
  it('isTransportFailure：连接级错误为真，McpError 为假（与降级判据同源）', () => {
    expect(isTransportFailure(new Error('connect ECONNREFUSED'))).toBe(true);
    expect(isTransportFailure(transportError())).toBe(true);
    expect(isTransportFailure(new McpError(ErrorCode.InvalidParams, '参数不合法'))).toBe(false);
  });

  it('classifyMcpError：从具体到泛化（不可用 > 协议错误 > 传输/其它）', () => {
    expect(classifyMcpError(new McpUnavailableError('ocr'))).toBe('unavailable');
    expect(classifyMcpError(new McpError(ErrorCode.InvalidParams, '参数不合法'))).toBe('protocol');
    expect(classifyMcpError(new Error('connect ECONNREFUSED'))).toBe('transport');
  });

  it('非 Error 值也能归类：不抛错，落到 transport（统计埋点不许反过来搞挂主链路）', () => {
    expect(classifyMcpError('boom')).toBe('transport');
    expect(classifyMcpError(undefined)).toBe('transport');
  });
});

describe('McpManager —— 保活重连（2026-09-23：退避用尽后不再停止）', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('退避表走完后转入保活重试：服务恢复后自动接回（无需实例换代/重启）', async () => {
    let reachable = false;
    const statuses: Array<[string, string]> = [];
    const manager = new McpManager({
      timeoutMs: 1000,
      createClient: async () => {
        if (!reachable) throw new Error('connect ECONNREFUSED');
        return fakeClient({ callTool: async () => 'ok' });
      },
      onStatusChange: (server, status) => statuses.push([server, status]),
    });

    await manager.connectAll([CFG]);
    expect(manager.statusOf('ocr')).toBe('failed');

    await vi.advanceTimersByTimeAsync(170_000);
    expect(manager.statusOf('ocr')).toBe('failed');
    expect(manager.isAvailable('ocr')).toBe(false);

    reachable = true;
    await vi.advanceTimersByTimeAsync(120_000);

    expect(manager.statusOf('ocr')).toBe('connected');
    expect(manager.isAvailable('ocr')).toBe(true);
    expect(statuses.filter(([, s]) => s === 'failed')).toHaveLength(1);
    expect(statuses.filter(([, s]) => s === 'connected')).toHaveLength(1);
    await expect(manager.callTool('ocr', 'ocr_image', {})).resolves.toBe('ok');
    await manager.closeAll();
  });

  it('保活期反复失败也不叠加状态推送（避免每 2 分钟骚扰前端）', async () => {
    const statuses: Array<[string, string]> = [];
    const manager = new McpManager({
      timeoutMs: 1000,
      createClient: async () => {
        throw new Error('connect ECONNREFUSED');
      },
      onStatusChange: (server, status) => statuses.push([server, status]),
    });
    await manager.connectAll([CFG]);

    await vi.advanceTimersByTimeAsync(170_000 + 120_000 * 3);

    expect(manager.statusOf('ocr')).toBe('failed');
    expect(statuses.filter(([, s]) => s === 'failed')).toHaveLength(1);
    await manager.closeAll();
  });
});

describe('McpManager —— 主动健康探测（2026-09-23：补齐假绿）', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('探测失败（连接级）→ 降级变红并推送，返回翻转为 failed 的服务', async () => {
    const statuses: Array<[string, string]> = [];
    const manager = new McpManager({
      timeoutMs: 1000,
      createClient: async () =>
        fakeClient({
          ping: async () => {
            throw new Error('connect ECONNREFUSED');
          },
        }),
      onStatusChange: (server, status) => statuses.push([server, status]),
    });
    await manager.connectAll([CFG]);
    expect(manager.statusOf('ocr')).toBe('connected');

    const changed = await manager.probe();

    expect(changed).toEqual(['ocr']);
    expect(manager.statusOf('ocr')).toBe('failed');
    expect(statuses).toContainEqual(['ocr', 'failed']);
    await manager.closeAll();
  });

  it('探测成功：用最轻的 ping，不拉工具清单、不改状态', async () => {
    const ping = vi.fn(async () => ({}));
    const listTools = vi.fn(async () => ({ tools: [] }));
    const manager = new McpManager({
      timeoutMs: 1000,
      createClient: async () => fakeClient({ ping, listTools }),
    });
    await manager.connectAll([CFG]);

    expect(await manager.probe()).toEqual([]);
    expect(ping).toHaveBeenCalledTimes(1);
    expect(listTools).not.toHaveBeenCalled();
    expect(manager.statusOf('ocr')).toBe('connected');
    await manager.closeAll();
  });

  it('服务未实现 ping（-32601）→ 回退 listTools 探测，且不误判为故障；下次不再试 ping', async () => {
    const ping = vi.fn(async () => {
      throw new McpError(ErrorCode.MethodNotFound, 'Method not found');
    });
    const listTools = vi.fn(async () => ({ tools: [] }));
    const manager = new McpManager({
      timeoutMs: 1000,
      createClient: async () => fakeClient({ ping, listTools }),
    });
    await manager.connectAll([CFG]);

    expect(await manager.probe()).toEqual([]);
    expect(manager.statusOf('ocr')).toBe('connected');

    await manager.probe();
    expect(ping).toHaveBeenCalledTimes(1);
    expect(listTools).toHaveBeenCalledTimes(2);
    await manager.closeAll();
  });

  it('探测遇到协议错误（McpError）不降级：活服务不该被误判为故障', async () => {
    const manager = new McpManager({
      timeoutMs: 1000,
      createClient: async () =>
        fakeClient({
          ping: async () => {
            throw new McpError(ErrorCode.InvalidParams, '参数不合法');
          },
        }),
    });
    await manager.connectAll([CFG]);

    expect(await manager.probe()).toEqual([]);
    expect(manager.statusOf('ocr')).toBe('connected');
    await manager.closeAll();
  });

  it('不支持 ping 的客户端直接用 listTools 探测', async () => {
    const listTools = vi.fn(async () => ({ tools: [] }));
    const manager = new McpManager({
      timeoutMs: 1000,
      createClient: async () => fakeClient({ listTools }),
    });
    await manager.connectAll([CFG]);

    expect(await manager.probe()).toEqual([]);
    expect(listTools).toHaveBeenCalledTimes(1);
    await manager.closeAll();
  });

  it('已降级的服务不参与探测（由保活重连负责），探测不产生额外状态推送', async () => {
    const manager = new McpManager({
      timeoutMs: 1000,
      createClient: async () => {
        throw new Error('connect ECONNREFUSED');
      },
    });
    await manager.connectAll([CFG]);
    expect(manager.statusOf('ocr')).toBe('failed');

    expect(await manager.probe()).toEqual([]);
    expect(manager.statusOf('ocr')).toBe('failed');
    await manager.closeAll();
  });
});

/**
 * 2026-10-18：建连有界超时 + "落定"可等待。
 *
 * 两个都是"发送前等 MCP 出现连接结果"的前置条件：
 * ① 没有超时 → SDK 的 connect 可能永不返回，状态永久 unknown（灰），等待方只能靠外部超时；
 * ② 没有落定信号 → 只能靠 SSE 反推，后端自己无法在开跑前确认工具是否齐全。
 */
describe('McpManager —— 建连有界超时与落定信号（2026-10-18）', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('建连挂起：到超时即判 failed（灰 → 红），不会永久停在 unknown', async () => {
    const statuses: Array<[string, string]> = [];
    const manager = new McpManager({
      timeoutMs: 60_000, // 工具调用上限（长）不该决定建连等待
      connectTimeoutMs: 1_000,
      createClient: () => new Promise<McpClientLike>(() => {}),
      onStatusChange: (server, status) => statuses.push([server, status]),
    });

    const tracked = manager.connectAndTrack([CFG]);
    expect(manager.statusOf('ocr')).toBe('unknown');

    await vi.advanceTimersByTimeAsync(1_000);
    await tracked;

    expect(manager.statusOf('ocr')).toBe('failed');
    expect(statuses).toContainEqual(['ocr', 'failed']);
    await manager.closeAll();
  });

  it('超时后迟到的连接被主动关闭（不遗留无人管理的客户端/子进程）', async () => {
    let settle: ((client: McpClientLike) => void) | undefined;
    const close = vi.fn(async () => {});
    const manager = new McpManager({
      timeoutMs: 60_000,
      connectTimeoutMs: 1_000,
      createClient: () =>
        new Promise<McpClientLike>((resolve) => {
          settle = resolve;
        }),
    });

    const tracked = manager.connectAndTrack([CFG]);
    await vi.advanceTimersByTimeAsync(1_000);
    await tracked;
    expect(manager.statusOf('ocr')).toBe('failed');

    settle?.({ listTools: async () => ({ tools: [] }), callTool: async () => 'ok', close });
    await vi.advanceTimersByTimeAsync(0);
    expect(close).toHaveBeenCalledTimes(1);
    expect(manager.statusOf('ocr')).toBe('failed');
    await manager.closeAll();
  });

  it('waitSettled：未发起建连 → 立即 true（稳态零等待）', async () => {
    const manager = new McpManager({ timeoutMs: 1000, createClient: async () => fakeClient({}) });
    await expect(manager.waitSettled(5_000)).resolves.toBe(true);
    await manager.closeAll();
  });

  it('waitSettled：飞行中 → 落定后 true', async () => {
    let settle: ((client: McpClientLike) => void) | undefined;
    const manager = new McpManager({
      timeoutMs: 60_000,
      connectTimeoutMs: 5_000,
      createClient: () =>
        new Promise<McpClientLike>((resolve) => {
          settle = resolve;
        }),
    });

    const tracked = manager.connectAndTrack([CFG]);
    const waiting = manager.waitSettled(5_000);
    settle?.(fakeClient({}));
    await tracked;
    await expect(waiting).resolves.toBe(true);
    expect(manager.statusOf('ocr')).toBe('connected');
    await manager.closeAll();
  });

  it('waitSettled：一直不落定 → 到点 false，且不改状态（仍由建连自行落定）', async () => {
    const manager = new McpManager({
      timeoutMs: 1000,
      connectTimeoutMs: 60_000,
      createClient: () => new Promise<McpClientLike>(() => {}),
    });
    void manager.connectAndTrack([CFG]);

    const waiting = manager.waitSettled(1_000);
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(waiting).resolves.toBe(false);
    expect(manager.statusOf('ocr')).toBe('unknown');
    await manager.closeAll();
  });
});

/**
 * 032：能力清单缓存与独立超时。
 *
 * 清单在「实例存活 + 连接不断」期间不变，没必要每轮重问；
 * 而它是**轻请求**，不该借用工具执行的 90s 口径——否则一台无响应的服务
 * 会把首字等待放大到 90s × 服务数。
 */
describe('McpManager —— 能力清单缓存与独立超时（032）', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('同一实例重复取清单只打一次 tools/list（每轮装配不再重复往返）', async () => {
    const listTools = vi.fn(async () => ({ tools: [{ name: 'submit' }] }));
    const manager = new McpManager({
      timeoutMs: 1000,
      createClient: async () => fakeClient({ listTools }),
    });
    await manager.connectAll([CFG]);

    const first = await manager.listTools('ocr');
    const second = await manager.listTools('ocr');

    expect(listTools).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
    await manager.closeAll();
  });

  it('并发取清单只打一次（多会话同轮装配去重）', async () => {
    let release: ((v: { tools: McpToolInfo[] }) => void) | undefined;
    const listTools = vi.fn(
      () =>
        new Promise<{ tools: McpToolInfo[] }>((resolve) => {
          release = resolve;
        }),
    );
    const manager = new McpManager({
      timeoutMs: 1000,
      createClient: async () => fakeClient({ listTools }),
    });
    await manager.connectAll([CFG]);

    const a = manager.listTools('ocr');
    const b = manager.listTools('ocr');
    // 让 `requireClient` 的微任务先落地，请求才真正打出（否则 release 还是空的）
    await vi.advanceTimersByTimeAsync(0);
    release?.({ tools: [{ name: 'submit' }] });

    await expect(a).resolves.toEqual([{ name: 'submit' }]);
    await expect(b).resolves.toEqual([{ name: 'submit' }]);
    expect(listTools).toHaveBeenCalledTimes(1);
    await manager.closeAll();
  });

  it('清单超时独立于工具执行超时：60s 的执行口径下仍在 listTimeoutMs 到点失败', async () => {
    const manager = new McpManager({
      timeoutMs: 60_000,
      listTimeoutMs: 1_000,
      createClient: async () =>
        fakeClient({ listTools: () => new Promise<{ tools: McpToolInfo[] }>(() => {}) }),
    });
    await manager.connectAll([CFG]);

    const pending = manager.listTools('ocr');
    const assertion = expect(pending).rejects.toThrow('1000ms');
    await vi.advanceTimersByTimeAsync(1_000);
    await assertion;
    // 超时只让本轮少一批工具，不得把服务判死（否则收紧超时 = 收紧掉线阈值）
    expect(manager.statusOf('ocr')).toBe('connected');
    await manager.closeAll();
  });

  it('连接断开后缓存作废：重连成功再取清单会重新问一次', async () => {
    let onCloseCb: (() => void) | undefined;
    const listTools = vi.fn(async () => ({ tools: [{ name: 'submit' }] }));
    const manager = new McpManager({
      timeoutMs: 1000,
      createClient: async () => ({
        listTools,
        callTool: async () => 'ok',
        close: async () => {},
        onClose: (cb: () => void) => {
          onCloseCb = cb;
        },
      }),
    });
    await manager.connectAll([CFG]);

    await manager.listTools('ocr');
    await manager.listTools('ocr');
    expect(listTools).toHaveBeenCalledTimes(1);

    onCloseCb?.();
    expect(manager.statusOf('ocr')).toBe('failed');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(manager.statusOf('ocr')).toBe('connected');

    await manager.listTools('ocr');
    expect(listTools).toHaveBeenCalledTimes(2);
    await manager.closeAll();
  });
});

describe('McpManager.cachedTools —— 只读缓存窥视（037）', () => {
  it('未发现前返回 undefined，且不触发任何客户端请求', async () => {
    const listTools = vi.fn(async () => ({ tools: [{ name: 't1', description: '说明' }] }));
    const manager = new McpManager({
      timeoutMs: 1000,
      createClient: async () => fakeClient({ listTools }),
    });
    await manager.connectAll([CFG]);
    expect(manager.cachedTools('ocr')).toBeUndefined();
    expect(listTools).toHaveBeenCalledTimes(0);
    await manager.closeAll();
    expect(manager.cachedTools('ocr')).toBeUndefined();
  });

  it('listTools 成功后缓存可重复读取且零额外请求；返回副本不被外部篡改', async () => {
    const listTools = vi.fn(async () => ({ tools: [{ name: 't1', description: '说明' }] }));
    const discovered: string[] = [];
    const manager = new McpManager({
      timeoutMs: 1000,
      createClient: async () => fakeClient({ listTools }),
      onToolsDiscovered: (server) => discovered.push(server),
    });
    await manager.connectAll([CFG]);
    expect(manager.cachedTools('ocr')).toBeUndefined();
    expect(listTools).toHaveBeenCalledTimes(0);

    await manager.listTools('ocr');
    await manager.listTools('ocr');
    const first = manager.cachedTools('ocr');
    expect(first).toEqual([{ name: 't1', description: '说明' }]);
    first!.push({ name: 'tampered' });
    expect(manager.cachedTools('ocr')).toEqual([{ name: 't1', description: '说明' }]);
    expect(listTools).toHaveBeenCalledTimes(1);
    expect(discovered).toEqual(['ocr']);
    await manager.closeAll();
  });
});
