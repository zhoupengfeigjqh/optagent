/**
 * 027（2026-11-29）：输入改写的触发规则。
 *
 * Laya 的 `need_rewrite` 单条判定已下线，判定口径改为**关键词命中**：
 * `config.yaml` 的 `intent_focus.rewrite_keywords` 逐条子串匹配判定素材，
 * 命中任一条即改写。因此这里**不引入分数、阈值、模型调用**——
 * "命中/未命中"是唯一的判据，可解释、可回归、可在配置层调。
 *
 * 两条实现约束：
 * - 匹配对象是**判定素材**（尾部 200 字、术语替换后的那一版），不是全文：
 *   长粘贴里正文出现"上述/其中"极多，全文匹配会把自足输入大量误判。
 * - 英文关键词必须带词边界：纯 `includes` 会让 `it` 命中 `item`、`wait`。
 *
 * 纯子串匹配对中文只在**词表收短语**时才成立：裸单字（`它`/`他`/`这`/`那`/`该`）会被
 * `其它`/`其他`/`这批订单` 这类自足词污染，靠特判去救等于在匹配器里堆业务知识——
 * 因此这类单字**不进词表**，只收 `它们`/`他们`/`她们` 这种不会误命中别的词的形式。
 */

/** 纯 ASCII 关键词（判断是否需要词边界；中文短语用 `includes` 更准也更快） */
const ASCII_ONLY = /^[\x20-\x7e]+$/;

/**
 * 词边界缓存：key 是小写关键词。
 *
 * 词表每轮都会被同一批关键词复用，正则在进程内只需编译一次；
 * 上限是配置项的 200 条，无需淘汰策略。
 */
const boundaryCache = new Map<string, RegExp>();

function wordBoundaryPattern(keyword: string): RegExp {
  const lower = keyword.toLowerCase();
  const cached = boundaryCache.get(lower);
  if (cached) return cached;
  const escaped = lower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`);
  boundaryCache.set(lower, pattern);
  return pattern;
}

/**
 * 返回**命中配置顺序中的第一条**关键词；未命中返回 `null`。
 *
 * 为什么按配置顺序而不是"最长优先"：记录里要能解释是哪一条触发的，
 * 运维调词表时也是按自己写下的顺序推理，隐式排序会让行为变得不可预测。
 */
export function matchRewriteKeyword(
  state: string,
  keywords: readonly string[],
): string | null {
  if (state === '' || keywords.length === 0) return null;
  // 大小写归一：中文不受影响，英文关键词/单号形态都能忽略大小写
  const haystack = state.toLowerCase();
  for (const keyword of keywords) {
    if (ASCII_ONLY.test(keyword)) {
      if (wordBoundaryPattern(keyword).test(haystack)) return keyword;
      continue;
    }
    if (state.includes(keyword)) return keyword;
  }
  return null;
}


