"""Reject malformed or ambiguous model suggestions before using them."""


class MappingIncomplete(ValueError):
    """子表没能映射出关键字段：是映射问题，不是文件读不出来。"""


def messages(result):
    for key in ('errors', 'warnings'):
        if not isinstance(result.get(key), list):
            raise ValueError(f'模型返回缺少数组 {key}')
    if result['errors']:
        raise ValueError('模型报告错误: ' + str(result['errors']))


def validate_detection(result, headers):
    messages(result)
    item, position = result.get('item_column'), result.get('position_column')
    if not isinstance(item, str) or not item.strip() or item.strip() not in headers:
        raise ValueError('物料编号字段不存在或未确定')
    item = item.strip()
    if ('position_column' not in result or
            (position is not None and (not isinstance(position, str) or not position.strip() or
                                       position.strip() not in headers or position.strip() == item))):
        raise ValueError('位置号字段无效')
    if position is not None:
        position = position.strip()
    return item, position


def validate_mapping(result, source_headers, target_headers, target_item, target_position=None, excluded=()):
    messages(result)
    if not isinstance(result.get('mappings'), list):
        raise ValueError('模型未返回映射数组')
    pairs, sources, targets = [], set(), set()
    for entry in result['mappings']:
        if not isinstance(entry, dict):
            raise ValueError('映射条目不是对象')
        source, target = entry.get('source_column'), entry.get('target_column')
        if source not in source_headers or target not in target_headers or not source or not target:
            raise ValueError(f'映射字段不存在: {source!r} -> {target!r}')
        if source in sources or target in targets or target in excluded:
            raise ValueError(f'映射重复或目标字段被排除: {source!r} -> {target!r}')
        sources.add(source); targets.add(target); pairs.append((source, target))
    if target_item not in targets:
        raise MappingIncomplete('缺少物料编号映射')
    if target_position and target_position not in targets:
        raise MappingIncomplete('目标表有位置号，但子表未能映射位置号')
    return pairs
