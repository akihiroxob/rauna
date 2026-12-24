#!/usr/bin/env python3
"""Build the home and school floor plans and calculate examples from the town routes."""
import argparse
from collections import deque
from html import escape
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = json.loads((ROOT / "milna-school.json").read_text(encoding="utf-8"))
TOWN = json.loads((ROOT / "norasera-map.json").read_text(encoding="utf-8"))


def clock_minutes(value):
    hour, minute = map(int, value.split(":"))
    return hour * 60 + minute


def display_time(minutes):
    return f"{minutes // 60}:{minutes % 60:02d}"


def walking_minutes(origin, destination):
    """Use the town map's bidirectional walking paths."""
    start = DATA["town_nodes"][origin]
    end = DATA["town_nodes"][destination]
    neighbors = {node: [] for node in TOWN["places"]}
    for edge in TOWN["walking_edges"].values():
        origin, destination = edge["from"], edge["to"]
        neighbors[origin].append((destination, edge["minutes"]))
        neighbors[destination].append((origin, edge["minutes"]))
    # The school-day stops are connected by a single path in the town center.
    pending = deque([(start, 0)])
    seen = {start}
    while pending:
        node, elapsed = pending.popleft()
        if node == end:
            return elapsed
        for neighbor, length in neighbors[node]:
            if neighbor not in seen:
                seen.add(neighbor)
                pending.append((neighbor, elapsed + length))
    raise ValueError(f"No town walking path: {start} to {end}")


def rect(mark, css, font_size):
    x, y, w, h = mark["rect"]
    if min(w, h) <= 0:
        raise ValueError(f"Invalid plan element: {mark['name']}")
    lx, ly = mark.get("label", (x + w / 2, y + h / 2))
    title = escape(mark["name"])
    font_size = min(font_size, w / (1.12 * len(mark["name"])))
    return (
        f'<g><title>{title}</title><rect class="{css}" x="{x}" y="{y}" width="{w}" height="{h}"/>'
        f'<text x="{lx:g}" y="{ly:g}" font-size="{font_size:g}">{title}</text></g>'
    )


def floor_plan(plan):
    key = escape(plan["id"])
    title = escape(plan["name"])
    width, depth = plan["size_m"]
    xmin, ymin, canvas_width, canvas_height = plan["view_box"]
    size = 0.33 if width < 20 else 1.4
    context = "".join(rect(item, "context " + item["kind"], size) for item in plan["context"])
    rooms = "".join(rect(item, "room " + item["kind"], size) for item in plan["rooms"])
    furniture = "".join(
        f'<rect class="furniture" x="{x}" y="{y}" width="{w}" height="{h}"><title>{escape(item["name"])}</title></rect>'
        for item in plan["furniture"] for x, y, w, h in [item["rect"]]
    )
    doors = []
    for x, y, length, axis in plan["openings"]:
        dx, dy = (length / 2, 0) if axis == "h" else (0, length / 2)
        doors.append(f'<path class="opening" d="M{x-dx} {y-dy}L{x+dx} {y+dy}"/>')
    flows = []
    for kind, paths in plan["flows"].items():
        for path in paths:
            points = " ".join(f"{x},{y}" for x, y in path)
            flows.append(f'<polyline class="flow {kind}" points="{points}" marker-end="url(#{key}-{kind})"/>')
    arrows = "".join(
        f'<marker id="{key}-{kind}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="4.5" markerHeight="4.5" orient="auto"><path d="M0 0L10 5L0 10Z" fill="{color}"/></marker>'
        for kind, color in (("morning", "#99531f"), ("return", "#24657c"), ("lunch", "#665481"))
    )
    scale_x, scale_y = xmin + size, ymin + canvas_height - size / 2
    scale = plan["scale_m"]
    return f"""
<figure id="{key}">
<figcaption><strong>{title}</strong><span>{width} × {depth} m</span></figcaption>
<svg viewBox="{xmin} {ymin} {canvas_width} {canvas_height}" role="img" aria-label="{title}の間取り">
<defs>{arrows}</defs>
{context}{rooms}{furniture}{"".join(doors)}{"".join(flows)}
<path class="scale" d="M{scale_x:g} {scale_y:g}h{scale}"/>
<text x="{scale_x+scale+size*1.1:g}" y="{scale_y:g}" font-size="{size*0.76:g}">{scale} m</text>
</svg>
</figure>"""


def afternoon_table():
    schedule = DATA["afternoon"]
    release = clock_minutes(schedule["class_end"])
    gate = release + schedule["school_exit_minutes"]
    rows = []
    for route in schedule["routes"]:
        stops = route["stops"]
        out = walking_minutes(stops[0], stops[1])
        there = gate + out
        stop_summary = "—"
        if len(stops) == 3:
            place = TOWN["places"][DATA["town_nodes"][stops[1]]]["name"]
            leave = there + route["stay_minutes"]
            stop_summary = f"{display_time(there)}〜{display_time(leave)} {escape(place)}"
            there = leave + walking_minutes(stops[1], stops[2])
        rows.append(f'<tr><th scope="row">{escape(route["name"])}</th><td>{display_time(gate)}</td><td>{stop_summary}</td><td>{display_time(there)}</td></tr>')
    return display_time(release), display_time(gate), "".join(rows)


STYLE = """
:root{color-scheme:light;font:16px/1.65 system-ui,sans-serif;background:#f2f0e6;color:#23382f}
*{box-sizing:border-box}body{margin:0}header,main{max-width:1320px;margin:auto;padding-inline:clamp(18px,4vw,56px)}
header{padding-top:26px;padding-bottom:24px}nav{display:flex;gap:.5rem 1.4rem;flex-wrap:wrap;font-size:.89rem}
a{color:#245b50;text-underline-offset:.18em}h1,h2,h3,p{margin:0 0 .65em}h1{font-size:clamp(2rem,4.2vw,3.4rem);line-height:1.16;margin-top:.62em;letter-spacing:.025em}
h2{font-size:1.45rem}h3{font-size:1rem}section{margin-bottom:32px}
.intro{max-width:77ch;color:#4b6255}.key{display:flex;gap:.5rem 1.4rem;flex-wrap:wrap;margin:.85rem 0 1.1rem;font-size:.9rem}
.key span::before{content:"";display:inline-block;width:18px;vertical-align:middle;border-top:3px solid;margin-right:.42rem}
.key .morning::before{color:#99531f}.key .return::before{color:#24657c;border-top-style:dashed}.key .lunch::before{color:#665481}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
figure{margin:0;background:#fffdf3;border:1px solid #c7c9b7;border-radius:12px;overflow:hidden}
figcaption{display:flex;align-items:baseline;justify-content:space-between;gap:8px;padding:12px 16px;border-bottom:1px solid #d8dbcc}
figcaption span{font-size:.84rem;color:#4b6255;white-space:nowrap}
svg{display:block;width:100%;height:auto;background:#faf8ed}
svg text{text-anchor:middle;dominant-baseline:central;fill:#293d35;font-family:system-ui,sans-serif;font-weight:650;paint-order:stroke;stroke:#faf8ed;stroke-width:1.6px;stroke-linejoin:round;vector-effect:non-scaling-stroke}
.room,.context,.furniture,.opening,.scale,.flow{vector-effect:non-scaling-stroke}
.room{stroke:#505c50;stroke-width:1.5}.shared{fill:#f1dec1}.private{fill:#e6ebd9}.hall{fill:#faf4df}.staff{fill:#e4dcd3}.service{fill:#dce7e7}
.outdoors{fill:#dce7ce}.outside{fill:#e8e4d6}.context{stroke:#a5ac96;stroke-width:.75;stroke-dasharray:3 3}
.furniture{fill:#a58c71;fill-opacity:.21;stroke:#8b7964;stroke-width:.75}.opening{stroke:#fffaf0;stroke-width:3.3}
.flow{fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.flow.morning{stroke:#99531f}.flow.return{stroke:#24657c;stroke-dasharray:4 3}.flow.lunch{stroke:#665481}
.scale{stroke:#465449;stroke-width:1.8}.notes{margin-top:10px;max-width:88ch}
.schedule{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px}
.schedule article{min-width:0;border:1px solid #c7c9b7;border-radius:12px;background:#fffdf3;padding:16px}
.timeline{list-style:none;margin:0;padding:0}.timeline li{display:grid;grid-template-columns:3.3rem 1fr;gap:.5rem;margin:.38rem 0}
time,td:last-child{font-variant-numeric:tabular-nums;font-weight:650}
.table-wrap{overflow:auto}table{width:100%;min-width:400px;border-collapse:collapse;font-size:.9rem;text-align:left}
th,td{padding:.45rem .4rem;border-top:1px solid #e3dfd1}thead{background:#eef0e4}footer{font-size:.85rem;color:#4b6255;padding-bottom:1.5rem}
@media(max-width:800px){.grid,.schedule{grid-template-columns:1fr}figcaption{padding-inline:12px}}
"""


def build():
    morning = DATA["morning"]
    home_to_school = walking_minutes("home", "school")
    if clock_minutes(morning[6]["at"]) - clock_minutes(morning[5]["at"]) != home_to_school:
        raise ValueError("Morning commute disagrees with the town map")
    morning_items = "".join(f'<li><time>{display_time(clock_minutes(step["at"]))}</time><span>{escape(step["activity"])}</span></li>' for step in morning)
    school_items = "".join(f'<li><time>{display_time(clock_minutes(step["at"]))}</time><span>{escape(step["activity"])}</span></li>' for step in DATA["after_lunch"])
    home = DATA["home_evening"]
    home_items = "".join(f'<li><time>＋{step["offset_minutes"]}分</time><span>{escape(step["activity"])}</span></li>' for step in home["after_arrival"])
    evening_items = "".join(f'<li><time>{display_time(clock_minutes(step["at"]))}</time><span>{escape(step["activity"])}</span></li>' for step in home["fixed"])
    plans = [floor_plan(plan) for plan in DATA["plans"]]
    release, gate, rows = afternoon_table()
    return f"""<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>ミルナの家とノラセラ初等学校 | ラウナ</title><style>{STYLE}</style></head>
<body><header>
<nav aria-label="関連資料"><a href="index.html">ミルナとノラセラの暮らし</a><a href="norasera-map.html#place-milna-home">市街地図で自宅と校門を見る</a><a href="#school-day">生活動線へ</a></nav>
<h1>ミルナの家とノラセラ初等学校</h1>
<p class="intro">間取りと学校のある日の生活動線。寸法は設計案です。登校時の徒歩8分は、自宅の玄関から学校の西門までです。</p>
<div class="key" aria-label="動線の凡例"><span class="morning">朝の支度・登校</span><span class="return">下校・帰宅</span><span class="lunch">昼食</span></div>
</header><main>
<section id="milna-home"><h2>ミルナの家</h2><div class="grid">{"".join(plans[:2])}</div>
<p class="notes">南の通りから玄関に入り、靴と鞄を置く。玄関脇の階段で2階へ。1階の居間と台所・食堂、2階のミルナの部屋は北の庭に面する。工作室は玄関と同じ通り側にあり、廊下から入る。</p></section>
<section id="norasera-school"><h2>ノラセラ初等学校</h2><div class="grid">{"".join(plans[2:])}</div>
<p class="notes">北西の住宅街から西門に入り、昇降口で靴を替える。1階に1〜3年、2階に4〜6年の教室がある。ミルナは自分の学年の教室に通い、2460年度は1階の2年教室。昼は1階の食堂へ行く。体育館は1階の渡り廊下でつながり、2階には学習室、理科・エラ科学、工作・音楽の部屋もある。学校図書室は校内にあり、寄り道先の図書館は中央広場の先にある。</p></section>
<section id="school-day"><h2>学校のある日の生活動線</h2><div class="schedule">
<article><h3>起床から昼食まで</h3><ol class="timeline">{morning_items}</ol></article>
<article><h3>昼食後の学校生活</h3><ol class="timeline">{school_items}</ol></article>
<article><h3>放課後の3つの帰り方</h3><p>{release}に授業を終える。鞄を持ち、昇降口で靴を替え、{gate}に西門を出る。</p>
<div class="table-wrap"><table><thead><tr><th>帰り方</th><th>校門</th><th>寄り道</th><th>自宅</th></tr></thead><tbody>{rows}</tbody></table></div>
<p>寄り道の滞在時間は例。帰宅してから自由時間までの予定は、その日の帰宅時刻から数える。</p>
<ol class="timeline">{home_items}</ol></article>
<article><h3>夕食の支度から就寝まで</h3><ol class="timeline">{evening_items}</ol></article>
</div></section>
<footer><a href="milna-school.json">間取りと日課の編集データ</a></footer>
</main></body></html>
"""


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    output = ROOT / "milna-school.html"
    html = build()
    if args.check:
        if output.read_text(encoding="utf-8") != html:
            raise SystemExit("Milna's home and school page is stale")
        print("Floor plans and daily route times verified")
    else:
        output.write_text(html, encoding="utf-8")
        print("Wrote milna-school.html")
