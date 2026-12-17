# DESIGN BRIEF: Assay

Idea: an assay tests metal on a touchstone and stamps a hallmark. The report is a lab sheet with one verdict stamp. Calm, exact, readable. No dashboards-for-show.

Palette (one gray family = slate, one accent = assay gold; check every text pair is at least 4.5:1):
- bg #f3f4f5, surface #ffffff, line #d9dde1, muted text #4b5563, text #18181b (never pure black)
- accent gold #8a6a1f: thin rules, the verdict stamp border, focus rings, links. Never large fills.
- pass: text #1f5f4f on #e8f2ee. fail: text #8f3a2a on #f8ebe7. unknown/backfilled: #4b5563 text with a dashed #9aa3ad border.
- No gradients, no purple, no neon, no glass, no drop shadows beyond 1px lines.

Type: system stack for text (-apple-system, "Segoe UI", system-ui, sans-serif), mono stack for every number (ui-monospace, SFMono-Regular, Consolas, monospace) with tabular-nums. Body 16px, line-height 1.5. Title 28px semibold. No serif, no Inter/Roboto/Arial first.

Layout (CSS Grid):
- .page uses grid-template-columns: minmax(0, 1fr) and every child has min-width: 0, so nothing makes the page wider than the screen. Only .table-wrap scrolls sideways. This fixes the current 839px-wide page at 390px; add a test that the CSS contains these rules.
- Header: title "Assay report" and one muted line under it (repo name, date, turn count). Nothing above the title: no eyebrow, no badges, no status text.
- 1. Verdict stamp: the one-sentence answer in a box with a 2px gold border and small square corners, like a hallmark. Under it, four figures in a row (2x2 under 768px): changes, pass rate after change, breaks, cost per passing change. When any turns were checked with `assay check`, add a fifth figure "silent changes" (same row on desktop, 2-column grid under 768px) and extend the sentence: "... N of M passed the project's tests; S of C checked changes behave differently." Real values only. Number large in mono, label small and muted under it.
- 2. By model: the table, plus an inline SVG horizontal bar per model for cost per passing change, with the value written at the end of each bar. Unknown cost shows the word "unknown", not a zero-length bar. Behavior column header "Checked · differs · silent" with numeric cells "C · D · S" (e.g. "3 · 2 · 2"), mono, right-aligned; table cells 14px, header 12px, padding 8px 6px so the whole table including "Cost per passing change" fits at 1280px with no horizontal scrollbar.
- 3. Timeline: an inline grid strip, one column per turn. Bar height = lines changed (log scale), fill = pass/fail color, and a text label under each bar ("pass", "fail", "no change", "timeout"). Checked turns get a second text tag: "checked · differs" in fail colours (#8f3a2a on #f8ebe7) or "checked · same" in pass colours (#1f5f4f on #e8f2ee), never colour alone. The turn number and model short name are under it. Each bar has a `<title>` for hover. Under 768px it scrolls inside its own box.
- 4. Flagged turns: one card per break showing the chain as text: "Turn 4 (glm-5p3-flash) broke 2 tests -> rework turns 5, 6 -> green at turn 6. Rework cost $0.04 (list-price estimate)." Then the diff stat and the failing test lines in a mono block, max 12 lines, with "show all" via `<details>`. One silent-change card per turn that passed tests but whose behavior differs: "Turn 2 (glm-5p3) passed 38/38 tests, but behavior differs on 14 of 60 inputs:" then each stored difference as a two-column before | after block (mono, wraps, long values cut with an ellipsis and the full value in a `title` attribute), with the function and input on a line above the two columns. Up to 3 examples, noting how many were shown and that the ledger stores at most 10.
- 5. Footer: data sources, "All costs are list-price estimates", price table date and URL, and which rows are backfilled.
- Live page (`assay report --serve`): same markup and look as the static report, plus one muted line "Live: updated <time>" in the header (or "Live: disconnected") — nothing above the title. The newest turn gets a thin gold outline for a few seconds after it appears; no animation libraries, transform/opacity only, respects prefers-reduced-motion.
- Mark backfilled rows: turns 1-2 got test results later via assay test-turn. Add "backfilled": true to those ledger rows and show a dashed "backfilled" tag next to them in the report and the summary.

States: empty ledger shows "No turns recorded yet. Run assay init, then code as usual." Pending tests show "tests running". A read error says which file and what failed.

Accessibility: visible 2px gold focus rings, color is never the only signal (always a text label), prefers-reduced-motion respected. No animation needed; if any, opacity/transform only and under 200ms.

Words: plain. No "elevate, seamless, unleash, next-gen, powerful, insights". No emoji anywhere.

CLI (assay summary): aligned columns, numbers right-aligned, first line "Assay summary (list-price estimate)". Breaks show as the word BROKE. Use color only when stdout is a TTY and NO_COLOR is not set; output must read the same without color.

Screens for later: the report must look right at 390px (phone), 1280x800 (README screenshot docs/report.png) and 1920x1080 at 125% zoom (video recording). Keep the verdict stamp visible without scrolling at 1280x800.

When done, show me assay summary output and the commit list. Don't draft submission notes yet.
