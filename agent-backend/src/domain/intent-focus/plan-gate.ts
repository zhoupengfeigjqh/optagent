/**
 * 规划资格（028，2026-11-29）。
 *
 * 规划必须从本体 skill 聚焦出的行为或函数起算；两者缺一即无可展开的 coreAction。
 * 缺席由调用方决定，仅显式 false 阻断。
 */
export function planCapabilityBlocks(planEligible: boolean | undefined): boolean {
  return planEligible === false;
}
