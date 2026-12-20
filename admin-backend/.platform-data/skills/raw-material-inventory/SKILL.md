---
name: raw-material-inventory
description: 原材料、库存以及采购相关的技能库
metadata:
  ontology_id: '1'
  ontology_name: 原材料采购和库存
  scenario_id: '1'
  scenario_name: 生产调度
---

# 原材料采购和库存本体技能

## 1 本体关系网络（五元组）

| 行为（左端） | 概念（左端） | 关系 | 概念（右端） | 行为（右端） |
|---|---|---|---|---|
| QueryRawMaterials | RawMaterial（原材料） | HasRawInventory（拥有库存）·1:1 | RawMaterialInventory（原材料库存） | QueryInventory |
| CreatePurchaseRecord；CancelPurchaseRecord；ReceiveRawMaterial；QueryPurchaseRecords | PurchaseRecord（原材料采购记录） | RecordsRawMaterial（记录原材料）·N:1 | RawMaterial（原材料） | QueryRawMaterials |
| CreatePurchaseRecord；CancelPurchaseRecord；ReceiveRawMaterial；QueryPurchaseRecords | PurchaseRecord（原材料采购记录） | OrderedFromSupplier（从...采购）·N:1 | Supplier（供应商） | QuerySuppliers |
| - | CustomerOrder（客户订单） | ContainsPurchaseRecord（包含采购记录）·1:N | PurchaseRecord（原材料采购记录） | CreatePurchaseRecord；CancelPurchaseRecord；ReceiveRawMaterial；QueryPurchaseRecords |
| QuerySuppliers | Supplier（供应商） | HasCapability（拥有供应能力）·1:N | DeliveryCapability（交货能力） | QuerySupplierCapability |

共 6 个概念、5 条关系、8 个行为。

## 2 本体行为定义（关联概念）

### CreatePurchaseRecord（创建原材料采购单）

- **所属概念**：PurchaseRecord（原材料采购记录）
- **类型**：command（写入类）
- **行为描述**：创建一笔新的原材料采购记录
- **执行方式**：直接调用同名 MCP 工具 `CreatePurchaseRecord`

### CancelPurchaseRecord（取消原材料采购单）

- **所属概念**：PurchaseRecord（原材料采购记录）
- **类型**：command（写入类）
- **行为描述**：取消一笔已创建但尚未入库的采购记录
- **执行方式**：直接调用同名 MCP 工具 `CancelPurchaseRecord`

### ReceiveRawMaterial（入库原材料）

- **所属概念**：PurchaseRecord（原材料采购记录）
- **类型**：command（写入类）
- **行为描述**：将采购的原材料入库
- **执行方式**：直接调用同名 MCP 工具 `ReceiveRawMaterial`

### QueryInventory（查询原材料库存信息）

- **所属概念**：RawMaterialInventory（原材料库存）
- **类型**：query（查询类）
- **行为描述**：获取原材料的可用库存、累计库存和待入库等信息
- **执行方式**：直接调用同名 MCP 工具 `QueryInventory`

### QueryPurchaseRecords（查询原材料采购单信息）

- **所属概念**：PurchaseRecord（原材料采购记录）
- **类型**：query（查询类）
- **行为描述**：获取原材料采购明细，如关联客户订单、到位信息等
- **执行方式**：直接调用同名 MCP 工具 `QueryPurchaseRecords`

### QueryRawMaterials（查询原材料基本信息）

- **所属概念**：RawMaterial（原材料）
- **类型**：query（查询类）
- **行为描述**：获取原材料名称、编号、单位和安全库存等基本信息
- **执行方式**：直接调用同名 MCP 工具 `QueryRawMaterials`

### QuerySuppliers（查询供应商信息）

- **所属概念**：Supplier（供应商）
- **类型**：query（查询类）
- **行为描述**：获取供应商编号、名称、地址和联系方式等基本信息
- **执行方式**：直接调用同名 MCP 工具 `QuerySuppliers`

### QuerySupplierCapability（查询供应商供货能力）

- **所属概念**：DeliveryCapability（交货能力）
- **类型**：query（查询类）
- **行为描述**：获取供应商的供货能力，如可供原材料、交货周期等
- **执行方式**：直接调用同名 MCP 工具 `QuerySupplierCapability`

## 3 本体函数定义（关联概念）

### sumRawNotArrivalQty（原材料未到位数）

- **类型**：CALCULATION（计算型）
- **函数描述**：根据传入的数据包指定的原材料，过滤掉到位时间小于当前时间的部分，对剩余部分的到位数arrivalQuantity求和。
- **关联概念**：PurchaseRecord（原材料采购记录）
- **调用方式**：由关联规则在行为执行时自动调用

### checkRawMaterialUnit（校验采购原材料单位一致性）

- **类型**：VALIDATION（校验型）
- **函数描述**：校验采购单的 rawMaterialId 存在于原材料主数据，且 unit 与原材料定义单位一致。
- **关联概念**：PurchaseRecord（原材料采购记录）、RawMaterial（原材料）
- **调用方式**：由关联规则在行为执行时自动调用

### checkArrivalTimeValidity（校验采购到位时间合理性）

- **类型**：VALIDATION（校验型）
- **函数描述**：校验采购单的到位时间（arrivalTime）晚于采购发生日（当前日期）
- **关联概念**：PurchaseRecord（原材料采购记录）
- **调用方式**：由关联规则在行为执行时自动调用

### checkSupplierExistence（校验采购供应商存在性）

- **类型**：VALIDATION（校验型）
- **函数描述**：校验采购单的供应商名称存在于供应商主数据
- **关联概念**：PurchaseRecord（原材料采购记录）、Supplier（供应商）
- **调用方式**：由关联规则在行为执行时自动调用

### checkRelatedOrderExistence（校验采购关联订单存在性）

- **类型**：VALIDATION（校验型）
- **函数描述**：校验采购单的关联客户订单：未填写通过，填写时必须存在于客户订单集合（客户订单数据需跨本体提供）
- **关联概念**：PurchaseRecord（原材料采购记录）
- **调用方式**：由关联规则在行为执行时自动调用

### inferPurchasePurpose（推导采购目的）

- **类型**：CALCULATION（计算型）
- **函数描述**：根据关联客户订单推导采购目的（未关联→补充库存；否则→生产订单备料）
- **关联概念**：PurchaseRecord（原材料采购记录）
- **调用方式**：由关联规则在行为执行时自动调用

## 4 本体规则定义（关联函数）

### V01_UnitConsistency_Purchase（采购-原料存在且单位一致）

- **触发位置**：前置（行为执行前校验）
- **所属行为**：CreatePurchaseRecord
- **关联函数**：checkRawMaterialUnit
- **规则描述**：创建采购单时，提供的原材料ID（rawMaterialId）必须存在，且单位也必须与原材料的定义一致。
- **数据补充**：QueryPurchaseRecords、QueryRawMaterials
- **判定与提示**：
  - 通过：原材料存在且单位一致，允许创建采购单
  - 不通过：原材料不存在或单位不一致，禁止创建采购单

### V03_ArrivalTimeValidity（采购-到位时间合理性）

- **触发位置**：前置（行为执行前校验）
- **所属行为**：CreatePurchaseRecord
- **关联函数**：checkArrivalTimeValidity
- **规则描述**：创建采购单时，输入的到位时间（arrivalTime）必须晚于采购发生日（以当前日期为准）。
- **数据补充**：QueryPurchaseRecords
- **判定与提示**：
  - 通过：到位时间晚于当前日期，校验通过
  - 不通过：到位时间不晚于当前日期，校验不通过

### V05_SupplierExistence（采购-供应商名称一致）

- **触发位置**：前置（行为执行前校验）
- **所属行为**：CreatePurchaseRecord
- **关联函数**：checkSupplierExistence
- **规则描述**：创建采购单时，提供的供应商名称（supplierName）必须存在，不能随便杜撰。
- **数据补充**：QueryPurchaseRecords、QuerySuppliers
- **判定与提示**：
  - 通过：供应商名称存在，允许创建采购单
  - 不通过：供应商名称不存在，禁止创建采购单

### I04_RelatedOrderValidation（采购-关联订单存在性）

- **触发位置**：前置（行为执行前校验）
- **所属行为**：CreatePurchaseRecord
- **关联函数**：checkRelatedOrderExistence
- **规则描述**：创建采购单时，如果客户订单relatedOrderId不为空，则必须存在于客户订单中
- **数据补充**：QueryPurchaseRecords
- **判定与提示**：
  - 通过：关联订单校验通过，可以创建采购单
  - 不通过：关联订单不存在，禁止创建采购单
