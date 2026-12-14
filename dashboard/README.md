# Team dashboard 團隊儀表板

An internal page at `site/team/` for the FuLam team. It shows reach, 21-day check-ins, booth games, the pre/post survey results, milestones and data caveats for the outcome report (成效報告).

## How it works (for learning)

```
Survey / booth CSVs ──► load_private_data.py ──► load.sql ──► dashboard_private.* (private schema)
                                                                    │
Website check-ins (public.check_ins, profiles) ─────────────────────┤
                                                                    ▼
                         public.team_dashboard()  security definer RPC, team emails only,
                                                  returns aggregates (counts, means), never rows
                                                                    │
site/team/index.html + dashboard.js (ECharts) ◄─ supabase-js rpc() ─┘  uses the normal sign-in session
```

Design choices and why:

| Choice | Why |
|---|---|
| Raw data in a schema with no grants (`dashboard_private`) | The repository is public. Nothing personal is committed, and the browser can't read the tables (RLS on, no grants). |
| One `security definer` function that returns aggregates | The browser only ever receives counts and means. Access is checked against `dashboard_private.team_members` using the signed-in email. |
| HKU UID ↔ email join (`u` + digits 3–9 of the UID) | Counts a student once across website, booth and surveys. |
| Statistics in JS (`dashboard-stats.js`) | The Wilcoxon signed-rank test is checked against scipy in `tests/team-dashboard-stats.test.mjs`. |
| ECharts bundled with esbuild | No CDN, so the site's `script-src 'self'` CSP still holds. |
| Fonts self-hosted (`site/team/fonts.css`, Inter + Noto Sans TC, OFL) | The site's CSP blocks Google Fonts. Noto Sans TC is split into unicode-range chunks, so the browser only downloads the characters a page uses. |
| Every figure comes from `team_dashboard()` | Hand-kept numbers (build and test counts) live in `dashboard_private.facts`, not in the JavaScript. |
| Christmas theme on by default in December (HKT) | The seasonal banner and falling snow (off under reduced motion) show in December; `?theme=default` or `#default` turns them off, `?theme=christmas` or `#christmas` turns them on in any month. |
| Staff and test accounts excluded | `dashboard_private.excluded_uids` (HKU UIDs) and `excluded_emails` (other addresses) are filled in the SQL editor or by `load_private_data.py`, never in this repository. Open-text survey comments are not returned, since free text can identify a student. |
| 報名 vs 登入 | `website.accounts` counts accounts created; `website.logged_in` counts those that completed a sign-in (email confirmed). |

## Refresh the data

1. Put the exports in `dashboard/private/` (gitignored): `pre.csv`, `post.csv`, `booth.csv`, and `manual.json` (team emails, excluded staff/test UIDs, targets, milestones, WhatsApp/IG counts).
2. Run `python3 dashboard/load_private_data.py`. It writes `dashboard/private/load.sql`, dropping names, emails, phones and open contact questions.
3. Run that SQL in the Supabase SQL editor.
4. Open `/team/` while signed in with a team email.

## Update a hand-kept figure

```sql
update dashboard_private.facts set value = 210, as_of = current_date where key = 'tests';
```

## Add a team member

```sql
insert into dashboard_private.team_members(email) values ('u1234567@connect.hku.hk');
```

## Tests

`npm test` covers access control (non-members are refused, the output holds no UIDs or emails), the aggregate maths, and the statistics.
