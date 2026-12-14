#!/usr/bin/env python3
# 联通资费专区变化监测：深圳 + 珠海全部资费，有变化 Bark 推送，无变化安静。
# 数据接口：mxx.client.10010.com/servicequerybusiness/queryTariffNew/*
# Bark Key 从 /root/.bark_key 读取（权限 600，自己写入，不要写进脚本）。
import hashlib
import json
import os
import sys
import time
import urllib.parse
import urllib.request
import uuid

BASE = "https://mxx.client.10010.com/servicequerybusiness/queryTariffNew"
REFERER = "https://imgxx.client.10010.com/zifeizhuanqu/index.html"
PROVINCE = "051"  # 广东
CITIES = {"540": "深圳", "620": "珠海"}
STATE_DIR = "/var/lib/unicom-tariff"
SNAPSHOT = os.path.join(STATE_DIR, "snapshot.json")
FAIL_COUNT = os.path.join(STATE_DIR, "fail-count")
BARK_KEY_FILE = "/root/.bark_key"
BATCH = 50
# 通知里逐项对比的字段；其余字段变化只报「内容有变」
KEY_FIELDS = [
    ("name", "名称"),
    ("feesStandard", "资费标准"),
    ("feeUnit", "资费单位"),
    ("startDate", "上线日期"),
    ("endDate", "下线日期"),
    ("codeType", "类型"),
]


def post(path, params):
    params = dict(params)
    params["behaviorId"] = uuid.uuid4().hex
    data = urllib.parse.urlencode(params).encode()
    req = urllib.request.Request(
        BASE + path,
        data=data,
        headers={
            "Content-Type": "application/x-www-form-urlencoded",
            "Referer": REFERER,
            "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) "
            "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
        },
    )
    last_err = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                body = json.loads(resp.read().decode("utf-8", "replace"))
            if body.get("code") == "0001" and path == "/threeLevelName":
                return {"dataList": []}  # 空分类
            if body.get("code") != "0000":
                raise RuntimeError(f"{path} code={body.get('code')} msg={body.get('msg')}")
            return body.get("data") or {}
        except Exception as e:
            last_err = e
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"{path} 请求失败: {last_err}")


def fetch_all():
    """返回 {key: record}，key = 城市|一级|二级|方案编号"""
    records = {}
    for city_id, city_name in CITIES.items():
        index = post("/indexData", {"provinceId": PROVINCE, "cityId": city_id})
        levels = index.get("levelList") or []
        if not levels:
            raise RuntimeError(f"{city_name} 分类列表为空")
        for first in levels:
            for second in first.get("secondLevels") or []:
                three = post(
                    "/threeLevelName",
                    {
                        "tariffAttributes": 2,
                        "firstLevel": first["firstLevel"],
                        "secondLevel": second["secondLevel"],
                        "provinceId": PROVINCE,
                        "cityId": city_id,
                    },
                )
                items = three.get("dataList") or []
                cat = f"{first['firstLevelName']}＞{second['secondLevelName']}"
                for i in range(0, len(items), BATCH):
                    batch = items[i : i + BATCH]
                    ids = "_".join(x["id"] for x in batch)
                    detail = post(
                        f"/operateData/{ids}",
                        {
                            "page": 1,
                            "size": len(batch),
                            "provinceId": PROVINCE,
                            "cityId": city_id,
                        },
                    )
                    details = detail.get("detailList") or []
                    if len(details) != len(batch):
                        raise RuntimeError(
                            f"{city_name} {cat} 详情条数不符 {len(details)}/{len(batch)}"
                        )
                    for item, det in zip(batch, details):
                        report_no = det.get("reportNo") or item["id"]
                        key = f"{city_id}|{first['firstLevel']}|{second['secondLevel']}|{report_no}"
                        rec = {f: str(det.get(f) or "") for f, _ in KEY_FIELDS}
                        rec["reportNo"] = report_no
                        rec["city"] = city_name
                        rec["category"] = cat
                        rec["hash"] = hashlib.sha256(
                            json.dumps(det, ensure_ascii=False, sort_keys=True).encode()
                        ).hexdigest()
                        records[key] = rec
                time.sleep(0.3)
    return records


def diff(old, new):
    """返回变化列表 [(类型, record, 说明)]，类型: 新增/消失/变更"""
    changes = []
    for key, rec in new.items():
        if key not in old:
            changes.append(("新增", rec, ""))
        else:
            prev = old[key]
            diffs = [
                f"{label}: {prev.get(f, '')} → {rec.get(f, '')}"
                for f, label in KEY_FIELDS
                if prev.get(f, "") != rec.get(f, "")
            ]
            if not diffs and prev.get("hash") != rec.get("hash"):
                diffs = ["服务内容等详情有变"]
            if diffs:
                changes.append(("变更", rec, "；".join(diffs)))
    for key, rec in old.items():
        if key not in new:
            changes.append(("消失", rec, ""))
    return changes


def format_changes(changes):
    """同一方案编号在两市/多分类的同类变化合并成一行。"""
    grouped = {}
    for kind, rec, note in changes:
        gkey = (kind, rec["reportNo"], note)
        grouped.setdefault(gkey, {"rec": rec, "places": []})
        grouped[gkey]["places"].append(f"{rec['city']} {rec['category']}")
    lines = []
    for (kind, report_no, note), g in grouped.items():
        rec = g["rec"]
        places = "、".join(sorted(set(g["places"])))
        price = f"{rec['feesStandard']}{rec['feeUnit']}" if rec["feesStandard"] else ""
        line = f"【{kind}】{rec['name']}（{report_no}）"
        if price:
            line += f" {price}"
        line += f"\n{places}"
        if note:
            line += f"\n{note}"
        lines.append(line)
    return lines


def bark(title, body):
    try:
        with open(BARK_KEY_FILE) as f:
            key = f.read().strip()
    except OSError:
        print("未找到 Bark Key 文件，跳过推送")
        return False
    if not key:
        return False
    payload = json.dumps(
        {"title": title, "body": body, "group": "联通资费", "level": "active"}
    ).encode()
    req = urllib.request.Request(
        f"https://api.day.app/{key}",
        data=payload,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        resp.read()
    return True


def notify_changes(changes):
    lines = format_changes(changes)
    # 每条 Bark 正文控制在约 1500 字内，超出拆多条
    chunks, cur = [], ""
    for line in lines:
        if len(cur) + len(line) + 2 > 1500 and cur:
            chunks.append(cur)
            cur = ""
        cur += ("\n\n" if cur else "") + line
    if cur:
        chunks.append(cur)
    for i, chunk in enumerate(chunks):
        suffix = f"（{i + 1}/{len(chunks)}）" if len(chunks) > 1 else ""
        bark(f"联通资费有变化 {len(lines)} 项{suffix}", chunk)


def main():
    os.makedirs(STATE_DIR, exist_ok=True)
    try:
        records = fetch_all()
    except Exception as e:
        count = 0
        try:
            count = int(open(FAIL_COUNT).read().strip())
        except (OSError, ValueError):
            pass
        count += 1
        with open(FAIL_COUNT, "w") as f:
            f.write(str(count))
        print(f"抓取失败（连续第 {count} 次）: {e}")
        if count == 3:
            bark("联通资费监测异常", f"连续 3 次抓取失败：{e}")
        return 1
    if os.path.exists(FAIL_COUNT):
        os.remove(FAIL_COUNT)

    if not os.path.exists(SNAPSHOT):
        with open(SNAPSHOT, "w") as f:
            json.dump(records, f, ensure_ascii=False)
        print(f"已建立基准，共 {len(records)} 条")
        bark("联通资费监测已启动", f"深圳＋珠海全部资费基准已建立，共 {len(records)} 条，之后有变化才通知。")
        return 0

    with open(SNAPSHOT) as f:
        old = json.load(f)
    changes = diff(old, records)
    # 先存新快照再通知，避免通知失败导致重复报同一批变化
    tmp = SNAPSHOT + ".tmp"
    with open(tmp, "w") as f:
        json.dump(records, f, ensure_ascii=False)
    os.replace(tmp, SNAPSHOT)
    if changes:
        print(f"发现 {len(changes)} 处变化")
        notify_changes(changes)
    else:
        print(f"无变化，共 {len(records)} 条")
    return 0


if __name__ == "__main__":
    sys.exit(main())
