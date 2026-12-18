/**
 * 集成测试：MCP 服务中文名 display_name（037）
 *
 * 覆盖：新建/更新/读取响应透出、更新缺省保留/显式清空、非法 400；列表与详情回显。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFixture, type TestFixture } from '../helpers/fixture.js';

let fx: TestFixture;

const TOOLS = [{ name: 'ocr_image', description: '识别图片文字', parameters: { type: 'object' } }];
const OCR_URL = 'http://192.168.1.2:8000/mcp';

async function createService(overrides: Record<string, unknown> = {}) {
  return fx.app.inject({
    method: 'POST',
    url: '/api/admin/mcp/services',
    payload: {
      name: 'ocr',
      description: 'OCR 识别服务',
      transport: 'http',
      url: OCR_URL,
      file_args: {},
      allowed_tools: ['ocr_image'],
      ...overrides,
    },
  });
}

async function putConfig(display_name: unknown, revision: number) {
  return fx.app.inject({
    method: 'PUT',
    url: '/api/admin/mcp/services/ocr',
    payload: {
      ...(display_name === undefined ? {} : { display_name }),
      description: '改后的用途',
      transport: 'http',
      url: OCR_URL,
      file_args: {},
      revision,
    },
  });
}

beforeEach(async () => {
  fx = await createFixture();
  fx.runtime.tools = [];
  fx.runtime.stats = { stats_available: true, items: [] };
  fx.mcpClient.toolsByService.set('ocr', TOOLS);
});

afterEach(async () => {
  await fx.cleanup();
});

describe('MCP 服务 display_name（037）', () => {
  it('新建缺省为空串；带中文名时 trim 保存并透出到响应、列表与详情', async () => {
    const plain = await createService({ name: 'plain' });
    expect(plain.json().display_name).toBe('');

    const created = await createService({ display_name: ' 文字识别 ' });
    expect(created.statusCode).toBe(201);
    expect(created.json().display_name).toBe('文字识别');

    const list = await fx.app.inject({ method: 'GET', url: '/api/admin/mcp/services?page=1' });
    const item = list
      .json()
      .items.find((it: { name: string }) => it.name === 'ocr') as { display_name: string };
    expect(item.display_name).toBe('文字识别');

    const detail = await fx.app.inject({ method: 'GET', url: '/api/admin/mcp/services/ocr' });
    expect(detail.json().display_name).toBe('文字识别');
  });

  it('更新缺省保留原值、显式空串清空、超长 400 VALIDATION_FAILED', async () => {
    const created = await createService({ display_name: '排产决策助手' });

    const kept = await putConfig(undefined, created.json().revision);
    expect(kept.statusCode).toBe(200);
    expect(kept.json().display_name).toBe('排产决策助手');

    const cleared = await putConfig('', kept.json().revision);
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().display_name).toBe('');

    const bad = await putConfig('字'.repeat(41), cleared.json().revision);
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('VALIDATION_FAILED');
  });

  it('新建时非法中文名（超长 / 含换行 / 非字符串）→ 400 且不落盘', async () => {
    for (const bad of ['字'.repeat(41), '第一行\n第二行', 123]) {
      const res = await createService({ name: 'bad-svc', display_name: bad });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION_FAILED');
    }
    const detail = await fx.app.inject({ method: 'GET', url: '/api/admin/mcp/services/bad-svc' });
    expect(detail.statusCode).toBe(404);
  });
});
