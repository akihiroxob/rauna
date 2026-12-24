#!/usr/bin/env python3
"""Export linked places, movement edges, and a school-day schedule for simulation."""
import argparse
from collections import deque
import json
from math import dist, isclose
from pathlib import Path

from build_map import TERRAIN

ROOT = Path(__file__).resolve().parent
TOWN_SOURCE = "norasera-map.json"
PLAN_SOURCE = "milna-school.json"
SCHOOL_CALENDAR_SOURCE = "school-calendar.json"
CIVIL_CALENDAR_SOURCE = "../calendar/parameters.json"


def read(name):
    return json.loads((ROOT / name).read_text(encoding="utf-8"))


def minute_of_day(value):
    hour, minute = map(int, value.split(":"))
    return 60 * hour + minute


def point_on_boundary(x, y, axis, rect):
    left, top, width, height = rect
    if axis == "h":
        return left < x < left + width and (isclose(y, top) or isclose(y, top + height))
    return top < y < top + height and (isclose(x, left) or isclose(x, left + width))


def build_network(town, plans):
    places = {
        key: {"name": place["name"], "kind": place["kind"], "town_position_m": place["at"]}
        for key, place in town["places"].items()
    }
    for key, place in town["places"].items():
        if "observation" in place:
            places[key]["observation"] = place["observation"]
    edges = {}
    for key, edge in town["walking_edges"].items():
        origin, destination = edge["from"], edge["to"]
        points = [places[origin]["town_position_m"], *edge["via"], places[destination]["town_position_m"]]
        length = sum(dist(a, b) for a, b in zip(points, points[1:]))
        if not isclose(length, edge["minutes"] * town["map"]["reference_walking_speed_m_per_min"]):
            raise ValueError(f"Town walking geometry disagrees with its duration: {key}")
        edges[key] = {
            "from": origin, "to": destination, "kind": "town_walk",
            "duration_minutes": edge["minutes"], "distance_m": round(length, 3), "points_m": points,
        }

    floors = {}
    for plan in plans["plans"]:
        floor_id = plan["id"]
        parent_key = "home" if floor_id.startswith("home-") else "school"
        parent = plans["town_nodes"][parent_key]
        floors[floor_id] = {"parent_place_id": parent, "name": plan["name"], "size_m": plan["size_m"]}
        regions = {}
        for item in [*plan["rooms"], *plan["context"]]:
            if "place_id" in item:
                key = item["place_id"]
                if key != parent:
                    raise ValueError(f"Wrong town anchor for {floor_id}: {key}")
                places[key]["floor_connection"] = {"floor_id": floor_id, "rect_m": item["rect"]}
            elif "id" in item:
                key = f'{floor_id}/{item["id"]}'
                if key in places:
                    raise ValueError(f"Duplicate place: {key}")
                places[key] = {
                    "name": item["name"], "kind": item["kind"], "floor_id": floor_id,
                    "parent_place_id": parent, "rect_m": item["rect"],
                }
            else:
                continue  # Orientation labels and features on other floors.
            regions[key] = item["rect"]

        for x, y, _, axis in plan["openings"]:
            adjoining = [key for key, rect in regions.items() if point_on_boundary(x, y, axis, rect)]
            if len(adjoining) != 2:
                raise ValueError(f"Door on {floor_id} at {(x, y)} must join two places: {adjoining}")
            origin, destination = adjoining
            key = f"door:{origin}:{destination}"
            if key in edges:
                raise ValueError(f"Duplicate door: {key}")
            edges[key] = {
                "from": origin, "to": destination, "kind": "door",
                "floor_id": floor_id, "door_position_m": [x, y], "duration_minutes": None,
            }

    vertical = [
        ("home", "stairs", "stairs"),
        ("school", "west-stairs", "stairs"),
        ("school", "east-stairs", "stairs"),
        ("school", "lift", "lift"),
    ]
    for building, place, kind in vertical:
        origin, destination = f"{building}-1f/{place}", f"{building}-2f/{place}"
        if origin not in places or destination not in places:
            raise ValueError(f"Unknown vertical connection: {origin} to {destination}")
        edges[f"{building}:{place}"] = {
            "from": origin, "to": destination, "kind": kind, "duration_minutes": None,
        }
    return places, floors, edges


def find_path(edges, origin, destination, *, town_only=False):
    """Return oriented steps. Both directions of each connection are available."""
    pending = deque([(origin, [])])
    seen = {origin}
    while pending:
        node, path = pending.popleft()
        if node == destination:
            return path
        for key, edge in edges.items():
            if town_only and edge["kind"] != "town_walk":
                continue
            if edge["from"] == node:
                neighbor = edge["to"]
            elif edge["to"] == node:
                neighbor = edge["from"]
            else:
                continue
            if neighbor not in seen:
                seen.add(neighbor)
                pending.append((neighbor, [*path, {"edge_id": key, "from": node, "to": neighbor}]))
    raise ValueError(f"No movement path: {origin} to {destination}")


def linked_events(items, places, edges):
    events = []
    previous = None
    for item, minute in items:
        if item["place_id"] not in places:
            raise ValueError(f"Unknown event place: {item['place_id']}")
        event = {
            "id": item["id"], "minute_of_day": minute,
            "place_id": item["place_id"], "activity": item["activity"],
        }
        if previous:
            if event["minute_of_day"] <= previous["minute_of_day"]:
                raise ValueError("School-day events must be in chronological order")
            path = find_path(edges, previous["place_id"], event["place_id"])
            if path:
                event["path_from_previous"] = path
        events.append(event)
        previous = event
    return events


def build_schedule(plans, places, edges):
    school_events = [*plans["morning"], *plans["after_lunch"]]
    events = linked_events(((item, minute_of_day(item["at"])) for item in school_events), places, edges)
    by_id = {event["id"]: event for event in events}
    commute = by_id["arrive-at-gate"]
    commute_time = sum(edges[step["edge_id"]]["duration_minutes"] for step in commute["path_from_previous"])
    if commute["minute_of_day"] - by_id["leave-home"]["minute_of_day"] != commute_time:
        raise ValueError("Morning commute disagrees with the town walking graph")
    scheduled_morning_moves = [
        {"from_event_id": "leave-home", "to_event_id": "arrive-at-gate", "kind": "town_walk"},
        {"from_event_id": "arrive-at-gate", "to_event_id": "arrive-in-class", "kind": "school_entry"},
    ]

    afternoon = plans["afternoon"]
    release = minute_of_day(afternoon["class_end"])
    if release <= events[-1]["minute_of_day"]:
        raise ValueError("Class ends before the last scheduled event")
    if events[-1]["place_id"] != afternoon["class_end_place_id"]:
        raise ValueError("Last school event must lead into the dismissal route")
    school = plans["town_nodes"]["school"]
    home = plans["town_nodes"]["home"]
    gate = release + afternoon["school_exit_minutes"]
    dismissal_path = find_path(edges, afternoon["class_end_place_id"], school)
    scenarios = {}
    for alternative in afternoon["routes"]:
        stops = [plans["town_nodes"][stop] for stop in alternative["stops"]]
        if stops[0] != school or stops[-1] != home:
            raise ValueError(f"Invalid after-school endpoints: {alternative['id']}")
        steps = [{
            "kind": "move", "start_minute": release, "end_minute": gate,
            "from": afternoon["class_end_place_id"], "to": school, "path": dismissal_path,
        }]
        elapsed = gate
        for origin, destination in zip(stops, stops[1:]):
            path = find_path(edges, origin, destination, town_only=True)
            arrival = elapsed + sum(edges[step["edge_id"]]["duration_minutes"] for step in path)
            steps.append({
                "kind": "move", "start_minute": elapsed, "end_minute": arrival,
                "from": origin, "to": destination, "path": path,
            })
            elapsed = arrival
            if destination != stops[-1]:
                elapsed += alternative["stay_minutes"]
                steps.append({
                    "kind": "stay", "place_id": destination, "start_minute": arrival, "end_minute": elapsed,
                })
        evening = plans["home_evening"]
        home_items = [
            *((item, elapsed + item["offset_minutes"]) for item in evening["after_arrival"]),
            *((item, minute_of_day(item["at"])) for item in evening["fixed"]),
        ]
        home_events = linked_events(home_items, places, edges)
        if home_events[0]["place_id"] != home or home_events[0]["minute_of_day"] != elapsed:
            raise ValueError("Evening must start at the selected route's home arrival")
        scenarios[alternative["id"]] = {
            "name": alternative["name"], "steps": steps, "home_arrival_minute": elapsed,
            "after_arrival_path": find_path(edges, home, "home-2f/milna"),
            "home_events": home_events,
        }

    return {
        "applies_on": "school_day", "clock": "norasera_local", "time_unit": "minute_of_day",
        "events": events, "scheduled_morning_moves": scheduled_morning_moves,
        "afternoon_options": scenarios,
    }


def build_field_notebook(notebook, events, indices, places):
    review = events[indices[notebook["review_event_id"]]]
    entries = []
    seen = set()
    for entry in notebook["entries"]:
        index = indices[entry["observation_event_id"]]
        observation = events[index]
        recorded = minute_of_day(entry["at"])
        if (
            entry["id"] in seen
            or "observation" not in places[observation["place_id"]]
            or index + 1 >= len(events)
            or not observation["minute_of_day"] <= recorded < events[index + 1]["minute_of_day"]
            or recorded >= review["minute_of_day"]
            or (entries and recorded <= entries[-1]["minute_of_day"])
        ):
            raise ValueError(f"Invalid notebook record: {entry['id']}")
        seen.add(entry["id"])
        entries.append({
            "id": entry["id"], "observation_event_id": observation["id"],
            "place_id": observation["place_id"], "minute_of_day": recorded,
            "title": entry["title"], "text": entry["text"], "tell_rin": entry["tell_rin"],
        })
    return {"review_event_id": review["id"], "share_with": notebook["share_with"], "entries": entries}


def build_holiday(plans, places, edges, *, at_home=False):
    holiday = plans["holiday"]
    schedule = holiday["at_home"] if at_home else holiday
    evening = {event["id"]: event for event in plans["home_evening"]["fixed"]}
    items = [*schedule["events"], *(evening[key] for key in holiday["shared_evening_event_ids"])]
    events = linked_events(((item, minute_of_day(item["at"])) for item in items), places, edges)
    indices = {event["id"]: index for index, event in enumerate(events)}
    moves = schedule.get("scheduled_moves", [])
    for move in moves:
        start, end = (indices[move[key]] for key in ("from_event_id", "to_event_id"))
        if end != start + 1:
            raise ValueError("Scheduled holiday walk must connect consecutive events")
        path = events[end]["path_from_previous"]
        durations = [edges[step["edge_id"]]["duration_minutes"] for step in path]
        if any(duration is None for duration in durations) or sum(durations) != events[end]["minute_of_day"] - events[start]["minute_of_day"]:
            raise ValueError("Scheduled holiday walk disagrees with the town map")
    routine = {
        "applies_on": "rest_day", "clock": "norasera_local", "time_unit": "minute_of_day",
        "events": events, "scheduled_moves": moves,
    }
    if "field_notebook" in schedule:
        routine["field_notebook"] = build_field_notebook(schedule["field_notebook"], events, indices, places)
    return routine


def build_calendar():
    civil = read(CIVIL_CALENDAR_SOURCE)
    calendar = civil["civil_calendar_candidate"]
    week = civil["civil_week"]
    school = read(SCHOOL_CALENDAR_SOURCE)
    if school["start_date"]["weekday_id"] not in calendar["weekday_names"]:
        raise ValueError("The simulation anchor must use an existing weekday")
    if calendar["leap_rule"] != "divisible_by_4_except_100_unless_400":
        raise ValueError("The player needs support for the revised leap-year rule")
    weekday_labels = {
        "Dinahoro": "ディナホロ", "Dinamaku": "ディナマク", "Dinamira": "ディナミラ",
        "Dinasera": "ディナセラ", "Dinatowa": "ディナトワ",
        "Dinalowa": "ディナロワ", "Dinalopi": "ディナロピ",
    }
    return {
        "civil": {
            key: calendar[key] for key in (
                "era_name_ja", "regular_month_count", "regular_month_days",
                "common_year_end_days", "leap_year_end_days", "leap_rule", "year_end_custom",
            )
        },
        "civil_time": civil["civil_time"],
        "weekdays": [
            {"id": key, "name_ja": weekday_labels[key],
             "kind": "weekday" if index < week["standard_work_or_school_days"] else "weekend"}
            for index, key in enumerate(calendar["weekday_names"])
        ],
        # Schools close on public holidays, so the player and the shared plan
        # treat each holiday as a short break.
        "school": {**school, "breaks": [*school["breaks"], *(
            {key: holiday[key] for key in ("id", "name", "from", "through")}
            for holiday in school["public_holidays"]
        )]},
    }


def build():
    town, plans = read(TOWN_SOURCE), read(PLAN_SOURCE)
    places, floors, edges = build_network(town, plans)
    calendar = build_calendar()
    routines = {
        "milna_school_day": build_schedule(plans, places, edges),
        "milna_rest_day": build_holiday(plans, places, edges),
        "milna_home_rest_day": build_holiday(plans, places, edges, at_home=True),
    }
    school = calendar["school"]
    rules = school["routine_selection"]
    routes = routines[school["day_routines"]["school_day"]]["afternoon_options"]
    if set(rules["school_routes_by_weekday"]) != {day["id"] for day in calendar["weekdays"] if day["kind"] == "weekday"}:
        raise ValueError("Every school weekday needs an after-school route")
    for key, options in (
        ("school_routes_by_weekday", routes), ("school_route_on_rain", routes),
        ("rest_routines_by_weekday", routines), ("rest_routine_on_rain", routines),
    ):
        if not set(rules[key].values()) <= options.keys():
            raise ValueError(f"Unknown route or routine in {key}")
    continuity = plans["continuity"]
    for rule in continuity["follow_ups"]:
        if rule["project_id"] not in continuity["projects"] or rule["days_after_completion"] < 1:
            raise ValueError(f"Invalid completion follow-up: {rule['id']}")
        for routine in routines.values():
            schedules = [option["home_events"] for option in routine["afternoon_options"].values()] if "afternoon_options" in routine else [routine["events"]]
            for events in schedules:
                if not any(event["id"] == rule["at_event_id"] and event["place_id"] == rule["place_id"] for event in events[:-1]):
                    raise ValueError(f"Missing event or place for follow-up: {rule['id']}")
    for routine_id, sessions in continuity["work_sessions"].items():
        routine = routines[routine_id]
        schedules = [option["home_events"] for option in routine["afternoon_options"].values()] if "afternoon_options" in routine else [routine["events"]]
        for event_id, session in sessions.items():
            if session["project_id"] not in continuity["projects"]:
                raise ValueError(f"Unknown craft project for {event_id}")
            if any(not any(event["id"] == event_id and event["place_id"] == "home-1f/workshop" for event in events[:-1]) for events in schedules):
                raise ValueError(f"Craft session needs a workshop event and an end time: {event_id}")
    return {
        "schema_version": 1,
        "status": "design_proposal",
        "sources": [TOWN_SOURCE, PLAN_SOURCE, SCHOOL_CALENDAR_SOURCE, CIVIL_CALENDAR_SOURCE],
        "calendar": calendar,
        "continuity": continuity,
        "town_id": town["regional_node"],
        "town_map": town["map"],
        "floors": floors,
        "places": places,
        "movement": {"bidirectional": True, "edges": edges},
        "regional_access": {
            "passenger_place_id": town["fia_arrival"]["passenger_stop"],
            "freight_place_id": town["fia_arrival"]["freight_stop"],
            "rail_route_id": town["regional_links"]["rail"]["route"],
            "road_route_id": town["regional_links"]["road"]["route"],
        },
        "routines": routines,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    data = build()
    template = (ROOT / "simulation-player.template.html").read_text(encoding="utf-8")
    history_script = (ROOT / "simulation-history.js").read_text(encoding="utf-8")
    embedded = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    outputs = {
        "simulation.json": json.dumps(data, ensure_ascii=False, indent=2) + "\n",
        "simulation-player.html": template.replace("@@TOWN_TERRAIN@@", TERRAIN)
        .replace("@@SIMULATION_DATA@@", embedded).replace("@@HISTORY_SCRIPT@@", history_script),
    }
    for name, content in outputs.items():
        output = ROOT / name
        if args.check:
            if output.read_text(encoding="utf-8") != content:
                raise SystemExit(f"{name} is stale")
        else:
            output.write_text(content, encoding="utf-8")
    print("Simulation JSON and player verified" if args.check else "Wrote simulation.json and simulation-player.html")
