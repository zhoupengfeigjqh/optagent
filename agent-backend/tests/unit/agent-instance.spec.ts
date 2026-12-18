import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AgentConfigError, loadAgentConfig } from '../../src/domain/agent-instance.js';

let root: string;

function writeAgent(name: string, servers: unknown): string {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SOUL.md'), `你是 ${name}。\n`, 'utf8');
  fs.writeFileSync(path.join(dir, 'TOOL.json'), JSON.stringify({ enabled: [] }), 'utf8');
  fs.writeFileSync(path.join(dir, 'MCP.json'), JSON.stringify({ servers }), 'utf8');
  return dir;
}

const httpServer = (transport: string) => ({
  name: 'ocr',
  transport,
  url: 'http://ocr:8000/mcp',
});

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-instance-'));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('MCP.json 的 transport 兼容性', () => {
  it('`http`（规范值）可加载', () => {
    const bundle = loadAgentConfig(writeAgent('demo', [httpServer('http')]));
    expect(bundle.mcpServers).toHaveLength(1);
    expect(bundle.mcpServers[0]).toMatchObject({ name: 'ocr', transport: 'http' });
  });

  it('`streamable-http`（生态叫法）可加载，并归一到 `http`', () => {
    const bundle = loadAgentConfig(writeAgent('demo', [httpServer('streamable-http')]));
    expect(bundle.mcpServers[0]).toMatchObject({ transport: 'http', url: 'http://ocr:8000/mcp' });
  });

  it('下划线与无分隔符写法同样接受（同一语义的常见变体）', () => {
    for (const variant of ['streamable_http', 'StreamableHTTP']) {
      const bundle = loadAgentConfig(writeAgent('demo', [httpServer(variant)]));
      expect(bundle.mcpServers[0]?.transport).toBe('http');
    }
  });

  it('`stdio` 仍可加载（带 command）', () => {
    const bundle = loadAgentConfig(
      writeAgent('demo', [{ name: 'local', transport: 'stdio', command: 'node', args: ['x.js'] }]),
    );
    expect(bundle.mcpServers[0]).toMatchObject({
      transport: 'stdio',
      command: 'node',
      args: ['x.js'],
    });
  });

  it('未知取值：报错文案给出可接受取值（含别名），便于自查', () => {
    let caught: unknown;
    try {
      loadAgentConfig(writeAgent('demo', [httpServer('websocket')]));
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AgentConfigError);
    const message = (caught as Error).message;
    expect(message).toContain('streamable-http');
    expect(message).toContain('stdio');
    expect(message).toContain('websocket');
  });

  it('http 形态缺 url / stdio 形态缺 command 仍按原规则拒绝', () => {
    for (const servers of [
      [{ name: 'a', transport: 'streamable-http' }],
      [{ name: 'b', transport: 'stdio' }],
    ]) {
      expect(() => loadAgentConfig(writeAgent('demo', servers))).toThrow(AgentConfigError);
    }
  });
});

describe('MCP.json 的展示元数据（display_name / description，037）', () => {
  it('可选字段缺省时不赋值（旧 MCP.json 兼容）', () => {
    const bundle = loadAgentConfig(writeAgent('demo', [httpServer('http')]));
    expect(bundle.mcpServers[0]?.displayName).toBeUndefined();
    expect(bundle.mcpServers[0]?.description).toBeUndefined();
  });

  it('字符串 trim 后非空才赋值', () => {
    const bundle = loadAgentConfig(
      writeAgent('demo', [
        {
          ...httpServer('http'),
          display_name: ' 排产决策助手 ',
          description: ' 提供排产推演 ',
        },
      ]),
    );
    expect(bundle.mcpServers[0]?.displayName).toBe('排产决策助手');
    expect(bundle.mcpServers[0]?.description).toBe('提供排产推演');
  });

  it('空串 / 非字符串一律忽略且不抛错（展示字段不影响配置可用性）', () => {
    for (const bad of [
      { display_name: '', description: '   ' },
      { display_name: 123, description: { x: 1 } },
      { display_name: null, description: ['x'] },
    ]) {
      const bundle = loadAgentConfig(writeAgent('demo', [{ ...httpServer('http'), ...bad }]));
      expect(bundle.mcpServers[0]?.displayName).toBeUndefined();
      expect(bundle.mcpServers[0]?.description).toBeUndefined();
    }
  });

  it('未知新键（旧运行环境读新 MCP.json 的场景）被忽略、不报错', () => {
    const bundle = loadAgentConfig(
      writeAgent('demo', [
        { ...httpServer('http'), display_name: '新字段', future_key: { a: 1 } },
      ]),
    );
    expect(bundle.mcpServers[0]?.name).toBe('ocr');
    expect(bundle.mcpServers[0]?.displayName).toBe('新字段');
  });
});

describe('MCP.json 的 file_args 取值路径', () => {
  const withFileArgs = (fileArgs: unknown) => ({
    name: 'parse',
    transport: 'http',
    url: 'http://parse:8000/mcp',
    file_args: fileArgs,
  });

  it('对象数组的元素字段路径可加载（items[].excelFileUrl）', () => {
    const bundle = loadAgentConfig(
      writeAgent('demo', [withFileArgs({ parse_excel_files: { 'items[].excelFileUrl': 'url' } })]),
    );

    expect(bundle.mcpServers[0]?.fileArgs).toEqual({
      parse_excel_files: { 'items[].excelFileUrl': 'url' },
    });
  });

  it('顶层参数名（旧写法）照旧可加载', () => {
    const bundle = loadAgentConfig(
      writeAgent('demo', [withFileArgs({ ocr_image: { image: 'url' } })]),
    );

    expect(bundle.mcpServers[0]?.fileArgs).toEqual({ ocr_image: { image: 'url' } });
  });

  it('派生模式 url:from= 可加载（目标字段由引擎注入，覆盖模型填写）', () => {
    const bundle = loadAgentConfig(
      writeAgent('demo', [
        withFileArgs({
          hd_algorithm_input_parser: {
            'items[].excelFileUrl': 'url:from=items[].realRelativePath',
          },
        }),
      ]),
    );

    expect(bundle.mcpServers[0]?.fileArgs).toEqual({
      hd_algorithm_input_parser: { 'items[].excelFileUrl': 'url:from=items[].realRelativePath' },
    });
  });

  it('派生模式：来源路径非法 → AgentConfigError', () => {
    let caught: unknown;
    try {
      loadAgentConfig(
        writeAgent('demo', [withFileArgs({ tool: { excelFileUrl: 'url:from=items[0].path' } })]),
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(AgentConfigError);
    expect((caught as Error).message).toContain('不是合法取值路径');
  });

  it('派生模式：来源与目标形状不相容（数组层不一致）→ AgentConfigError', () => {
    let caught: unknown;
    try {
      loadAgentConfig(
        writeAgent('demo', [
          withFileArgs({ tool: { 'items[].excelFileUrl': 'url:from=files[].realRelativePath' } }),
        ]),
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(AgentConfigError);
    expect((caught as Error).message).toContain('形状不相容');
  });

  it('非法路径：报错并回显正确写法（而不是留个永不生效的声明）', () => {
    let caught: unknown;
    try {
      loadAgentConfig(
        writeAgent('demo', [withFileArgs({ parse_excel_files: { 'items[0]': 'url' } })]),
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(AgentConfigError);
    const message = (caught as Error).message;
    expect(message).toContain('items[0]');
    expect(message).toContain('items[].excelFileUrl');
  });
});

describe('MCP.json 的 confirmation 调用确认策略（HITL）', () => {
  const withConfirmation = (confirmation: unknown) => ({
    name: 'svc',
    transport: 'http',
    url: 'http://svc:8000/mcp',
    confirmation,
  });

  it('缺省字段：不显式写入 confirmation（运行环境按 never 语义）', () => {
    const bundle = loadAgentConfig(writeAgent('demo', [httpServer('http')]));
    expect(bundle.mcpServers[0]?.confirmation).toBeUndefined();
  });

  it('always 与 { tools } 按原样解析', () => {
    const a = loadAgentConfig(writeAgent('demo', [withConfirmation('always')]));
    expect(a.mcpServers[0]?.confirmation).toBe('always');

    const b = loadAgentConfig(writeAgent('demo', [withConfirmation({ tools: ['query_price'] })]));
    expect(b.mcpServers[0]?.confirmation).toEqual({ tools: ['query_price'] });
  });

  it('never 显式写出也可解析（平台物化在 never 时不写该字段，手写防御）', () => {
    const bundle = loadAgentConfig(writeAgent('demo', [withConfirmation('never')]));
    expect(bundle.mcpServers[0]?.confirmation).toBe('never');
  });

  it('非法形状（typo / tools 空 / 非字符串元素）→ AgentConfigError，挡在加载期', () => {
    for (const bad of ['when_write', { tools: [] }, { tools: ['ok', 42] }]) {
      expect(() => loadAgentConfig(writeAgent('demo', [withConfirmation(bad)]))).toThrow(
        AgentConfigError,
      );
    }
  });
});

describe('MCP.json 的 rules_fields 算法规则参数设置（按工具映射）', () => {
  const withRulesFields = (rules_fields: unknown) => ({
    name: 'svc',
    transport: 'http',
    url: 'http://svc:8000/mcp',
    rules_fields,
  });

  it('缺省：不写入 rulesFields（不启用）', () => {
    const a = loadAgentConfig(writeAgent('demo', [httpServer('http')]));
    expect(a.mcpServers[0]?.rulesFields).toBeUndefined();
  });

  it('{ 工具名: 字段名 }：去空白后解析进 McpServerConfig.rulesFields', () => {
    const bundle = loadAgentConfig(
      writeAgent('demo', [withRulesFields({ optimize: '  rules  ' })]),
    );
    expect(bundle.mcpServers[0]?.rulesFields).toEqual({ optimize: 'rules' });
  });

  it('非法结构（非对象 / 值非非空字符串）→ AgentConfigError（typo 挡在加载期）', () => {
    for (const bad of ['rules', 42, { optimize: 42 }, { optimize: '  ' }]) {
      expect(() => loadAgentConfig(writeAgent('demo', [withRulesFields(bad)]))).toThrow(
        AgentConfigError,
      );
    }
  });

  it('对象路径：支持嵌套字段（如 input.targetPriorities），去空白后原样保留', () => {
    const bundle = loadAgentConfig(
      writeAgent('demo', [withRulesFields({ submit: ' input.targetPriorities ' })]),
    );

    expect(bundle.mcpServers[0]?.rulesFields).toEqual({ submit: 'input.targetPriorities' });
  });

  it('非法路径（数组段 / 空段）→ AgentConfigError', () => {
    for (const path of ['items[].rules', 'a..b', 'a.', '.a']) {
      expect(() => loadAgentConfig(writeAgent('demo', [withRulesFields({ t: path })]))).toThrow(
        AgentConfigError,
      );
    }
  });
});

describe('MCP.json 的 async_tools（2026-10-17 移除，存量键忽略）', () => {
  const withAsyncTools = (async_tools: unknown) => ({
    name: 'hd-algorithm',
    transport: 'http',
    url: 'http://hd:8080/mcp',
    async_tools,
  });

  it('存量键一律忽略：加载不报错，也不产生 asyncTools 字段', () => {
    for (const legacy of [['submit_job'], [], 'submit_job', 42, [42], ['a', 'a'], [null]]) {
      const bundle = loadAgentConfig(writeAgent('demo', [withAsyncTools(legacy)]));
      expect(bundle.mcpServers).toHaveLength(1);
      expect(bundle.mcpServers[0]).not.toHaveProperty('asyncTools');
    }
  });
});

describe('MCP.json 的工具白名单 allowed_tools（2026-10-03）', () => {
  const withAllowed = (allowed: unknown) => ({ ...httpServer('http'), allowed_tools: allowed });

  it('解析为原始工具名清单：去空白 + 静默去重（与平台同口径）', () => {
    const bundle = loadAgentConfig(
      writeAgent('demo', [withAllowed([' ocr_image ', 'ocr_image', 'query_price'])]),
    );
    expect(bundle.mcpServers[0]?.allowedTools).toEqual(['ocr_image', 'query_price']);
  });

  it('缺省 → undefined（= 不限制，存量行为不变）', () => {
    const bundle = loadAgentConfig(writeAgent('demo', [httpServer('http')]));
    expect(bundle.mcpServers[0]?.allowedTools).toBeUndefined();
  });

  it('显式空数组可加载：语义同为"不限制"（MUST NOT 读成"一个工具都不给"）', () => {
    const bundle = loadAgentConfig(writeAgent('demo', [withAllowed([])]));
    expect(bundle.mcpServers[0]?.allowedTools).toEqual([]);
  });

  it('非法形状（非数组 / 元素非字符串 / 空串）→ AgentConfigError', () => {
    for (const bad of ['ocr_image', 42, [42], ['  '], [null]]) {
      expect(() => loadAgentConfig(writeAgent('demo', [withAllowed(bad)]))).toThrow(
        AgentConfigError,
      );
    }
  });
});

describe('MCP.json 的请求头 headers（2026-10-08）', () => {
  const withHeaders = (headers: unknown) => ({ ...httpServer('http'), headers });

  it('解析进 McpServerConfig.headers：头名与值两端空白 trim（与平台同口径）', () => {
    const bundle = loadAgentConfig(
      writeAgent('demo', [withHeaders({ ' X-MCP-Token ': ' tk-1234567890 ' })]),
    );
    expect(bundle.mcpServers[0]?.headers).toEqual({ 'X-MCP-Token': 'tk-1234567890' });
  });

  it('缺省 → undefined（= 不带请求头，存量 MCP.json 行为零变化）', () => {
    const bundle = loadAgentConfig(writeAgent('demo', [httpServer('http')]));
    expect(bundle.mcpServers[0]?.headers).toBeUndefined();
  });

  it('非法形状（非对象 / 值非字符串 / 头名非法 / 空值 / 重复头名 / 换行）→ AgentConfigError', () => {
    const bads = [
      'X-MCP-Token',
      42,
      ['X-MCP-Token'],
      { 'X-MCP-Token': 42 },
      { 'X Token': 'v' },
      { 'X-MCP-Token': '   ' },
      { 'X-A': 'a', 'x-a': 'b' },
      { 'X-MCP-Token': 'a\nb' },
    ];
    for (const bad of bads) {
      expect(() => loadAgentConfig(writeAgent('demo', [withHeaders(bad)]))).toThrow(
        AgentConfigError,
      );
    }
  });

  it('空对象可加载（语义与缺省同为"不带请求头"）', () => {
    const bundle = loadAgentConfig(writeAgent('demo', [withHeaders({})]));
    expect(bundle.mcpServers[0]?.headers).toEqual({});
  });
});

describe('System Prompt 的技能小节与按需读取引导（2026-11-07）', () => {
  const HINT =
    '如果需求与上述技能相关，请调用【read_skill】读取技能正文，或用【grep_skill】检索关键词定位，再回到【read_skill】进行精读。';

  function withSkills(name: string, skills: Record<string, string>): string {
    const dir = writeAgent(name, []);
    for (const [skillName, description] of Object.entries(skills)) {
      const skillDir = path.join(dir, 'skills', skillName);
      fs.mkdirSync(skillDir, { recursive: true });
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---\nname: ${skillName}\ndescription: ${description}\n---\n正文\n`,
        'utf8',
      );
    }
    return dir;
  }

  it('有技能：索引之后追加一句按需读取引导（引导位于 System Prompt 末尾）', () => {
    const bundle = loadAgentConfig(
      withSkills('demo', { 'supplier-query': '当用户需要查询供应商信息时使用' }),
    );

    expect(bundle.systemPrompt).toContain('## 技能：supplier-query');
    expect(bundle.systemPrompt).toContain('当用户需要查询供应商信息时使用');
    expect(bundle.systemPrompt.endsWith(HINT)).toBe(true);
  });

  it('无技能：System Prompt 逐字等于 SOUL 正文，不追加任何引导', () => {
    const bundle = loadAgentConfig(writeAgent('demo', []));

    expect(bundle.systemPrompt).toBe('你是 demo。');
    expect(bundle.systemPrompt).not.toContain(HINT);
  });
});
