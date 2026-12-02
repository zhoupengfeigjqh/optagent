/**
 * 澄清通用负载：只描述「一组可选项 + 选几条」。
 *
 * 刻意**不含任何领域语义**——挂起与校验是通用机制，
 * 把具体类别写进来会让同一套机制只能服务一种交互。
 */

export interface ClarificationOption {
  /** 选项标识；在一次澄清内唯一，前端原样回传 */
  id: string;
  /** 弹窗唯一呈现项 */
  label: string;
  /** 补充说明；仅数据层（留档 / 排障），不进展示层 */
  description?: string | null;
  /** 所属分组；仅数据层 */
  group?: string | null;
  /** 文本标签；仅数据层 */
  tags?: string[];
  /** 判分得分；仅用于排序与留档 */
  score?: number | null;
}

export interface ClarificationPayload {
  /** 候选项；空数组即无可澄清 */
  options: ClarificationOption[];
  /** 至少选择数 */
  minSelect: number;
  /** 是否允许跳过 */
  allowSkip: boolean;
  /** 弹窗标题 */
  title: string;
  /** 挂起时限（独立计时，秒） */
  timeoutSeconds: number;
}

export const CLARIFICATION_TITLE = '请问你想聚焦哪方面信息（可多选）';
export const CLARIFICATION_TIMEOUT_SECONDS = 300;
export const CLARIFICATION_MIN_SELECT = 1;
export const CLARIFICATION_MAX_OPTIONS = 10;

export type ClarificationErrorCode =
  | 'EMPTY_SELECTION'
  | 'UNKNOWN_OPTION'
  | 'INSUFFICIENT_SELECTION';

export interface ClarificationValidationError {
  code: ClarificationErrorCode;
  message: string;
  optionId?: string;
}

/**
 * 提交选择的终验。
 *
 * 返回**错误列表**而非首个错误：前端要能一次告诉用户「哪些项不合法、还差几项」。
 * 重复 id 先去重——同一项被勾两次只算一次，否则 `minSelect` 会被绕过。
 */
export function validateClarificationSelection(
  payload: Pick<ClarificationPayload, 'options' | 'minSelect'>,
  selected: readonly string[],
): ClarificationValidationError[] {
  const known = new Set(payload.options.map((option) => option.id));
  const unique = [...new Set(selected)];
  const errors: ClarificationValidationError[] = [];

  for (const id of unique) {
    if (known.has(id)) continue;
    errors.push({ code: 'UNKNOWN_OPTION', message: `未知候选项：${id}`, optionId: id });
  }

  if (unique.length === 0) {
    errors.push({ code: 'EMPTY_SELECTION', message: '至少选择一项' });
    return errors;
  }

  if (unique.length < payload.minSelect) {
    errors.push({
      code: 'INSUFFICIENT_SELECTION',
      message: `至少选择 ${payload.minSelect} 项（当前 ${unique.length} 项）`,
    });
  }

  return errors;
}

/** 候选为空 = 无可澄清，不发起挂起 */
export function hasClarificationCandidates(
  payload: Pick<ClarificationPayload, 'options'>,
): boolean {
  return payload.options.length > 0;
}
