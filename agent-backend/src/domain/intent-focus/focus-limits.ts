/**
 * 意图聚焦两种模式共用的数量 / 截断常量。
 *
 * LLM 模式用提示词软约束并在解析层截断；非 LLM（Laya）模式在程序侧做等价的
 * top-K 截断，两侧共用同一组上限，保证「完全一致」的口径只有一个来源。
 */
export const FOCUS_DESCRIPTION_MAX_CHARS = 120;

/** 单轮最多选中的技能数（LLM 模式 0~3） */
export const FOCUS_MAX_SELECTED_SKILLS = 3;

/** 单轮最多选中的概念数（LLM 模式 0~10） */
export const FOCUS_MAX_SELECTED_CONCEPTS = 10;
