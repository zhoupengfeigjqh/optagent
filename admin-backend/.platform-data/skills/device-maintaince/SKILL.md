---
name: device-maintaince
description: 设备维护技能文件，包括设备信息、异常、故障等内容
metadata:
  ontology_id: '5'
  ontology_name: 设备维护
  scenario_id: '2'
  scenario_name: 立库
---

# 设备维护本体技能

## 1 本体关系网络（五元组）

| 行为（左端） | 概念（左端） | 关系 | 概念（右端） | 行为（右端） |
|---|---|---|---|---|
| QueryDevice | Device（设备） | HasComponent（拥有部件）·1:N | Component（部件） | QueryComponent |
| QueryComponent | Component（部件） | HasSensor（拥有传感器）·1:N | Sensor（传感器） | QuerySensor |
| QuerySensor | Sensor（传感器） | GeneratesParameter（产生参数）·1:N | Parameter（参数） | QueryParameter |
| QueryComponent | Component（部件） | ExhibitsFaultPhenomenon（表现故障现象）·1:N | FaultPhenomenon（故障现象） | QueryFaultPhenomenon |
| QueryFaultPhenomenon | FaultPhenomenon（故障现象） | AttributedToFaultCause（归因于故障原因）·1:N | FaultCause（故障原因） | QueryFaultCause |
| QueryFaultEvent；CreateFaultEvent | FaultEvent（故障事件） | OccursOnDevice（发生于设备）·N:1 | Device（设备） | QueryDevice |
| QueryFaultEvent；CreateFaultEvent | FaultEvent（故障事件） | IdentifiesFaultPhenomenon（识别故障现象）·N:1 | FaultPhenomenon（故障现象） | QueryFaultPhenomenon |
| QueryFaultEvent；CreateFaultEvent | FaultEvent（故障事件） | DiagnosesFaultCause（诊断出故障原因）·N:1 | FaultCause（故障原因） | QueryFaultCause |
| QueryFaultPhenomenon | FaultPhenomenon（故障现象） | TriggeredByParameter（触发自参数）·N:1 | Parameter（参数） | QueryParameter |

共 7 个概念、9 条对象关系、8 个行为。

## 2 本体行为定义（关联概念）

### QueryDevice（查询设备）

- **所属概念**：Device（设备）
- **类型**：query（查询类）
- **行为描述**：按设备编号、设备类型、设备状态任意组合（AND）筛选设备，返回设备记录数组；三个条件均不填时返回全量设备清单。只读，不改变任何数据。
- **执行方式**：直接调用同名 MCP 工具 `QueryDevice`

### QueryComponent（查询部件）

- **所属概念**：Component（部件）
- **类型**：query（查询类）
- **行为描述**：按部件编号、部件类型、所属设备编号任意组合（AND）筛选部件，返回部件记录数组；三个条件都不填时返回全量部件清单。只读，不改变任何数据。
- **执行方式**：直接调用同名 MCP 工具 `QueryComponent`

### QuerySensor（查询传感器）

- **所属概念**：Sensor（传感器）
- **类型**：query（查询类）
- **行为描述**：按传感器编号、传感器类型、安装部件编号任意组合（AND）筛选传感器，返回传感器记录数组；三个条件均不填时返回全量传感器清单。只读，不改变任何数据。
- **执行方式**：直接调用同名 MCP 工具 `QuerySensor`

### QueryParameter（查询参数）

- **所属概念**：Parameter（参数）
- **类型**：query（查询类）
- **行为描述**：按参数编号、参数名称、工况标签、所属传感器编号任意组合（AND）筛选参数记录，返回参数记录数组；四个条件均不填时返回全量参数清单。只读，不改变任何数据。
- **执行方式**：直接调用同名 MCP 工具 `QueryParameter`

### QueryFaultPhenomenon（查询故障现象）

- **所属概念**：FaultPhenomenon（故障现象）
- **类型**：query（查询类）
- **行为描述**：按现象编码、现象名称、所属部件编号、触发参数编号任意组合（AND）筛选故障现象，返回现象记录数组；四个条件均不填时返回全量现象字典。只读，不改变任何数据。
- **执行方式**：直接调用同名 MCP 工具 `QueryFaultPhenomenon`

### QueryFaultCause（查询故障原因）

- **所属概念**：FaultCause（故障原因）
- **类型**：query（查询类）
- **行为描述**：按原因编码、原因名称、所属现象编码任意组合（AND）筛选故障原因，返回原因记录数组；三个条件都不填时返回全量原因字典。只读，不改变任何数据。
- **执行方式**：直接调用同名 MCP 工具 `QueryFaultCause`

### QueryFaultEvent（查询故障事件）

- **所属概念**：FaultEvent（故障事件）
- **类型**：query（查询类）
- **行为描述**：按事件编号、设备编号、故障现象编码、故障原因编码任意组合（AND）筛选故障事件，返回事件记录数组；四个条件都不填时返回全量事件；结果默认按发生时间（occurredAt）倒序输出。只读，不改变任何数据。
- **执行方式**：直接调用同名 MCP 工具 `QueryFaultEvent`

### CreateFaultEvent（创建故障事件）

- **所属概念**：FaultEvent（故障事件）
- **类型**：command（写入类）
- **行为描述**：为一次已判定的故障生成一条事件记录，写入事件编号、发生时间、设备编号、故障现象编码、故障原因编码；写入即生效，写入后事件不再被本 POC 修改，无处理状态与后续状态跃迁。
- **执行方式**：直接调用同名 MCP 工具 `CreateFaultEvent`

## 3 本体函数定义（关联概念）

### judgeParameterExceed（判断参数越限）

- **类型**：CALCULATION（计算型）
- **函数描述**：对入参 parameterSet 逐条判定：仅当记录的 conditionTag 与入参 currentConditionTag 字符串完全相等时参与比较；其余记录不比较，其 parameterId 列入 excludedParameterIds。 参与比较的记录按严格不等式判定：currentValue > normalUpperLimit → 越上限（exceedDirection="越上限"）； currentValue < normalLowerLimit → 越下限（exceedDirection="越下限"）；normalLowerLimit ≤ currentValue ≤ normalUpperLimit 视为正常、不进入明细；等于边界视为正常。deviation 为当前值与越界阈值之差的绝对值（越上限：currentValue − normalUpperLimit； 越下限：normalLowerLimit − currentValue），单位同 unit，不四舍五入。comparedCount 为参与比较条数（含正常与越限）， exceededCount 为越限明细条数。空值处理：某条 conditionTag 缺失/null/空串 → 不与 currentConditionTag 相等， 不参与比较，其 parameterId 进入 excludedParameterIds；currentConditionTag 缺失/null/空串 → 无记录能与之相等， 返回 comparedCount=0、exceededCount=0、exceededItems=[]、excludedParameterIds 为全部记录编号（按输入顺序）； parameterSet 为空 → comparedCount=0、exceededCount=0、exceededItems=[]、excludedParameterIds=[]。 以上情形均不报错。只判定、不回写、不生成事件。
- **关联概念**：Parameter（参数）
- **调用方式**：由关联规则在行为执行时自动调用

### checkParameterLimitValid（校验参数阈值区间）

- **类型**：VALIDATION（校验型）
- **函数描述**：对入参 parameterSet 每条记录先检查 normalLowerLimit、normalUpperLimit 是否均为有效数值（类型 number 且非 NaN）； 缺失、为 null、不是 number、或为 NaN，均判为「非数值」。两者均有效时再检查 normalLowerLimit ≤ normalUpperLimit： 大于判为「下限大于上限」，等于视为合格。不合格记录写入 invalidItems，violationType 取 "非数值" 或 "下限大于上限"； 同一记录优先判「非数值」（只要有一个边界非数值，只报「非数值」一条，不再比较大小）。所有记录合格时 pass=true、invalidCount=0； 任一记录不合格 pass=false，reason 写明不合格条数及不合格记录的参数编号。parameterSet 为空数组视为全部合格 （pass=true、invalidCount=0、invalidItems=[]）。明细中 normalLowerLimit、normalUpperLimit 为原值回显字符串、 不参与计算：数值按原样转字符串，缺失回显 "缺失"、null 回显 "null"、文本回显原文。只校验、不回写、不修正。
- **关联概念**：Parameter（参数）
- **调用方式**：由关联规则在行为执行时自动调用

### matchTriggeredPhenomenon（定位触发故障现象）

- **类型**：CALCULATION（计算型）
- **函数描述**：将入参 exceededParameterIds（按值去重）与 phenomenonSet 逐条比较 triggerParameterId： 字符串完全相等则判为本次触发的现象，写入 matchedItems。一个参数可匹配多种现象（已确认）， 多条现象全部进入 matchedItems，不丢不并；某越限参数编号找不到相等记录时写入 unmatchedParameterIds （去重、按输入顺序）；某越限参数编号匹配到 2 条及以上现象时，该编号同时写入 ambiguousParameterIds （现象不唯一，需规则侧处理）。不做阈值比较（由 judgeParameterExceed 承担）、不改数据、不生成事件。
- **关联概念**：Parameter（参数）、FaultPhenomenon（故障现象）
- **调用方式**：由关联规则在行为执行时自动调用

### checkPhenomenonComponentConsistency（校验现象部件与触发参数一致）

- **类型**：VALIDATION（校验型）
- **函数描述**：对入参 phenomenonSet 每条故障现象做两条路径比对：声明路径取该现象的 componentId； 推导路径先用 triggerParameterId 在 parameterSet 中找 parameterId 相等的参数取 sensorId， 再在 sensorSet 中找 sensorId 相等的传感器取 installComponentId。判定按短路顺序逐条执行： ① triggerParameterId 在 parameterSet 找不到 → 违规类型 "触发参数未找到"（sensorId=""、derivedComponentId=""，不再推导）； ② 参数找到但 sensorId 在 sensorSet 找不到 → "传感器未找到"（derivedComponentId=""）； ③ 两条链都通但 installComponentId ≠ componentId → "部件不一致"；④ 三条都成立则合格。 一条现象记录只报一条违规（先命中先报）。全部合格 pass=true；任一记录违规 pass=false， reason 写明不合格条数及各条违规类型。checkedCount = 检查的现象记录条数（含合格与不合格，不去重）； invalidCount = 不合格现象记录条数（因每条记录最多一条违规，它与违规条数恒等）。 phenomenonSet 为空数组视为全部合格（pass=true、checkedCount=0、invalidCount=0、invalidItems=[]）。 同一 parameterId 或 sensorId 出现多条时取集合中靠前第一条参与推导（二者主键唯一性由概念定义保证）。 只校验、不回写、不修正数据，不新增或修改关系。
- **关联概念**：FaultPhenomenon（故障现象）、Parameter（参数）、Sensor（传感器）
- **调用方式**：由关联规则在行为执行时自动调用

### checkDuplicateFaultEvent（校验时间窗内重复事件）

- **类型**：VALIDATION（校验型）
- **函数描述**：判断待生成事件是否与已有事件重复。入参 candidateEvent、existingEventSet、windowMinutes（单位：分钟）。 判定顺序（强制、短路）：① windowMinutes 是否为非负整数（<0 或非整数为非法）； ② candidateEvent.occurredAt 能否按 yyyy-MM-dd HH:mm:ss 解析； ③ existingEventSet 每条 occurredAt 能否按同一格式解析（不能解析的编号列入 unparsableEventIds）； ④ existingEventSet 是否为空数组；⑤ 逐条比较。优先级：①–③ 的参数非法分支先于 ④ 的空集分支 （即「空事件集 + windowMinutes=-5」→ pass=false、reason="时间窗参数非法"、conflictCount=0、 checkedCount=0、conflictingItems=[]）。参数非法分支统一返回：pass=false、conflictCount=0、 checkedCount=已有事件条数、conflictingItems=[]、reason 写明非法项（「时间窗参数非法」/ 「待生成事件发生时间无法解析」/「存在N条事件发生时间无法解析」）；windowStart/windowEnd 在 candidateEvent.occurredAt 可解析时按 occurredAt ± windowMinutes 给出、不可解析时均为空字符串 ""； 因「无法确认无重复时不予放行」，一律 pass=false。正常比较（步骤⑤）：①同编号：eventId 完全相等 → 重复， conflictType="同编号"（不受时间窗限制）；②时间窗内重复：deviceId、phenomenonCode、causeCode 三字段全部相等， 且两条 occurredAt 的绝对时间差换算为分钟（按秒求差后除以 60，保留两位小数，不四舍五入到整分）≤ windowMinutes （含端点）→ 重复，conflictType="时间窗内重复"。同一已有事件同时满足两条只记一次（取 "同编号"）。 无冲突项 pass=true、conflictCount=0、conflictingItems=[]；有冲突项 pass=false，reason 写明冲突条数及各条冲突类型与事件编号。 时间口径：格式统一 yyyy-MM-dd HH:mm:ss；不做时区换算，按字面时间比较；窗口边界为字面时间 ± windowMinutes 分钟， 格式同 occurredAt。existingEventSet 为空数组（且参数合法）→ pass=true、checkedCount=0、conflictCount=0、 conflictingItems=[]，仍给出窗口边界。只校验、不回写、不生成事件。
- **关联概念**：FaultEvent（故障事件）
- **调用方式**：由关联规则在行为执行时自动调用

### checkDeviceStatusAllowed（校验设备状态是否允许判定）

- **类型**：VALIDATION（校验型）
- **函数描述**：判断目标设备当前状态是否在「允许判定的状态清单」内。入参 device（含 deviceId、status，取自 QueryDevice）、 allowedStatuses（状态字符串数组，由场景配置，如 ["运行"]）。判定顺序（短路）： ① allowedStatuses 为空数组 → pass=false、reason="允许清单为空"； ② device.status 缺失、为 null、或为空字符串 → pass=false、reason="设备状态为空"； ③ device.status 与 allowedStatuses 中某元素字符串完全相等（区分大小写、不做别名或模糊匹配）→ pass=true； 否则 pass=false、reason="当前状态不在允许清单内"。入参 required:true 表示业务契约要求传入（设备一定有状态）， 不表示函数免除对违约输入的防御：函数遇违约输入不报错、不崩溃，直接判不通过。返回 deviceId、status、 allowedStatuses（原样回显）及 pass、reason。只判断、不回写、不改状态、不判断越限、不生成事件。
- **关联概念**：Device（设备）
- **调用方式**：由关联规则在行为执行时自动调用

## 4 本体规则定义（关联函数）

### DeviceStatusAllowedRule（设备状态允许判定）

- **触发位置**：前置（行为执行前校验）
- **所属行为**：CreateFaultEvent
- **关联函数**：checkDeviceStatusAllowed
- **规则描述**：用行为参数 deviceId 调用 QueryDevice 取唯一设备记录，将其 deviceId、status 作为 device 入参， 与场景配置常量 allowedStatuses 一并调用 checkDeviceStatusAllowed。 仅当 checkDeviceStatusAllowed.pass 为 true（即设备 status 为非空字符串，且与 allowedStatuses 中某个元素字符串完全相等，区分大小写、不做别名或模糊匹配）时， 允许执行 CreateFaultEvent 写入故障事件。 若 allowedStatuses 为空数组、device.status 缺失/null/空串或 status 不在清单内，函数返回 pass 为 false，规则一律不放行， 并将 reason（「允许清单为空」/「设备状态为空」/「当前状态不在允许清单内」）作为拒绝说明回传。 查询或函数执行失败时无法完成判断，不视为通过。
- **数据补充**：QueryDevice
- **判定与提示**：
  - 通过：设备状态在允许清单内，允许写入故障事件
  - 不通过：设备状态不允许或无法判断，拒绝写入故障事件

### PhenomenonUniqueMatchRule（越限参数唯一匹配现象）

- **触发位置**：前置（行为执行前校验）
- **所属行为**：CreateFaultEvent
- **关联函数**：judgeParameterExceed、matchTriggeredPhenomenon
- **规则描述**：用行为参数 deviceId 经 QueryDevice 关联定位传感器编号集合，再由 QuerySensor 取传感器编号后按 sensorId 调用 QueryParameter 取参数记录集作为 parameterSet，将 parameterId、parameterName、currentValue、normalLowerLimit、normalUpperLimit、conditionTag、unit 原样传入； 调用 QueryFaultPhenomenon 取故障现象定义集作为 phenomenonSet，将 phenomenonCode、phenomenonName、componentId、triggerParameterId 原样传入； 以场景配置或外部采集入参 currentConditionTag 与 parameterSet 一并调用 judgeParameterExceed，得到 exceededCount、comparedCount、exceededItems、excludedParameterIds； 再取 exceededItems[].parameterId 组成 exceededParameterIds，与 phenomenonSet 调用 matchTriggeredPhenomenon，得到 matchedItems、matchedCount、unmatchedParameterIds、ambiguousParameterIds。 四项条件按 AND 组合，全部成立才允许执行 CreateFaultEvent：① judgeParameterExceed.exceededCount ≥ 1；② matchTriggeredPhenomenon.matchedCount = 1； ③ unmatchedParameterIds 为空数组；④ ambiguousParameterIds 为空数组。 任一情形均不放行：exceededCount = 0（含 parameterSet 为空、currentConditionTag 缺失/null/空串、全部记录工况不匹配、或 currentValue 落在闭区间 [normalLowerLimit, normalUpperLimit] 内含等于边界）； matchedCount = 0（无现象可定位或 exceededParameterIds 为空）；matchedCount ≥ 2（单条越限参数命中多种现象致 ambiguousParameterIds 非空，或多条越限参数各命中不同现象）； unmatchedParameterIds 非空（即使 matchedCount = 1 也不放行）。 失败说明可引用 exceededCount、comparedCount、excludedParameterIds、matchedCount、unmatchedParameterIds、ambiguousParameterIds、matchedItems[].phenomenonCode。 取数失败或函数执行失败时无法完成判断，不视为通过。
- **数据补充**：QueryParameter、QueryFaultPhenomenon
- **判定与提示**：
  - 通过：越限参数唯一匹配到一条故障现象，允许创建
  - 不通过：越限参数未唯一匹配现象，不允许创建

### NoDuplicateEventRule（时间窗内不重复生成事件）

- **触发位置**：前置（行为执行前校验）
- **所属行为**：CreateFaultEvent
- **关联函数**：checkDuplicateFaultEvent
- **规则描述**：取 CreateFaultEvent 入参的 eventId、occurredAt、deviceId、phenomenonCode、causeCode 作为 candidateEvent， 调用 QueryFaultEvent 取已有故障事件全量作为 existingEventSet（将 eventId、occurredAt、deviceId、phenomenonCode、causeCode 原样传入）， 与场景配置常量 windowMinutes（整数，单位为分钟）一并调用 checkDuplicateFaultEvent，取 pass 作为规则判据。 仅当 checkDuplicateFaultEvent.pass 为 true 时允许执行 CreateFaultEvent 写入事件。 pass 为 true 表示两类重复均不存在：① existingEventSet 中无 eventId 与待生成事件完全相等的记录； ② 无记录的 deviceId、phenomenonCode、causeCode 三字段全部相等且两条 occurredAt 的绝对时间差（按秒求差 ÷ 60，保留两位小数）≤ windowMinutes（含端点）。 pass 为 false 一律不放行，拒绝说明可引用 conflictCount、conflictingItems[].conflictType（取值 同编号 / 时间窗内重复）、eventId、timeDiffMinutes、windowStart、windowEnd。 pass 为 false 的来源包括存在冲突项，以及参数非法分支：windowMinutes 为负数或非整数、candidateEvent.occurredAt 无法按 yyyy-MM-dd HH:mm:ss 解析、 existingEventSet 中存在无法解析的 occurredAt（其编号列入 unparsableEventIds）；参数非法分支优先于空集分支。 existingEventSet 为空数组且参数合法时返回 pass 为 true、checkedCount = 0、conflictCount = 0，规则不构成拦阻。 时间格式统一 yyyy-MM-dd HH:mm:ss，不做时区换算，按字面时间比较。取数失败或函数执行失败时无法完成判断，不视为通过。
- **数据补充**：QueryFaultEvent
- **判定与提示**：
  - 通过：无重复事件，允许生成故障事件
  - 不通过：存在重复或参数非法，拒绝生成事件
