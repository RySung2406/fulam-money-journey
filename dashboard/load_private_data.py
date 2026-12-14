"""Turn the team's raw exports into SQL for the private dashboard tables.

Input files go in dashboard/private/ (git-ignored, never committed):

  pre.csv       Microsoft Forms export of the pre-survey   (Responses > Open in Excel > save as CSV)
  post.csv      Microsoft Forms export of the post-survey
  booth.csv     booth-marks CSV from the booth station (cumulative export is fine)
  manual.json   optional: team emails, excluded UIDs and emails, targets, milestones, WhatsApp / IG counts

Output: dashboard/private/load.sql. Paste it into the Supabase SQL editor
(or run it with psql). It upserts, so running it again after a newer export is safe.

What is dropped on purpose: names, emails, phone numbers and the Forms
"Email"/"Name" columns. The HKU UID is kept because pairing pre- and
post-surveys needs it; it stays inside the dashboard_private schema.

Usage:  python3 dashboard/load_private_data.py
"""

import csv
import json
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

PRIVATE = Path(__file__).resolve().parent / "private"
HKT = timezone(timedelta(hours=8))

# Column positions in the Forms exports. If the form changes, update these.
PRE = dict(id=0, done=2, is_hku=6, uid=7, edu=10, behaviour=[11, 12, 13], attitude=[14, 15, 16],
           knowledge=[17, 18, 19, 20], invest=21, products=22, channels=23, interest=25)
POST = dict(id=0, done=2, uid=5, behaviour=[7, 8, 9], attitude=[10, 11, 12],
            knowledge=[13, 14, 15, 16], outcomes=[17, 18, 19, 20], satisfaction=21, feedback=22)


def sql(value):
    """Render a Python value as a SQL literal."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, list):
        if all(isinstance(v, int) for v in value):
            return "array[" + ",".join(map(str, value)) + "]::smallint[]"
        return "array[" + ",".join(sql(v) for v in value) + "]::text[]"
    return "'" + str(value).replace("'", "''") + "'"


def clean(text):
    # Forms pads options with non-breaking and zero-width characters.
    return re.sub(r"[ ​-‏]", " ", text or "").strip()


CJK = "\u3000-\u9fff\uff00-\uffef"
# Early responses used Chinese-only options; map them to the bilingual labels used later.
CHINESE_ONLY = {"否": "No", "是": "Yes", "有": "Yes", "沒有經驗": "No experience",
                "朋友／家人": "Friends / Family", "投資交易應用程式": "Investment trading apps"}


def english(option):
    """Keep the English half of a bilingual option: '1–3年 1–3 years' -> '1–3 years'."""
    option = clean(option)
    match = re.search(f"[{CJK}]([^{CJK}]+)$", option)
    if match and re.search("[A-Za-z]", match.group(1)):
        return match.group(1).strip(" /")
    return CHINESE_ONLY.get(option, option)


def uid(text):
    digits = re.sub(r"\D", "", text or "")
    return digits if re.fullmatch(r"30\d{8}", digits) else None


def when(text):
    return datetime.strptime(clean(text), "%m/%d/%Y %H:%M").replace(tzinfo=HKT).isoformat()


def scores(row, columns):
    values = [int(clean(row[c])) for c in columns if clean(row[c]).isdigit()]
    return values if len(values) == len(columns) else None


def multi(text):
    return [english(part) for part in clean(text).split(";") if clean(part)]


def rows(name):
    path = PRIVATE / name
    if not path.exists():
        print(f"skip {name}: not found", file=sys.stderr)
        return []
    with path.open(encoding="utf-8-sig", newline="") as handle:
        return list(csv.reader(handle))[1:]


def survey_sql():
    out = []
    for row in rows("pre.csv"):
        c = PRE
        out.append(dict(wave="pre", response_id=int(row[c["id"]]), submitted_at=when(row[c["done"]]),
                        uid=uid(row[c["uid"]]), is_hku=not clean(row[c["is_hku"]]).startswith("否"),
                        behaviour=scores(row, c["behaviour"]), attitude=scores(row, c["attitude"]),
                        knowledge=scores(row, c["knowledge"]), formal_education=english(row[c["edu"]]),
                        invest_experience=english(row[c["invest"]]), products=multi(row[c["products"]]),
                        channels=multi(row[c["channels"]]), interest=english(row[c["interest"]])))
    for row in rows("post.csv"):
        c = POST
        sat = clean(row[c["satisfaction"]])
        out.append(dict(wave="post", response_id=int(row[c["id"]]), submitted_at=when(row[c["done"]]),
                        uid=uid(row[c["uid"]]), behaviour=scores(row, c["behaviour"]),
                        attitude=scores(row, c["attitude"]), knowledge=scores(row, c["knowledge"]),
                        outcomes=scores(row, c["outcomes"]), satisfaction=int(sat) if sat.isdigit() else None,
                        feedback=clean(row[c["feedback"]]) or None))
    complete = [r for r in out if r["behaviour"] and r["attitude"] and r["knowledge"]]
    if not complete:
        return []
    cols = list(dict.fromkeys(k for r in complete for k in r))
    values = ",\n".join("(" + ",".join(sql(r.get(k)) for k in cols) + ")" for r in complete)
    updates = ", ".join(f"{k} = excluded.{k}" for k in cols if k not in ("wave", "response_id"))
    print(f"surveys: {sum(r['wave'] == 'pre' for r in complete)} pre, {sum(r['wave'] == 'post' for r in complete)} post", file=sys.stderr)
    return [f"insert into dashboard_private.survey_responses ({', '.join(cols)}) values\n{values}\n"
            f"on conflict (wave, response_id) do update set {updates};"]


def booth_sql():
    games = []
    for row in rows("booth.csv"):
        player = uid(row[0])
        if player and clean(row[4]).lower() == "confirmed":
            games.append(f"({sql(row[5])}::uuid, {sql(player)}, {sql(clean(row[1]))}, "
                         f"{int(row[2]) if clean(row[2]).isdigit() else 'null'}, {sql(row[3])}::timestamptz)")
    print(f"booth: {len(games)} confirmed games", file=sys.stderr)
    if not games:
        return []
    return ["insert into dashboard_private.booth_games (attempt_id, uid, game, score, finished_at) values\n"
            + ",\n".join(games) + "\non conflict (attempt_id) do nothing;"]


def manual_sql():
    path = PRIVATE / "manual.json"
    if not path.exists():
        return []
    data = json.loads(path.read_text(encoding="utf-8"))
    out = []
    for email in data.get("team_emails", []):
        out.append(f"insert into dashboard_private.team_members values ({sql(email.lower())}) on conflict do nothing;")
    for item in data.get("excluded_uids", []):
        out.append(f"insert into dashboard_private.excluded_uids values ({sql(item['uid'])}, {sql(item.get('reason', 'staff'))}) "
                   "on conflict (uid) do update set reason = excluded.reason;")
    for item in data.get("excluded_emails", []):
        out.append(f"insert into dashboard_private.excluded_emails values ({sql(item['email'].lower())}, {sql(item.get('reason', 'staff'))}) "
                   "on conflict (email) do update set reason = excluded.reason;")
    for key, item in data.get("targets", {}).items():
        out.append(f"insert into dashboard_private.targets values ({sql(key)}, {item['value']}, {sql(item['label'])}) "
                   "on conflict (key) do update set value = excluded.value, label = excluded.label;")
    if "milestones" in data:
        out.append("delete from dashboard_private.milestones;")
        for m in data["milestones"]:
            out.append("insert into dashboard_private.milestones (due, title, owner, status, note) values "
                       f"({sql(m['due'])}, {sql(m['title'])}, {sql(m.get('owner'))}, {sql(m.get('status', 'todo'))}, {sql(m.get('note'))});")
    for c in data.get("channel_counts", []):
        out.append(f"insert into dashboard_private.channel_counts values ({sql(c['channel'])}, {sql(c['as_of'])}, {c['value']}, {sql(c.get('source'))}) "
                   "on conflict (channel, as_of) do update set value = excluded.value, source = excluded.source;")
    return out


def main():
    statements = ["begin;", *manual_sql(), *survey_sql(), *booth_sql(), "commit;"]
    target = PRIVATE / "load.sql"
    target.write_text("\n\n".join(statements) + "\n", encoding="utf-8")
    print(f"wrote {target}", file=sys.stderr)


if __name__ == "__main__":
    main()
