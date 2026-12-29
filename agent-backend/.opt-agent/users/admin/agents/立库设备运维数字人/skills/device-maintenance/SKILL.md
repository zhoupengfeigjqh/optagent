---
name: device-maintenance
description: 与设备运维相关，包括设备、部件、传感器以及异常、故障等内容
metadata:
  ontology_id: '5'
  ontology_name: 设备维护
  scenario_id: '2'
  scenario_name: 立库
---

# 设备维护本体技能

## 1 本体概念

| 中文名 | 英文名 | 描述 |
|---|---|---|
| 设备 | Device | 可以监测的立库运行设备（堆垛机、输送机等），是故障事件关联的主体；设备类型与运行状态在属性中表达，不拆分为子概念 |
| 部件 | Component | 设备上可定位故障的功能组成部分（如载货台、货叉、行走机构），是故障现象与故障原因的定位单元 |
| 传感器 | Sensor | 安装在部件上采集运行参数的器件（振动、电流、压力、温度、编码器） |
| 参数 | Parameter | 针对一个参数项与一个工况标签组合的一条监测记录，含当前值与该工况下的正常上下限阈值，是规则判定的输入；同一参数项在满载与空载、伸出与缩回时分别是一条记录 |
| 故障现象 | FaultPhenomenon | 部件上可被观测和识别的异常表现（如振动超限、行程偏差），由唯一的触发参数记录越限而成立，是规则判定输出的一端 |
| 故障原因 | FaultCause | 引起故障现象的可能成因，是推荐维修措施的载体，也是规则判定输出的另一端 |
| 故障事件 | FaultEvent | 一次已判定的故障记录，串联设备、故障现象、故障原因与发生时间，形成完整排查链路 |

## 2 本体概念属性

### Device（设备）

| 中文名 | 英文名 | 类型 | 约束 |
|---|---|---|---|
| 设备编号 | deviceId | string | 唯一；必填；模式=^[A-Za-z0-9-]{1,32}$ |
| 设备类型 | deviceType | string | 必填；枚举=[堆垛机, 输送机] |
| 设备状态 | status | string | 必填；枚举=[停机, 运行, 维护] |
| 创建时间 | createdAt | string | 必填；模式=^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$ |
| 更新时间 | updatedAt | string | 必填；模式=^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$ |

### Component（部件）

| 中文名 | 英文名 | 类型 | 约束 |
|---|---|---|---|
| 部件编号 | componentId | string | 唯一；必填；模式=^[A-Za-z0-9-]{1,32}$ |
| 部件类型 | componentType | string | 必填 |
| 所属设备编号 | deviceId | string | 必填；模式=^[A-Za-z0-9-]{1,32}$ |
| 创建时间 | createdAt | string | 必填；模式=^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$ |
| 更新时间 | updatedAt | string | 必填；模式=^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$ |

### Sensor（传感器）

| 中文名 | 英文名 | 类型 | 约束 |
|---|---|---|---|
| 传感器编号 | sensorId | string | 唯一；必填；模式=^[A-Za-z0-9-]{1,32}$ |
| 传感器类型 | sensorType | string | 必填；枚举=[振动, 电流, 压力, 温度, 编码器] |
| 安装部件编号 | installComponentId | string | 必填；模式=^[A-Za-z0-9-]{1,32}$ |
| 创建时间 | createdAt | string | 必填；模式=^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$ |
| 更新时间 | updatedAt | string | 必填；模式=^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$ |

### Parameter（参数）

| 中文名 | 英文名 | 类型 | 约束 |
|---|---|---|---|
| 参数编号 | parameterId | string | 唯一；必填；模式=^[A-Za-z0-9-]{1,32}$ |
| 参数名称 | parameterName | string | 必填 |
| 所属传感器编号 | sensorId | string | 必填；模式=^[A-Za-z0-9-]{1,32}$ |
| 当前值 | currentValue | number | 必填 |
| 正常下限 | normalLowerLimit | number | 必填 |
| 正常上限 | normalUpperLimit | number | 必填 |
| 工况标签 | conditionTag | string | 必填；枚举=[满载, 空载, 伸出, 缩回] |
| 单位 | unit | string | 必填 |
| 创建时间 | createdAt | string | 必填；模式=^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$ |
| 更新时间 | updatedAt | string | 必填；模式=^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$ |

### FaultPhenomenon（故障现象）

| 中文名 | 英文名 | 类型 | 约束 |
|---|---|---|---|
| 现象编码 | phenomenonCode | string | 唯一；必填；模式=^[A-Za-z0-9-]{1,32}$ |
| 现象名称 | phenomenonName | string | 必填 |
| 所属部件编号 | componentId | string | 必填；模式=^[A-Za-z0-9-]{1,32}$ |
| 触发参数编号 | triggerParameterId | string | 必填；模式=^[A-Za-z0-9-]{1,32}$ |
| 创建时间 | createdAt | string | 必填；模式=^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$ |
| 更新时间 | updatedAt | string | 必填；模式=^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$ |

### FaultCause（故障原因）

| 中文名 | 英文名 | 类型 | 约束 |
|---|---|---|---|
| 原因编码 | causeCode | string | 唯一；必填；模式=^[A-Za-z0-9-]{1,32}$ |
| 原因名称 | causeName | string | 必填 |
| 推荐维修措施 | recommendedMeasure | string | 必填 |
| 所属现象编码 | phenomenonCode | string | 必填；模式=^[A-Za-z0-9-]{1,32}$ |
| 创建时间 | createdAt | string | 必填；模式=^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$ |
| 更新时间 | updatedAt | string | 必填；模式=^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$ |

### FaultEvent（故障事件）

| 中文名 | 英文名 | 类型 | 约束 |
|---|---|---|---|
| 事件编号 | eventId | string | 唯一；必填；模式=^[A-Za-z0-9-]{1,32}$ |
| 发生时间 | occurredAt | string | 必填；模式=^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$ |
| 设备编号 | deviceId | string | 必填；模式=^[A-Za-z0-9-]{1,32}$ |
| 故障现象编码 | phenomenonCode | string | 必填；模式=^[A-Za-z0-9-]{1,32}$ |
| 故障原因编码 | causeCode | string | 必填；模式=^[A-Za-z0-9-]{1,32}$ |
| 创建时间 | createdAt | string | 必填；模式=^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$ |
| 更新时间 | updatedAt | string | 必填；模式=^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$ |

## 3 本体对象关系

| 概念（左） | 关系 | 概念（右） |
|---|---|---|
| Device（设备） | HasComponent（拥有部件）·1:N | Component（部件） |
| Component（部件） | HasSensor（拥有传感器）·1:N | Sensor（传感器） |
| Sensor（传感器） | GeneratesParameter（产生参数）·1:N | Parameter（参数） |
| Component（部件） | ExhibitsFaultPhenomenon（表现故障现象）·1:N | FaultPhenomenon（故障现象） |
| FaultPhenomenon（故障现象） | AttributedToFaultCause（归因于故障原因）·1:N | FaultCause（故障原因） |
| FaultEvent（故障事件） | OccursOnDevice（发生于设备）·N:1 | Device（设备） |
| FaultEvent（故障事件） | IdentifiesFaultPhenomenon（识别故障现象）·N:1 | FaultPhenomenon（故障现象） |
| FaultEvent（故障事件） | DiagnosesFaultCause（诊断出故障原因）·N:1 | FaultCause（故障原因） |
| FaultPhenomenon（故障现象） | TriggeredByParameter（触发自参数）·N:1 | Parameter（参数） |

共 7 个概念、44 个属性、9 条对象关系。
