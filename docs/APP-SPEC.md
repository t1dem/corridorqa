# CorridorQA app spec

One source of truth for product model and interface. Backend and UI work both follow this file.
If something here turns out wrong while building, say so in your report instead of quietly doing something else.

## 1. What the product is

A client (someone who owns a site or app) pays $1–2 to see a real person in another country use
their site on their own phone, on their own mobile network, with their own local payment methods.
The tester records the screen, an agent checks the video against the steps, the client approves,
the tester is paid in local stablecoin on Celo.

What is being sold is **the check result**: a phone video from a named place, with proof it is real
and a step-by-step verdict. Everything in the interface exists to get to that result or to show it.
The app is not a task tracker and must not look like one.

Two sides:

- **Client**: desktop first. Comes back to see results and decide. Creates a check rarely.
- **Tester**: phone first, often a cheap Android on mobile data, in Brazil, Nigeria, Indonesia,
  Colombia or Argentina. Comes to earn. Every screen must work at 360 px and on a slow connection.

## 2. Product model (new parts marked NEW)

### Task (client calls it a "check")
- link, title, steps (ordered list), country, reward in USD, visibility (public / link only),
  payout mode (review first / auto).
- NEW `kind`: `payment` | `signup` | `browse` | `other`.
- NEW `estMinutes`: 2 | 5 | 10.
- NEW `requirements`: `{ os?: "android" | "ios"; paymentMethods?: string[] }`. Empty means anyone.
  Payment methods are per country: BR Pix, Nubank, Mercado Pago · NG OPay, PalmPay, bank transfer ·
  ID GoPay, OVO, DANA, QRIS · CO Nequi, Daviplata, PSE · AR Mercado Pago, MODO.

### Tester profile (NEW)
- device OS and model, carrier, payment methods they have, languages, payout wallet, Telegram linked or not.
- Reputation, computed: videos sent, approval rate, total earned, level.
  Levels: `new` (under 3 approved; tasks up to $1.50, 1 active hold) → `trusted` (3+ approved and
  approval rate 80%+; up to $2, 3 active holds).

### Matching (NEW, rule based, no ML)
A public task is **for you** when the tester's current network country matches, the task's
requirements are met by the profile, and the reward is within the tester's level.
Other open tasks in the country are listed below as **not for you** with the one reason
("Needs iPhone", "Needs Pix", "Unlocks after 3 approved videos"). They cannot be claimed.
The client estimate while creating a task is different: it counts testers whose profile country
matches, who were active in the last 14 days, and whose profile meets the requirements. It does not
check their current network country or level. Zero is shown honestly, with the hint to loosen
requirements or use a direct link.

### Money (NEW ledger, replaces the shared balance)
- Client links a wallet, sends USD₮ on Celo from it to the platform wallet, the deposit is credited
  to their balance.
- Publishing a task reserves its reward. Not enough available balance → cannot publish.
- Approve → reserved becomes paid. Expired / cancelled / finally rejected → reserve returns.
- Client sees three numbers: **available**, **reserved in open checks**, **spent**.
- Payout states: `settling` → `paid` (tx hash) | `failed` (reason, retry if safe).

### Check result (the report)
- video, tester (handle, level, approval rate), place (city, country), carrier, device, local time of recording;
- NEW per-step results: `{ step, passed: boolean | null, atSec?: number, note?: string }[]`;
- proofs: one-time code visible in frame, network is a local carrier (not VPN/datacenter),
  video is unique, one continuous take;
- agent summary (2–3 sentences), tester's note;
- payout: USD amount, local amount, rate, tx link.

### Notifications
Telegram bot. Tester: new matching task, paid, rejected with reason. Client: video arrived, payout failed.

## 3. Screens

Navigation stays a top bar on desktop and a bottom tab bar on phones.

### Client
| Route | Name | Job |
|---|---|---|
| `/app` | Checks | See results, decide on the ones waiting. |
| `/app/tasks/[id]` | Check | The report. Watch, verify, approve or reject. |
| `/app/new` | New check | Create one. |
| `/app/wallet` | Balance | Money in, reserved, spent; limits. |
| `/app/profile` | Settings | Project, account, Telegram. |

**Checks (home).** Results are grouped under "Needs your decision", "In progress" and "Done",
in that order. Only the first group is a grid of result cards. Each card is a portrait video poster
(the actual first meaningful frame of the recording) with, under it: title, city, verdict in three
words, reward. "In progress" and "Done" are compact rows with title, state (with time left or
elapsed time when present), country and reward. Above the list one row: search, status filter
(All · Needs you · In progress · Done), country filter, site filter when there is more than one site.
Hovering a poster plays the video muted. A card waiting for a decision has Approve and Reject on it. Empty account:
the existing welcome screen, restyled to the system.

**Check (report).** The centre of the product; spend the most care here.
Desktop: two columns. Left, sticky: the portrait video, large (about 360 px wide, full height of the
viewport minus the bar), custom minimal controls (play/pause, scrubber with step markers, time, fullscreen).
Right: title and one line of facts; verdict line; **steps as a timeline** — each step shows pass / fail /
unclear and its timecode, clicking it seeks the video, the step being played is highlighted while the
video runs; proofs as four short lines with a check; "Recorded by" (handle, level, approval rate, device,
carrier, city, local time); agent summary; tester's note; payment block (amount → local amount, rate,
tx link, state incl. failed + Retry). Decision bar (Approve & pay, Reject, note) sits under the right
column content and is sticky at the bottom of the viewport while a decision is pending.
Phone: video on top (not taller than 60% of the screen), then the same blocks in one column, decision bar sticky.
States without a video (open, being recorded, expired, cancelled) use the same page: the left
column shows what the tester will see and what happens next, never an empty black box.

**New check.** On desktop the form is two columns: fields on the left, Publish and the balance status
sticky on the right. On phones it is one column and Publish sticks to the bottom. After Steps: kind
(4 segments), time needed (3 segments), requirements (OS segments, payment method chips for the
chosen country). Under the country tiles one line with the number of matching testers. Publish
button shows the reward and is disabled with a plain reason when balance is short.

**Balance.** Top: available (large), reserved, spent this week of weekly cap. One primary action
"Add funds" that reveals address + copy + "from your linked wallet 0x…". Then history (deposits,
payouts, returns) as one list with tx links. Limits and pause below, collapsed by default.

### Tester
| Route | Name | Job |
|---|---|---|
| `/app/tester` | Tasks | Find something to earn on now. |
| `/app/tester/tasks/[id]` | Task | Decide, take, record, upload, get paid. |
| `/app/tester/work` | Earnings | What I earned, what is pending. |
| `/app/profile` | Profile | Device, payment methods, wallet, Telegram, level. |

**Tasks (feed).** Top strip: earned this week in local currency, level with progress to the next one.
Then "For you" — cards with the local amount largest, time needed, kind, site host, time left, and
requirement chips already satisfied. Sort control (Pays most · Quickest · Ending soon) and a filter
sheet (kind, minimum pay, time needed). Then "Not for you yet" — the same cards dimmed with the
single reason. Empty feed: say there are no open tasks right now; if Telegram is linked, say we will
message when one matches, otherwise offer "Notify me on Telegram".
VPN and unsupported-country gates stay, restyled.

**Task.** One screen per step, one primary button per screen, no four-label stepper eating the
top of a phone; use a thin progress line and "Step 2 of 4". Review: amount, what to do, what you need
(requirements), the 20-minute rule, one button "Take task". Record: the timer and the one-time
code are the biggest things; instructions as three short lines; "Open site" button. Upload: pick
file, progress, what is being checked. Result: Paid (amount, tx, cash-out link) or Rejected (the
reason in one sentence, whether they can try again).

**Earnings.** Total this week and all time in local currency, list of videos with state
(Checking · Waiting for client · Paid · Rejected) and tx links.

**Profile.** Level and what unlocks next; device; carrier; payment methods; languages; payout
wallet; Telegram connect.

## 4. Visual system

Direction: a quiet, dense, dark tool where the only colourful things are the phone videos and
money. Character comes from type, real footage and exact facts (city, carrier, local time, amounts
in local currency), not from decoration. Reference feel: Linear's restraint, Mux/Loom's respect for
video, Wise's confidence with numbers. Do not copy any of them.

**Theme.** Dark is the default and the one that must be perfect. Light stays supported with the
same tokens.

**Colour.** Neutral near-black with a slightly warm white for text. No brand hue. No purple, indigo
or blue anywhere, including focus rings and progress bars (use ink).
- `--bg #0b0b0c`, `--surface #131314`, `--raised #1b1b1d`, `--line rgba(255,255,255,.08)`,
  `--line-strong rgba(255,255,255,.14)`
- `--ink #f3f2ee`, `--ink-2 #a5a39d`, `--ink-3 #74726d`
- primary button: ink background, bg-coloured text.
- `--money #46c98b`: only on amounts paid/earned and on the Approve & pay button's amount.
- `--attention #f0a53a`: only on "needs your decision" and warnings.
- `--bad #f0575c`: failures and Reject (text/outline, never a filled red block).
Light theme: mirror (`--bg #f6f5f2`, `--surface #ffffff`, ink `#161615`, same roles).

**Type.** Geist (already loaded as `--font-sans`) for everything; JetBrains Mono (`--font-mono`)
for codes, tx hashes, timecodes, carrier/ASN. Drop Inter from the app layout.
Scale: 13 (meta) · 15 (body) · 17 (card titles) · 22 (page titles) · 32–44 (the one big number
or headline of a screen). Weights 400/500/600. Tabular numerals on all money and timers.
Money in local currency is written like a person there reads it: `R$ 8,46`, `₦1.439`, `Rp 18.450`,
`$ 4.960 COP`, with the token name (`wBRL`) and USD as secondary text.

**Shape and space.** 8 px grid. Radius 12 for cards and video, 8 for controls. One border OR one
background step per container, never both, never a container inside a container inside a container.
Sections are separated by space and a title, not by boxes. Page width 1200.

**Components (build once in `_client/ui`, use everywhere).** Button (primary, secondary, quiet,
danger; 36 and 44 px heights; 44 on touch), Segmented, Chip (selectable), Field, Card,
VideoPoster, VideoPlayer, StepTimeline, ProofList, StateLine, Skeleton, Toast. Filter menus use the
sheet pattern — bottom sheet on phone, popover on desktop — implemented in `tester/filter-menu`.

**Motion.** 150–250 ms, ease-out. Things that appear do so with opacity and 4–8 px of travel.
One designed moment in the whole app: on Approve & pay, the USD amount converts into the local
amount in place and settles on "Paid · tx" when the transaction confirms. Reduced motion respected.

**Icons.** The existing line icons at 16/20 px. No icons in tinted squares or circles.

**Flags.** No emoji flags as decoration. A country is its name, plus city where known.

## 5. Not allowed

These have each been tried in this project and rejected by the owner:

- purple/indigo accent; gradients; glows or coloured halos around cards;
- iPhone frames, drawn fake phone UI, mock browser windows, generated 3D renders or any AI images;
- decorative globes/maps;
- counters, badges, pills and status dots that repeat what the text already says;
- boxes inside boxes; divider lines between every block; three identical cards in a row as layout;
- helper text under every field; paragraphs explaining the interface; eyebrow labels over headings;
- empty black rectangles where a video should be; "Video unavailable" as a normal state;
- a home screen that is a plain list with no way to search or filter;
- sliders for money; a settings page made of four rows just to have a settings page.

## 6. Speed

The owner's requirement: nothing lags, no spinner or blank screen where it can be avoided.

- The shell (bar, tabs, page title) renders on the server and never waits for data or for
  `localStorage`. No full-screen "Loading".
- Data is subscribed once at shell level and kept while navigating, so going Checks → Check → back
  shows content immediately from what is already loaded. A list item click must paint the next
  screen in the same frame with the data the list already has, then fill in the rest.
- First load only: skeletons that match the final layout exactly (no layout shift), never a spinner.
- Links prefetch. Route changes do not remount the shell.
- Video: poster image always, `preload="metadata"`, only the hovered/visible one plays, pause off-screen.
- Mutations are optimistic (approve, reject, claim, save) with rollback and a toast on failure.
- No new heavy dependencies. No animation library. Check bundle size of each route after the work.
- Tester screens: under 150 KB JS for the feed route if achievable; must be usable on a throttled
  "Slow 4G" profile.

## 7. Copy

English, plain, short. Say what happens, in the user's words. "Check" for the client, "task" for
the tester. No marketing voice, no exclamation marks, no "seamless", no "powerful".
Every invented fact in demo data (names, sites, amounts) lives in the preview seed only.
