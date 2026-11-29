/**
 * 单元测试：输入改写的触发规则（027，2026-11-29 关键词化）。
 *
 * 这一层守的是"命中口径"：中文按子串、英文按词边界、按配置顺序取第一条；
 * 另外用标注集把**参考词表**（`tests/fixtures/rewrite-keywords.reference.json`）的准确率钉住
 * ——词表改错会在这里直接红，而运行期词表仍然只来自部署侧 `config.yaml`。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { matchRewriteKeyword } from '../../src/domain/intent-focus/rewrite-rule.js';

const KEYWORDS = ['上述', '上文', '刚才', '这些', 'this', 'the result'];

/**
 * 参考词表（2026-11-29）：线上唯一来源是部署侧 `config.yaml`，代码不再内置词表，
 * 所以标注集回归用仓库里的这份参考表——它只服务测试与候选词表评测，不参与运行期。
 */
const REFERENCE_KEYWORDS = (
  JSON.parse(
    fs.readFileSync(
      path.join(process.cwd(), 'tests', 'fixtures', 'rewrite-keywords.reference.json'),
      'utf8',
    ),
  ) as { keywords: string[] }
).keywords;

describe('matchRewriteKeyword —— 中文子串', () => {
  it('命中返回配置项原文（不是输入片段）', () => {
    expect(matchRewriteKeyword('请根据上述结果分析', KEYWORDS)).toBe('上述');
  });

  it('子串命中：词表里的词出现在句中即命中（匹配器不做额外判断）', () => {
    expect(matchRewriteKeyword('把它们的交期往后推两天', ['它们'])).toBe('它们');
    expect(matchRewriteKeyword('其它物料呢', ['它们'])).toBeNull();
  });

  it('自足复合词不误命中：靠"词表不收裸单字"保证，不靠匹配器特判', () => {
    for (const input of ['其它物料呢', '其他供应商还有货吗', '仓库里的吉他不算库存', '把这批订单退了']) {
      expect(matchRewriteKeyword(input, REFERENCE_KEYWORDS)).toBeNull();
    }
  });

  it('按配置顺序取第一条（可解释，不按长度排序）', () => {
    expect(matchRewriteKeyword('上文和刚才的说法不一致', KEYWORDS)).toBe('上文');
  });

  it('多字短语优先于其内含的单字（词表顺序决定）', () => {
    expect(matchRewriteKeyword('参见上文所述内容', ['上文', '上文所述'])).toBe('上文');
    expect(matchRewriteKeyword('参见上文所述内容', ['上文所述', '上文'])).toBe('上文所述');
  });

  it('未命中 / 空串 / 空词表 → null', () => {
    expect(matchRewriteKeyword('查询原材料库存', KEYWORDS)).toBeNull();
    expect(matchRewriteKeyword('', KEYWORDS)).toBeNull();
    expect(matchRewriteKeyword('请根据上述结果分析', [])).toBeNull();
  });
});

describe('matchRewriteKeyword —— 英文词边界', () => {
  it('整词命中（大小写不敏感）', () => {
    expect(matchRewriteKeyword('summarize the result above', KEYWORDS)).toBe('the result');
    expect(matchRewriteKeyword('THIS one', KEYWORDS)).toBe('this');
  });

  it('不做子串误命中（this 不命中 thistle / within）', () => {
    expect(matchRewriteKeyword('thistle and within', KEYWORDS)).toBeNull();
  });

  it('原文大小写不影响命中，返回值仍是配置写法', () => {
    expect(matchRewriteKeyword('Use THIS', KEYWORDS)).toBe('this');
  });
});



describe('参考词表 —— 标注集回归（SC-001）', () => {
  interface Item {
    id: string;
    category: 'anaphora' | 'standalone' | 'short' | 'long_paste';
    text: string;
    expect_need_rewrite: boolean;
  }

  const fixturePath = path.join(process.cwd(), 'tests', 'fixtures', 'rewrite-labeled-set.json');
  const items = (JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as { items: Item[] }).items;

  it('标注集规模满足回归下限（≥30 条、四类各 ≥6 条）', () => {
    expect(items.length).toBeGreaterThanOrEqual(30);
    for (const category of ['anaphora', 'standalone', 'short', 'long_paste']) {
      expect(items.filter((item) => item.category === category).length).toBeGreaterThanOrEqual(6);
    }
  });

  it('准确率 ≥ 90%、误判率 ≤ 10%、代指类召回 ≥ 85%', () => {
    const rows = items.map((item) => ({
      ...item,
      predicted: matchRewriteKeyword(item.text, REFERENCE_KEYWORDS) !== null,
    }));
    const correct = rows.filter((row) => row.predicted === row.expect_need_rewrite).length;
    const negatives = rows.filter((row) => !row.expect_need_rewrite);
    const falsePositives = negatives.filter((row) => row.predicted).length;
    const positives = rows.filter((row) => row.expect_need_rewrite);
    const recalls = positives.filter((row) => row.predicted).length;

    expect(correct / rows.length).toBeGreaterThanOrEqual(0.9);
    expect(falsePositives / negatives.length).toBeLessThanOrEqual(0.1);
    // 不要求 100%：关键词法用少量漏判换精度（如 `那张单子` 不收，宁可让它不改写）；
    // 掉到 85% 以下说明词表已经退化成"只认上述/上文"。
    expect(recalls / positives.length).toBeGreaterThanOrEqual(0.85);
  });
});
