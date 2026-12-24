"""Generate Milna's shared daily plan and the firmware's room schedule from the world settings."""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = "worldbuilding/daily-life/simulation.json"
PLAN = ROOT / "assets" / "schedule" / "milna-plan.json"
ROOM_TABLE = ROOT / "assets" / "room" / "schedule.rs"
ROOM = "home-2f/milna"
# 世界設定の日課は2460年度の2年教室で書いてある。共有の予定表では、その年度の
# ミルナの学年の教室を表す名前に置き換え、Worker が日付から実際の教室を選ぶ。
EXAMPLE_CLASSROOM = "school-1f/grade-2"
CLASSROOM = "school/classroom"
CLASSROOM_NAME = "教室"
# 日課の文と、そのあとに着ている服。
WEAR = {
    "パジャマに着替え": "pajamas",
    "制服に着替え": "uniform",
    "部屋着に着替え": "home",
    # 休日の朝の支度。
    "身支度": "casual",
}
# 部屋にいる予定と、その間の過ごし方。書いていない予定は Free。
PASTIMES = {
    "homework": "Studying",
    "read-morning": "Reading",
    "read-afternoon": "Afternoon",
    "bedtime-reading": "Reading",
}


def way_home(option, places, floors):
    """下校の移動と寄り道を、予定と同じ形にする。"""
    for step in option["steps"]:
        if step["kind"] == "move":
            start, end = step["from"], step["to"]
            floor = floors.get(start.split("/")[0], {})
            leaving = floor.get("parent_place_id") == end
            name = places[start]["name"]
            yield {
                "id": "way-home",
                "minute_of_day": step["start_minute"],
                "place_id": start,
                "to": end,
                "activity": f"{name}を出る。" if leaving else f"{name}から{places[end]['name']}へ向かう。",
            }
        else:
            yield {
                "id": "stop-by",
                "minute_of_day": step["start_minute"],
                "place_id": step["place_id"],
                "activity": f"{places[step['place_id']]['name']}に寄る。",
            }


def day_plan(events):
    """0時から始まる1日分の予定。各予定は次の予定の開始まで続く。"""
    events = sorted(events, key=lambda event: event["minute_of_day"])
    if events[-1]["id"] != "bedtime":
        raise SystemExit("Milna's day does not end with going to bed")
    wear = "pajamas"
    plan = []
    for event in [{**events[-1], "minute_of_day": 0}, *events]:
        wear = next((name for text, name in WEAR.items() if text in event["activity"]), wear)
        plan.append({
            "start": event["minute_of_day"],
            "id": event["id"],
            "place": classroom(event["place_id"]),
            **({"to": classroom(event["to"])} if "to" in event else {}),
            "wear": wear,
            "activity": event["activity"],
        })
    if wear != "pajamas":
        raise SystemExit("Milna goes to bed without changing into her pajamas")
    starts = [event["start"] for event in plan]
    if any(a >= b for a, b in zip(starts, starts[1:])):
        raise SystemExit("Two plans start at the same time")
    return plan


def classroom(value):
    return CLASSROOM if value == EXAMPLE_CLASSROOM else value


def build_plan():
    data = json.loads((ROOT / SOURCE).read_text())
    places = {**data["places"], EXAMPLE_CLASSROOM: {**data["places"][EXAMPLE_CLASSROOM], "name": CLASSROOM_NAME}}
    school = data["calendar"]["school"]
    selection = school["routine_selection"]
    routines = data["routines"]
    school_id = school["day_routines"]["school_day"]
    break_id = school["day_routines"]["school_break"]
    days, weekdays = {}, []
    for weekday in (day["id"] for day in data["calendar"]["weekdays"]):
        route = selection["school_routes_by_weekday"].get(weekday)
        if route is None:
            key = selection["rest_routines_by_weekday"][weekday]
            events = routines[key]["events"]
        else:
            key = f"{school_id}:{route}"
            option = routines[school_id]["afternoon_options"][route]
            events = [
                *routines[school_id]["events"],
                *way_home(option, places, data["floors"]),
                *option["home_events"],
            ]
        weekdays.append(key)
        days.setdefault(key, day_plan(events))
    days.setdefault(break_id, day_plan(routines[break_id]["events"]))
    used = {event[key] for day in days.values() for event in day for key in ("place", "to") if key in event}
    return {
        "version": 1,
        "source": SOURCE,
        "weather": selection["default_weather"],
        "weekdays": weekdays,
        "schoolBreak": break_id,
        "breaks": [
            {"id": period["id"], "from": period["from"], "through": period["through"]}
            for period in school["breaks"]
        ],
        "holidays": [
            {"id": holiday["id"], "name": holiday["name"], "from": holiday["from"], "through": holiday["through"]}
            for holiday in school["public_holidays"]
        ],
        "places": {place: places[EXAMPLE_CLASSROOM if place == CLASSROOM else place]["name"] for place in sorted(used)},
        "days": days,
    }


def write_plan(plan):
    # 予定の差分を読めるように、予定を1行ずつ書く。
    line = lambda value: json.dumps(value, ensure_ascii=False)
    days = ",\n".join(
        f"    {line(key)}: [\n" + ",\n".join(f"      {line(event)}" for event in day) + "\n    ]"
        for key, day in plan["days"].items()
    )
    fields = [f"  {line(key)}: {line(value)}" for key, value in plan.items() if key != "days"]
    text = "{\n" + ",\n".join([*fields, f'  "days": {{\n{days}\n  }}']) + "\n}\n"
    assert json.loads(text) == plan
    PLAN.parent.mkdir(parents=True, exist_ok=True)
    PLAN.write_text(text)


def room_table(day):
    table = []
    for event in day:
        if event["id"] == "bedtime":
            state = "Sleeping"
        elif event["place"] == ROOM:
            state = "Present"
        else:
            state = "Empty"
        pastime = PASTIMES.get(event["id"], "Free") if state == "Present" else "Free"
        row = (state, event["wear"].capitalize(), pastime)
        if not table or row != table[-1][1:]:
            table.append((event["start"], *row))
    return table


def write_room_table(plan):
    def month_day(value):
        return value["month"] * 100 + value["day"]

    breaks = [(month_day(period["from"]), month_day(period["through"])) for period in plan["breaks"]]
    with ROOM_TABLE.open("w") as out:
        out.write("// Generated by tools/build_schedule.py.\n")
        out.write("use super::{\n    Clothes::{self, Casual, Home, Pajamas, Uniform},\n")
        out.write("    Occupancy::{self, Empty, Present, Sleeping},\n")
        out.write("    Pastime::{self, Afternoon, Free, Reading, Studying},\n};\n\n")
        out.write(f"pub(super) const VACATIONS: &[(u32, u32)] = &{breaks};\n\n")
        out.write("pub(super) const SCHEDULES: [&[(u16, Occupancy, Clothes, Pastime)]; 8] = [\n")
        for key in [*plan["weekdays"], plan["schoolBreak"]]:
            out.write("    &[\n")
            for row in room_table(plan["days"][key]):
                out.write(f"        ({', '.join(map(str, row))}),\n")
            out.write("    ],\n")
        out.write("];\n")


if __name__ == "__main__":
    plan = build_plan()
    write_plan(plan)
    write_room_table(plan)
