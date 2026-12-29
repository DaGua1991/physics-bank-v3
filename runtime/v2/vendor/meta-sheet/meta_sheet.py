#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""题库元数据 Excel 往返：导出 / 解析校验。

export: index.json（或筛选后的 items JSON）→ xlsx
parse : xlsx → 变更行 + 校验错误（JSON 输出）
"""
import argparse
import json
import os
import re
import sys
from datetime import datetime

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

HEADERS = [
    ("id", "题号", 16),
    ("type", "题型", 10),
    ("track", "轨道", 10),
    ("stage", "阶段", 10),
    ("kind", "种类", 10),
    ("difficulty", "难度", 8),
    ("source", "来源", 26),
    ("review", "复核", 10),
    ("reviewNote", "复核备注", 18),
    ("answerSource", "答案来源", 11),
    ("tags", "标签", 20),
    ("knowledge", "知识点", 34),
    ("catalog", "章节", 34),
    ("excerpt", "题干（只读）", 60),
]
FIELDS = [key for key, _, _ in HEADERS]
EDITABLE = [key for key in FIELDS if key not in ("id", "excerpt")]
CLEAR = {"-", "－", "（空）", "(空)", "清空"}
SEP = re.compile(r"[；;、,，]")
SEP_KNOW = re.compile(r"[；;]")


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def norm(value):
    if value is None:
        return ""
    return str(value).strip()


def knowledge_index(points_path, competition_path):
    index = {}
    for path in (points_path, competition_path):
        if not path or not os.path.exists(path):
            continue
        doc = load(path)
        for item in doc.get("points") or []:
            name = norm(item.get("name"))
            if name and name not in index:
                index[name] = {
                    "id": item.get("id", ""),
                    "name": name,
                    "path": item.get("path") or [],
                    "library": "competition" if "competition" in path else "points",
                }
    return index


def catalog_index(items):
    by_path, by_name = {}, {}
    for item in items:
        for entry in item.get("catalog") or []:
            if not isinstance(entry, dict) or not entry.get("name"):
                continue
            path = " / ".join([norm(p) for p in (entry.get("path") or [])]) or norm(entry.get("name"))
            by_path.setdefault(path, entry)
            by_name.setdefault(norm(entry.get("name")), []).append((path, entry))
    return by_path, by_name


def enums_of(items, field):
    values = {norm(item.get(field)) for item in items if norm(item.get(field))}
    return sorted(values)


def knowledge_text(item):
    names = [norm(entry.get("name")) for entry in (item.get("knowledge") or []) if isinstance(entry, dict) and entry.get("name")]
    return "；".join(names)


def catalog_text(item):
    parts = []
    for entry in item.get("catalog") or []:
        if isinstance(entry, dict) and entry.get("name"):
            path = entry.get("path") or [entry.get("name")]
            parts.append(" / ".join([norm(p) for p in path]))
    return "；".join(parts)


def tags_text(item):
    return "、".join([norm(tag) for tag in (item.get("tags") or []) if norm(tag)])


def export_xlsx(items, out, points_path, competition_path):
    wb = Workbook()
    ws = wb.active
    ws.title = "元数据"
    head_fill = PatternFill("solid", fgColor="E8EEF6")
    for col, (key, label, width) in enumerate(HEADERS, 1):
        cell = ws.cell(row=1, column=col, value=label)
        cell.font = Font(bold=True)
        cell.fill = head_fill
        cell.alignment = Alignment(vertical="center")
        ws.column_dimensions[get_column_letter(col)].width = width
    for row, item in enumerate(items, 2):
        values = {
            "id": item.get("id", ""),
            "type": item.get("type", ""),
            "track": item.get("track", ""),
            "stage": item.get("stage", ""),
            "kind": item.get("kind", ""),
            "difficulty": "" if item.get("difficulty") is None else item.get("difficulty"),
            "source": item.get("source", ""),
            "review": item.get("review", ""),
            "reviewNote": item.get("reviewNote", ""),
            "answerSource": item.get("answerSource", ""),
            "tags": tags_text(item),
            "knowledge": knowledge_text(item),
            "catalog": catalog_text(item),
            "excerpt": re.sub(r"\s+", " ", norm(item.get("excerpt")))[:160],
        }
        for col, (key, _, _) in enumerate(HEADERS, 1):
            cell = ws.cell(row=row, column=col, value=values[key])
            if key in ("id", "excerpt"):
                cell.font = Font(color="808080")
    ws.freeze_panes = "B2"
    ws.auto_filter.ref = f"A1:{get_column_letter(len(HEADERS))}{max(2, len(items) + 1)}"

    # 下拉选项
    enum_map = {
        "type": enums_of(items, "type"),
        "track": enums_of(items, "track"),
        "stage": enums_of(items, "stage"),
        "kind": enums_of(items, "kind"),
        "review": enums_of(items, "review") or ["已复核", "待订正"],
        "answerSource": ["human", "ai", "mixed"],
    }
    for key, values in enum_map.items():
        if not values:
            continue
        col = FIELDS.index(key) + 1
        letter = get_column_letter(col)
        dv = DataValidation(type="list", formula1='"' + ",".join(values).replace('"', "") + '"', allow_blank=True)
        ws.add_data_validation(dv)
        dv.add(f"{letter}2:{letter}{max(2, len(items) + 1500)}")

    # 说明
    info = wb.create_sheet("说明")
    rows = [
        ("怎么用", "改完这一页保存为 xlsx，回到题库点「元数据表格 → 导入」；只应用有变化的格子。"),
        ("空值", "留空 = 不修改；要清空某字段填 - 。"),
        ("多值", "标签用、分隔；知识点用；分隔；章节写完整路径，例如：必修 第二册 / 第七章 / 4. 宇宙航行"),
        ("题号 / 题干", "只读，改了会对不上题。"),
        ("难度", "填 1–5 的数字，或留空。"),
        ("答案来源", "human / ai / mixed，留空不修改。"),
        ("知识点候选", "见「知识点清单」页，名称必须完全一致。"),
        ("章节候选", "见「章节清单」页，写完整路径或唯一名称。"),
    ]
    info.column_dimensions["A"].width = 16
    info.column_dimensions["B"].width = 90
    for row, (key, value) in enumerate(rows, 1):
        info.cell(row=row, column=1, value=key).font = Font(bold=True)
        info.cell(row=row, column=2, value=value).alignment = Alignment(wrap_text=True)

    points = knowledge_index(points_path, competition_path)
    kp = wb.create_sheet("知识点清单")
    kp.append(["名称", "路径", "ID"])
    for name, entry in sorted(points.items()):
        kp.append([name, " / ".join(entry.get("path") or []), entry.get("id", "")])
    kp.freeze_panes = "A2"

    by_path, _ = catalog_index(items)
    cat = wb.create_sheet("章节清单")
    cat.append(["完整路径", "名称", "ID"])
    for path, entry in sorted(by_path.items()):
        cat.append([path, entry.get("name", ""), entry.get("id", "")])
    cat.freeze_panes = "A2"

    wb.save(out)
    return len(items)


def resolve_field(field, raw, item, knowledge, by_path, by_name, errors, row):
    text = norm(raw)
    if text in CLEAR:
        if field == "difficulty":
            return None
        if field in ("tags", "knowledge", "catalog"):
            return []
        return ""
    if field in ("type", "track", "stage", "kind"):
        return text
    if field == "difficulty":
        if text == "":
            return None
        try:
            value = float(text)
        except ValueError:
            errors.append({"row": row, "id": item.get("id", ""), "field": field, "message": f"难度必须是数字：{text}"})
            return None
        return int(value) if value.is_integer() else value
    if field == "tags":
        return [part.strip() for part in SEP.split(text) if part.strip()]
    if field == "knowledge":
        if text in CLEAR:
            return []
        names = [part.strip() for part in SEP_KNOW.split(text) if part.strip()]
        own_entries = [entry for entry in (item.get("knowledge") or []) if isinstance(entry, dict)]
        # 原样导出再导回：名字顺序完全一致就保留原条目，避免同名知识点（不同 id）被解析错。
        if [norm(entry.get("name")) for entry in own_entries] == names:
            return [{"id": entry.get("id", ""), "name": entry.get("name", ""), "path": entry.get("path") or [], "library": entry.get("library", "points")} for entry in own_entries]
        own = {norm(entry.get("name")): entry for entry in own_entries}
        resolved = []
        for name in names:
            entry = own.get(name) or knowledge.get(name)
            if entry is None:
                errors.append({"row": row, "id": item.get("id", ""), "field": field, "message": f"未知知识点：{name}"})
                continue
            resolved.append({"id": entry.get("id", ""), "name": entry.get("name", ""), "path": entry.get("path") or [], "library": entry.get("library", "points")})
        return resolved
    if field == "catalog":
        if text in CLEAR:
            return []
        entries = []
        for part in [p.strip() for p in SEP.split(text) if p.strip()]:
            entry = by_path.get(part)
            if entry is None:
                matches = by_name.get(part) or []
                if len(matches) == 1:
                    entry = matches[0][1]
                elif len(matches) > 1:
                    errors.append({"row": row, "id": item.get("id", ""), "field": field, "message": f"章节名不唯一，请写完整路径：{part}"})
                    continue
            if entry is None:
                errors.append({"row": row, "id": item.get("id", ""), "field": field, "message": f"未知章节：{part}"})
                continue
            entries.append({"id": entry.get("id", ""), "name": entry.get("name", ""), "path": entry.get("path") or [entry.get("name", "")]})
        return entries
    return text


def current_value(item, field):
    if field == "tags":
        return [norm(tag) for tag in (item.get("tags") or []) if norm(tag)]
    if field == "knowledge":
        return [{"id": e.get("id", ""), "name": e.get("name", ""), "path": e.get("path") or [], "library": e.get("library", "points")} for e in (item.get("knowledge") or []) if isinstance(e, dict)]
    if field == "catalog":
        return [{"id": e.get("id", ""), "name": e.get("name", ""), "path": e.get("path") or []} for e in (item.get("catalog") or []) if isinstance(e, dict)]
    if field == "difficulty":
        return item.get("difficulty")
    return norm(item.get(field))


def comparable(value):
    if isinstance(value, list):
        simplified = []
        for entry in value:
            if isinstance(entry, dict):
                simplified.append({"id": entry.get("id", ""), "name": entry.get("name", ""), "path": entry.get("path") or []})
            else:
                simplified.append(entry)
        return json.dumps(simplified, ensure_ascii=False, sort_keys=True)
    if value is None:
        return ""
    if isinstance(value, (int, float)):
        return str(float(value))
    return norm(value)


def parse_xlsx(path, index_path, points_path, competition_path, items_override=None):
    items = items_override if items_override is not None else load(index_path).get("items") or []
    by_id = {item.get("id"): item for item in items}
    knowledge = knowledge_index(points_path, competition_path)
    by_path, by_name = catalog_index(items)
    wb = load_workbook(path, read_only=True, data_only=True)
    ws = wb["元数据"] if "元数据" in wb.sheetnames else wb.worksheets[0]
    rows = list(ws.iter_rows(values_only=True))
    if not rows:
        return {"rows": [], "errors": [{"row": 0, "id": "", "field": "", "message": "空表"}], "total": 0}
    header = [norm(value) for value in rows[0]]
    col_of = {label: index for index, label in enumerate(header)}
    missing = [label for _, label, _ in HEADERS if label not in col_of and label not in ("题号", "题干（只读）")]
    if "题号" not in col_of:
        return {"rows": [], "errors": [{"row": 1, "id": "", "field": "id", "message": "缺少「题号」列"}], "total": 0}
    errors, changes = [], []
    total = 0
    for offset, values in enumerate(rows[1:], start=2):
        item_id = norm(values[col_of["题号"]]) if col_of["题号"] < len(values) else ""
        if item_id == "":
            continue
        total += 1
        item = by_id.get(item_id)
        if item is None:
            errors.append({"row": offset, "id": item_id, "field": "id", "message": "题库里没有这个题号"})
            continue
        patch, diff = {}, {}
        for key, label, _ in HEADERS:
            if key not in EDITABLE:
                continue
            if label not in col_of:
                continue
            column = col_of[label]
            raw = values[column] if column < len(values) else ""
            if norm(raw) == "":
                continue
            value = resolve_field(key, raw, item, knowledge, by_path, by_name, errors, offset)
            if key in ("knowledge", "catalog") and any(error["row"] == offset and error["field"] == key for error in errors):
                continue
            if comparable(value) != comparable(current_value(item, key)):
                patch[key] = value
                diff[key] = {"from": current_value(item, key), "to": value}
        if patch:
            changes.append({"id": item_id, "patch": patch, "diff": diff})
    return {"rows": changes, "errors": errors, "total": total, "changed": len(changes)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("command", choices=("export", "parse"))
    ap.add_argument("--index", required=True)
    ap.add_argument("--items", default="", help="筛选后的 items JSON（可选）")
    ap.add_argument("--points", default="")
    ap.add_argument("--competition", default="")
    ap.add_argument("--out", required=True)
    ap.add_argument("--xlsx", default="")
    args = ap.parse_args()

    if args.command == "export":
        items = load(args.items) if args.items else (load(args.index).get("items") or [])
        count = export_xlsx(items, args.out, args.points, args.competition)
        print(json.dumps({"ok": True, "count": count}, ensure_ascii=False))
        return 0

    result = parse_xlsx(args.xlsx, args.index, args.points, args.competition)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False)
    print(json.dumps({"ok": True, "changed": result["changed"], "errors": len(result["errors"])}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
