/**
 * Single-file browser UI. No external requests: no web fonts, no CDN, no images. The look follows the
 * owner's style guide (black ground, mono plus one signal orange, spec-sheet labels, dot-matrix
 * numerals, blueprint grid), and the force layout is drawn on a canvas by hand.
 *
 * This is a template literal read as raw text: keep backticks and the dollar-brace sequence out of
 * the page source. The script uses string concatenation for that reason.
 */
export const PAGE = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>DocNexus</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<meta name="theme-color" content="#0a0a0a">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 22 22%27%3E%3Crect width=%2722%27 height=%2722%27 rx=%274%27 fill=%27%230a0a0a%27/%3E%3Ccircle cx=%2711%27 cy=%2711%27 r=%273.4%27 fill=%27%23ff4d00%27/%3E%3C/svg%3E">
<style>
:root {
  color-scheme: dark;
  --bg:#0a0a0a; --well:#080808; --frame:#0c0c0c; --card:#0f0f0f; --panel:#111111; --raise:#161616; --select:#1a1a1a; --off:#262626;
  --line:rgba(255,255,255,.08); --line-2:rgba(255,255,255,.14); --line-3:rgba(255,255,255,.30);
  --text:#f2f2f2; --text-2:#bdbdbd; --text-3:#a3a3a3; --dim:#8c8c8c;
  --accent:#ff4d00; --accent-2:#ff6a26; --accent-text:#ff8a52; --on-accent:#0a0a0a;
  --accent-tint:rgba(255,77,0,.12); --accent-edge:rgba(255,77,0,.45);
  --font:"Geist",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;
  --mono:"Geist Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  --ease:cubic-bezier(.2,.8,.2,1); --snap:220ms; --press:120ms;
  --r-s:4px; --r-m:6px; --r-l:8px;
  --head-h:56px;
}
* { box-sizing:border-box; }
html,body { height:100%; }
body { margin:0; background:var(--bg); color:var(--text); font:15px/1.5 var(--font); font-feature-settings:"ss01","cv11"; -webkit-font-smoothing:antialiased; display:flex; flex-direction:column; overflow:hidden; }
::selection { background:var(--accent); color:var(--on-accent); }
:focus-visible { outline:2px solid var(--accent); outline-offset:3px; border-radius:var(--r-s); }
button,select,input,textarea { font:inherit; color:inherit; }
button { cursor:pointer; }
.mono { font-family:var(--mono); font-size:12px; line-height:1.4; letter-spacing:.04em; text-transform:uppercase; color:var(--dim); }
.sr { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }

/* ---------- header ---------- */
header { height:var(--head-h); flex:none; display:flex; align-items:center; gap:20px; padding:0 20px; border-bottom:1px solid var(--line); background:var(--bg); }
.brand { display:flex; align-items:center; gap:10px; font-weight:600; letter-spacing:-.02em; font-size:16px; }
.brand svg { display:block; }
.brand .tag { margin-left:2px; padding:2px 6px; border:1px solid var(--line-2); border-radius:var(--r-s); }
.proj { position:relative; }
.proj select { appearance:none; -webkit-appearance:none; height:34px; padding:0 34px 0 12px; background:var(--card); border:1px solid var(--line-2); border-radius:var(--r-m); font-family:var(--mono); font-size:13px; letter-spacing:.02em; cursor:pointer; transition:border-color var(--snap) var(--ease); max-width:260px; }
.proj select:hover { border-color:var(--line-3); }
.proj::after { content:""; position:absolute; right:13px; top:50%; width:6px; height:6px; border:solid var(--dim); border-width:0 1.5px 1.5px 0; transform:translateY(-70%) rotate(45deg); pointer-events:none; }
.stats { margin-left:auto; display:flex; align-items:center; gap:22px; }
.stat { display:flex; align-items:center; gap:10px; }
.stat svg { display:block; }
.led { display:flex; align-items:center; gap:8px; padding-left:20px; border-left:1px solid var(--line); }
.led i { width:7px; height:7px; border-radius:50%; background:var(--off); display:block; }
.led.ok i { background:var(--text-3); }
.led.warn i { background:var(--accent); box-shadow:0 0 10px var(--accent); animation:pulse 2s ease-in-out infinite; }
.led.warn span { color:var(--accent-text); }
@keyframes pulse { 50% { opacity:.45; } }

/* ---------- layout ---------- */
main { flex:1; min-height:0; display:grid; grid-template-columns:var(--w-a,minmax(300px,.8fr)) minmax(300px,1.15fr) var(--w-c,minmax(340px,1fr)); }
main .pane { position:relative; }
.pane { min-height:0; min-width:0; display:flex; flex-direction:column; border-right:1px solid var(--line); }
.pane:last-child { border-right:0; }
.rule { flex:none; display:flex; align-items:baseline; gap:12px; padding:16px 20px 12px; border-bottom:1px solid var(--line); }
.rule b { font-family:var(--mono); font-size:12px; letter-spacing:.04em; color:var(--accent); font-weight:500; }
.rule h2 { margin:0; font-size:12px; font-family:var(--mono); letter-spacing:.04em; text-transform:uppercase; font-weight:500; color:var(--text); }
.rule .fact { margin-left:auto; }
.scroll { flex:1; min-height:0; overflow:auto; padding:20px; scrollbar-width:thin; scrollbar-color:var(--off) transparent; }

/* ---------- draft pane ---------- */
.field { display:flex; flex-direction:column; gap:8px; }
.field + .field { margin-top:16px; }
textarea,input[type=text] { width:100%; background:var(--card); border:1px solid var(--line-2); border-radius:var(--r-m); padding:12px 14px; transition:border-color var(--snap) var(--ease), background-color var(--snap) var(--ease); }
textarea { flex:1; min-height:260px; resize:none; font:13px/1.55 var(--mono); tab-size:2; }
textarea::placeholder,input::placeholder { color:#5c5c5c; }
textarea:hover,input[type=text]:hover { border-color:var(--line-3); }
textarea:focus-visible,input[type=text]:focus-visible { outline:none; border-color:var(--accent); background:#101010; }
input[type=text] { height:40px; font:13px var(--mono); }
.draft-body { display:flex; flex-direction:column; min-height:100%; }
.draft-body .field:first-child { flex:1; }
.meta { display:flex; justify-content:space-between; }
.actions { margin-top:20px; display:flex; align-items:center; gap:14px; }
.btn { position:relative; overflow:hidden; display:inline-flex; align-items:center; gap:10px; height:44px; padding:0 18px; border-radius:var(--r-m); border:0; font-size:15px; font-weight:500; letter-spacing:-.01em; transition:transform var(--press) var(--ease), background-color var(--snap) var(--ease), border-color var(--snap) var(--ease); }
.btn:active { transform:scale(.97); }
.btn-acc { background:var(--accent); color:var(--on-accent); }
.btn-acc:hover { background:var(--accent-2); }
.btn-acc:disabled { background:var(--off); color:var(--dim); cursor:default; transform:none; }
.btn-acc.busy::after { content:""; position:absolute; inset:auto 0 0 0; height:2px; background:var(--on-accent); transform-origin:left; animation:load 1.1s var(--ease) infinite; }
@keyframes load { 0% { transform:scaleX(0); } 70% { transform:scaleX(1); opacity:1; } 100% { transform:scaleX(1); opacity:0; } }
.btn-ghost { background:rgba(255,255,255,.02); border:1px solid var(--line-2); color:var(--text); height:32px; padding:0 12px; font:12px var(--mono); letter-spacing:.04em; text-transform:uppercase; }
.btn-ghost:hover { border-color:var(--line-3); background:rgba(255,255,255,.05); }
kbd { font:11px var(--mono); padding:2px 6px; border:1px solid var(--line-2); border-radius:var(--r-s); color:var(--dim); }
.btn-acc kbd { border-color:rgba(10,10,10,.35); color:rgba(10,10,10,.7); }
.err { margin-top:14px; padding:10px 12px; border:1px solid var(--accent-edge); border-radius:var(--r-m); background:var(--accent-tint); color:var(--accent-text); font:13px var(--mono); white-space:pre-wrap; }
.err:empty { display:none; }

/* ---------- results ---------- */
.empty { position:relative; height:100%; display:flex; flex-direction:column; justify-content:center; gap:28px; padding:8px 4px; }
.empty h3 { margin:0; font-size:clamp(24px,2.6vw,34px); line-height:1.1; letter-spacing:-.035em; font-weight:500; }
.empty h3 span { color:var(--dim); display:block; }
.steps { list-style:none; margin:0; padding:0; display:grid; gap:0; border-top:1px solid var(--line); }
.steps li { display:grid; grid-template-columns:32px 1fr; gap:8px; padding:14px 0; border-bottom:1px solid var(--line); }
.steps li b { font:500 12px var(--mono); color:var(--accent); letter-spacing:.04em; padding-top:2px; }
.steps li span { color:var(--text-3); }
.steps li em { font-style:normal; color:var(--text); }
.loading { display:grid; gap:12px; }
.skel { height:96px; border:1px solid var(--line); border-radius:var(--r-l); background:linear-gradient(100deg,var(--card) 30%,var(--raise) 50%,var(--card) 70%); background-size:300% 100%; animation:sweep 1.3s linear infinite; }
@keyframes sweep { to { background-position:-300% 0; } }

.sum { position:relative; display:grid; grid-template-columns:auto 1fr; gap:20px; align-items:center; padding:18px 18px 18px 20px; border:1px solid var(--line-2); border-radius:var(--r-l); background:var(--card); overflow:hidden; margin-bottom:8px; }
.sum.HIGH { border-color:var(--accent-edge); }
.sum .glow { position:absolute; left:-40px; top:-60px; width:220px; height:220px; border-radius:50%; background:radial-gradient(closest-side,rgba(255,77,0,.20),rgba(255,77,0,.05) 55%,transparent); pointer-events:none; }
.sum > * { position:relative; }
.sum .big svg { display:block; }
.sum p { margin:0; color:var(--text-2); }
.sum p.how { margin-top:6px; color:var(--dim); font:12px var(--mono); letter-spacing:.02em; }

section.group { margin-top:26px; }
section.group > header { all:unset; display:flex; align-items:baseline; gap:10px; padding:0 0 10px; border-bottom:1px solid var(--line); margin-bottom:10px; }
section.group > header b { font:500 12px var(--mono); color:var(--accent); letter-spacing:.04em; }
section.group > header h3 { margin:0; font:500 12px var(--mono); letter-spacing:.04em; text-transform:uppercase; color:var(--text); }
section.group > header .mono { margin-left:auto; }
.none { color:var(--dim); font:12px var(--mono); letter-spacing:.04em; text-transform:uppercase; padding:6px 0; }

.card { --mx:50%; --my:50%; position:relative; border:1px solid var(--line); border-radius:var(--r-l); background:var(--card); padding:14px 16px; margin-bottom:10px; transition:border-color var(--snap) var(--ease), transform var(--snap) var(--ease), background-color var(--snap) var(--ease); overflow:hidden; opacity:0; transform:translateY(14px); animation:rise 450ms var(--ease) forwards; animation-delay:calc(var(--i,0) * 60ms); }
@keyframes rise { to { opacity:1; transform:none; } }
.card::before { content:""; position:absolute; inset:0; background:radial-gradient(260px circle at var(--mx) var(--my),rgba(255,77,0,.10),transparent 70%); opacity:0; transition:opacity var(--snap) var(--ease); pointer-events:none; }
.card:hover { border-color:var(--line-2); transform:translateY(-2px); animation:none; opacity:1; }
.card:hover::before { opacity:1; }
.card.hl { border-color:var(--accent); background:#120c09; animation:none; opacity:1; }
.card > * { position:relative; }
.card h4 { margin:0; display:flex; align-items:flex-start; gap:10px; font-size:15px; font-weight:500; letter-spacing:-.01em; line-height:1.3; cursor:pointer; }
.card h4 .t { flex:1; min-width:0; overflow-wrap:anywhere; }
.chip { flex:none; display:inline-flex; align-items:center; gap:6px; height:20px; padding:0 8px; border-radius:var(--r-s); font:500 11px var(--mono); letter-spacing:.06em; text-transform:uppercase; border:1px solid var(--line-2); color:var(--text-3); }
.chip i { width:6px; height:6px; border-radius:50%; background:currentColor; display:block; }
.chip.HIGH { background:var(--accent); border-color:var(--accent); color:var(--on-accent); }
.chip.MEDIUM { border-color:var(--accent-edge); color:var(--accent-text); background:var(--accent-tint); }
.chip.LOW { color:var(--text-3); }
.chip.plat { height:18px; font-size:10px; color:var(--dim); }
.crumb { margin-top:4px; display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
.why { margin:8px 0 0; color:var(--text-3); font-size:14px; line-height:1.5; }
.chain { margin-top:10px; display:flex; flex-wrap:wrap; align-items:center; gap:4px 6px; font-family:var(--mono); font-size:12px; }
.nd { display:inline-flex; align-items:center; gap:6px; max-width:100%; padding:2px 7px; border:1px solid var(--line-2); border-radius:var(--r-s); background:var(--frame); color:var(--text-ui,#cfcfcf); }
.nd span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:200px; }
.nd svg { flex:none; display:block; }
.ed { color:var(--dim); font-size:11px; letter-spacing:.04em; }
.ed.in { color:#6a6a6a; }
.tags { margin-top:10px; display:flex; flex-wrap:wrap; gap:6px; }
.pill { padding:1px 8px; border-radius:999px; background:var(--select); color:var(--text-2); font:12px var(--mono); }
.path { margin-top:10px; display:flex; align-items:center; gap:8px; color:var(--dim); font:12px var(--mono); }
.path span { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; direction:rtl; text-align:left; }
.copy { flex:none; height:22px; padding:0 8px; background:none; border:1px solid var(--line); border-radius:var(--r-s); color:var(--dim); font:11px var(--mono); letter-spacing:.04em; text-transform:uppercase; transition:border-color var(--snap) var(--ease), color var(--snap) var(--ease); }
.copy:hover { border-color:var(--line-3); color:var(--text); }
.spec { display:grid; grid-template-columns:auto 1fr; gap:6px 14px; margin:10px 0 0; font-size:13px; }
.spec dt { font:12px var(--mono); letter-spacing:.04em; text-transform:uppercase; color:var(--dim); padding-top:1px; }
.spec dd { margin:0; color:var(--text-2); overflow-wrap:anywhere; }

/* ---------- graph pane ---------- */
.stage { position:relative; flex:1; min-height:0; background:var(--well); overflow:hidden; }
.stage canvas { position:absolute; inset:0; width:100%; height:100%; display:block; cursor:grab; touch-action:none; }
.stage canvas.grabbing { cursor:grabbing; }
.tick { position:absolute; width:14px; height:14px; border:0 solid var(--accent); pointer-events:none; opacity:.9; }
.tick.a { top:10px; left:10px; border-width:1px 0 0 1px; } .tick.b { top:10px; right:10px; border-width:1px 1px 0 0; }
.tick.c { bottom:10px; left:10px; border-width:0 0 1px 1px; } .tick.d { bottom:10px; right:10px; border-width:0 1px 1px 0; }
.legend { position:absolute; top:24px; left:24px; display:flex; flex-wrap:wrap; gap:6px; max-width:calc(100% - 84px); }
.tog { display:inline-flex; align-items:center; gap:6px; height:26px; padding:0 8px; border:1px solid var(--line-2); border-radius:var(--r-s); background:rgba(10,10,10,.8); backdrop-filter:blur(8px); font:11px var(--mono); letter-spacing:.04em; text-transform:uppercase; color:var(--text-2); transition:border-color var(--snap) var(--ease), opacity var(--snap) var(--ease); }
.tog:hover { border-color:var(--line-3); }
.tog[aria-pressed=false] { opacity:.4; }
.tog svg { display:block; }
.zoom { position:absolute; top:24px; right:24px; display:flex; flex-direction:column; gap:4px; }
.zoom button { width:30px; height:30px; padding:0; display:grid; place-items:center; border:1px solid var(--line-2); border-radius:var(--r-s); background:rgba(10,10,10,.8); backdrop-filter:blur(8px); color:var(--text-2); font:15px var(--mono); transition:border-color var(--snap) var(--ease), transform var(--press) var(--ease); }
.zoom button:hover { border-color:var(--line-3); color:var(--text); }
.zoom button:active { transform:scale(.94); }
.fig { position:absolute; left:24px; bottom:24px; right:24px; display:flex; align-items:flex-end; justify-content:space-between; gap:16px; pointer-events:none; }
.detail { pointer-events:auto; max-width:min(340px,70%); padding:12px 14px; border:1px solid var(--line-2); border-radius:var(--r-l); background:rgba(12,12,12,.9); backdrop-filter:blur(10px); }
.detail[hidden] { display:none; }
.detail h5 { margin:2px 0 0; font-size:15px; font-weight:500; letter-spacing:-.01em; overflow-wrap:anywhere; }
.detail p { margin:6px 0 0; color:var(--text-3); font-size:13px; overflow-wrap:anywhere; }
.detail .spec { margin-top:8px; }
.fig .mono { text-align:right; white-space:nowrap; }

/* ---------- ERD view ---------- */
main[hidden] { display:none; }
.tabs { display:flex; border:1px solid var(--line-2); border-radius:var(--r-m); overflow:hidden; }
.tabs button { height:32px; padding:0 14px; background:var(--card); border:0; font:12px var(--mono); letter-spacing:.04em; text-transform:uppercase; color:var(--text-3); transition:background-color var(--snap) var(--ease), color var(--snap) var(--ease); }
.tabs button + button { border-left:1px solid var(--line-2); }
.tabs button:hover { color:var(--text); }
.tabs button[aria-pressed=true] { background:var(--accent); color:var(--on-accent); }
main.erd { grid-template-columns:var(--w-a,minmax(240px,.7fr)) minmax(300px,1fr) var(--w-c,minmax(300px,.95fr)); }
.grip { position:absolute; top:0; bottom:0; width:9px; z-index:5; cursor:col-resize; touch-action:none; }
.grip.r { right:-5px; }
.grip.l { left:-5px; }
.grip::after { content:""; position:absolute; top:0; bottom:0; left:4px; width:1px; background:var(--accent); opacity:0; transition:opacity var(--snap) var(--ease); }
.grip:hover::after,.grip:focus-visible::after,.grip.on::after { opacity:1; }
.grip:focus-visible { outline:none; }
#cy { position:absolute; inset:0; }
.erd-tools { flex:none; padding:12px 20px; border-bottom:1px solid var(--line); }
.erd-tools input { height:36px; }
.erd-list { list-style:none; margin:0; padding:0; }
.erd-list li + li { border-top:1px solid var(--line); }
.erd-item { all:unset; box-sizing:border-box; display:flex; width:100%; align-items:baseline; gap:10px; padding:9px 4px; cursor:pointer; color:var(--text); }
.erd-item:hover { background:rgba(255,255,255,.03); }
.erd-item:focus-visible { outline:2px solid var(--accent); outline-offset:-2px; }
.erd-item .n { flex:1; min-width:0; overflow-wrap:anywhere; }
.erd-item .mono { flex:none; font-size:11px; }
.erd-item.on { color:var(--accent-text); background:var(--accent-tint); }
.erd-item.off .n { color:var(--dim); }
.erd-bar { position:absolute; top:24px; left:24px; right:70px; display:flex; flex-wrap:wrap; gap:6px; pointer-events:none; }
.erd-bar > * { pointer-events:auto; }
.erd-bar a.tog { text-decoration:none; }
.seg { display:inline-flex; align-items:center; gap:0; height:26px; border:1px solid var(--line-2); border-radius:var(--r-s); background:rgba(10,10,10,.8); backdrop-filter:blur(8px); overflow:hidden; }
.seg span { padding:0 8px; font:11px var(--mono); letter-spacing:.04em; text-transform:uppercase; color:var(--dim); }
.seg button { height:100%; min-width:26px; padding:0 8px; background:none; border:0; border-left:1px solid var(--line-2); font:11px var(--mono); color:var(--text-2); }
.seg button[aria-pressed=true] { background:var(--accent); color:var(--on-accent); }
.seg[hidden], .tog[hidden] { display:none; }
.erd-bar .tog[aria-pressed=false] { opacity:1; color:var(--dim); }
.erd-bar .tog[aria-pressed=true] { border-color:var(--accent-edge); color:var(--accent-text); background:var(--accent-tint); }
.erd-detail h5 { margin:2px 0 0; font-size:18px; font-weight:500; letter-spacing:-.015em; overflow-wrap:anywhere; }
.erd-detail .acts { margin-top:12px; display:flex; gap:6px; flex-wrap:wrap; }
.erd-detail h6 { margin:22px 0 8px; padding-bottom:6px; border-bottom:1px solid var(--line); font:500 12px var(--mono); letter-spacing:.04em; text-transform:uppercase; color:var(--text); }
.erd-detail h6 span { color:var(--dim); margin-left:6px; }
.ftab { width:100%; border-collapse:collapse; font:12px var(--mono); }
.ftab td { padding:5px 8px 5px 0; border-bottom:1px solid var(--line); vertical-align:top; overflow-wrap:anywhere; }
.ftab td:first-child { color:var(--text); white-space:nowrap; overflow-wrap:normal; }
.ftab td.ty { color:var(--accent-text); white-space:nowrap; }
.ftab td.cs { color:var(--dim); }
.plist { list-style:none; margin:0; padding:0; font:12px var(--mono); color:var(--text-2); }
.plist li { padding:3px 0; overflow-wrap:anywhere; }
.plist button { all:unset; cursor:pointer; color:var(--text); border-bottom:1px solid var(--line-3); }
.plist button:hover { color:var(--accent-text); border-color:var(--accent); }
.plist button:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
.plist .ed { margin:0 6px; }

/* ---------- responsive ---------- */
@media (max-width:1180px) {
  body { overflow:auto; height:auto; }
  html,body { height:auto; }
  main { display:block; }
  .grip { display:none; }
  .pane { border-right:0; border-bottom:1px solid var(--line); }
  .scroll { overflow:visible; }
  .stage { height:70vh; min-height:420px; flex:none; }
  textarea { min-height:200px; }
  header { flex-wrap:wrap; height:auto; padding:10px 16px; gap:10px 16px; }
  .stats { margin-left:0; width:100%; gap:16px; flex-wrap:wrap; }
  .led { padding-left:0; border-left:0; }
  .sum { grid-template-columns:1fr; }
}
@media (prefers-reduced-motion:reduce) {
  *,*::before,*::after { animation:none !important; transition:none !important; }
  .card { opacity:1; transform:none; }
}
</style>
</head>
<body>
<header>
  <div class="brand" aria-label="DocNexus">
    <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><g fill="#f2f2f2"><circle cx="3" cy="3" r="2"/><circle cx="11" cy="3" r="2"/><circle cx="19" cy="3" r="2"/><circle cx="3" cy="11" r="2"/><circle cx="19" cy="11" r="2"/><circle cx="3" cy="19" r="2"/><circle cx="11" cy="19" r="2"/><circle cx="19" cy="19" r="2"/></g><circle cx="11" cy="11" r="2.6" fill="#ff4d00"/></svg>
    <span>DocNexus</span><span class="tag mono">PRD graph</span>
  </div>
  <label class="proj"><span class="sr">Project</span><select id="project" title="Project"></select></label>
  <nav class="tabs" aria-label="View"><button type="button" id="tab-analyze" aria-pressed="true">Analyze</button><button type="button" id="tab-erd" aria-pressed="false">ERD</button></nav>
  <div class="stats" id="stats" aria-live="polite">
    <div class="stat"><span class="mono">Docs</span><span id="s-docs"></span></div>
    <div class="stat"><span class="mono">Entities</span><span id="s-entities"></span></div>
    <div class="stat"><span class="mono">Edges</span><span id="s-edges"></span></div>
    <div class="led" id="led"><i></i><span class="mono" id="led-text">Loading</span></div>
  </div>
</header>
<main id="analyze-view">
  <section class="pane" aria-labelledby="h-draft">
    <div class="rule"><b>001</b><h2 id="h-draft">Draft</h2><span class="mono fact" id="draft-count">0 lines</span></div>
    <div class="scroll"><div class="draft-body">
      <div class="field">
        <label for="draft" class="mono">New or modified PRD (markdown)</label>
        <textarea id="draft" spellcheck="false" placeholder="# Walker scheduling change&#10;&#10;Change Walker.timeslot from 30-minute to 60-minute blocks..."></textarea>
      </div>
      <div class="field">
        <label for="dpath" class="mono">Where will it live? (optional)</label>
        <input type="text" id="dpath" spellcheck="false" autocomplete="off" placeholder="docs/prd/jobs/scheduling.md">
      </div>
      <div class="actions">
        <button class="btn btn-acc" id="go" type="button"><span id="go-text">Analyze</span><kbd id="go-kbd">Ctrl Enter</kbd></button>
      </div>
      <div class="err" id="msg" role="alert"></div>
    </div></div>
    <div class="grip r" id="grip-a-an" role="separator" aria-orientation="vertical" aria-label="Resize draft panel" tabindex="0"></div>
  </section>
  <section class="pane" aria-labelledby="h-results">
    <div class="rule"><b>002</b><h2 id="h-results">Results</h2><span class="mono fact" id="res-fact">Waiting</span></div>
    <div class="scroll" id="results" aria-live="polite"></div>
  </section>
  <section class="pane" aria-labelledby="h-graph">
    <div class="rule"><b>003</b><h2 id="h-graph">Graph</h2><span class="mono fact" id="graph-fact">-</span></div>
    <div class="grip l" id="grip-c-an" role="separator" aria-orientation="vertical" aria-label="Resize graph panel" tabindex="0"></div>
    <div class="stage" id="stage">
      <canvas id="graph" role="img" aria-label="Entity graph. Drag to pan, scroll to zoom, click a node for details."></canvas>
      <i class="tick a"></i><i class="tick b"></i><i class="tick c"></i><i class="tick d"></i>
      <div class="legend" id="legend"></div>
      <div class="zoom"><button type="button" id="z-in" aria-label="Zoom in">+</button><button type="button" id="z-out" aria-label="Zoom out">&minus;</button><button type="button" id="z-fit" aria-label="Fit to view">&#9633;</button></div>
      <div class="fig">
        <div class="detail" id="detail" hidden></div>
        <div class="mono" id="fig-label">Fig. 01</div>
      </div>
    </div>
  </section>
</main>
<main class="erd" id="erd-view" hidden>
  <section class="pane" aria-labelledby="h-ents">
    <div class="rule"><b>001</b><h2 id="h-ents">Entities</h2><span class="mono fact" id="erd-count">-</span></div>
    <div class="erd-tools"><label class="sr" for="erd-q">Search entities</label><input type="text" id="erd-q" spellcheck="false" autocomplete="off" placeholder="Search name or alias"></div>
    <div class="scroll" id="erd-list"></div>
    <div class="grip r" id="grip-a-erd" role="separator" aria-orientation="vertical" aria-label="Resize entities panel" tabindex="0"></div>
  </section>
  <section class="pane" aria-labelledby="h-erd">
    <div class="rule"><b>002</b><h2 id="h-erd">ER diagram</h2><span class="mono fact" id="erd-fact">-</span></div>
    <div class="stage" id="erd-stage">
      <div id="cy" role="img" aria-label="Entity relationship diagram. Drag to pan, scroll to zoom, click an entity for details, double-click to focus on it. The entity list on the left is the keyboard route."></div>
      <i class="tick a"></i><i class="tick b"></i><i class="tick c"></i><i class="tick d"></i>
      <div class="erd-bar">
        <button type="button" class="tog" id="erd-fields" aria-pressed="false">Fields</button>
        <button type="button" class="tog" id="erd-orphans" aria-pressed="false">Unlinked</button>
        <button type="button" class="tog" id="erd-dir" title="Layout direction">Left to right</button>
        <span class="seg" id="erd-depth" hidden><span>Depth</span><button type="button" data-d="1" aria-pressed="true">1</button><button type="button" data-d="2" aria-pressed="false">2</button><button type="button" data-d="3" aria-pressed="false">3</button></span>
        <button type="button" class="tog" id="erd-all" hidden>Show all</button>
        <button type="button" class="tog" id="erd-png">PNG</button>
        <a class="tog" id="erd-mmd" download="erd.mmd" href="#">Mermaid</a>
      </div>
      <div class="zoom"><button type="button" id="ez-in" aria-label="Zoom in">+</button><button type="button" id="ez-out" aria-label="Zoom out">&minus;</button><button type="button" id="ez-fit" aria-label="Fit to view">&#9633;</button></div>
      <div class="fig"><div></div><div class="mono">Click: details / Double-click: focus</div></div>
    </div>
  </section>
  <section class="pane" aria-labelledby="h-edetail">
    <div class="rule"><b>003</b><h2 id="h-edetail">Details</h2><span class="mono fact" id="erd-sel">-</span></div>
    <div class="scroll erd-detail" id="erd-detail" aria-live="polite"></div>
    <div class="grip l" id="grip-c-erd" role="separator" aria-orientation="vertical" aria-label="Resize details panel" tabindex="0"></div>
  </section>
</main>
<script>
"use strict";
var $ = function (id) { return document.getElementById(id); };
var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
var REDUCED = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
var MAC = /Mac|iPhone|iPad/.test(navigator.platform || "");
var TYPES = ["entity", "attribute", "rule", "document"];
var LABEL = { entity: "Entity", attribute: "Attribute", rule: "Rule", document: "Document" };
var st = { data: null, report: null, selected: null, hover: null, shown: { entity: true, attribute: true, rule: true, document: true } };

/* ---------- node shapes: one glyph per type, used in the graph, the legend and the path chains ---------- */
function glyph(type, size, color) {
  var s = size || 10, c = color || "#f2f2f2", h = s / 2, svg;
  if (type === "entity") svg = '<circle cx="' + h + '" cy="' + h + '" r="' + (h - 1) + '" fill="' + c + '"/>';
  else if (type === "attribute") svg = '<circle cx="' + h + '" cy="' + h + '" r="' + (h - 3) + '" fill="#8c8c8c"/>';
  else if (type === "rule") svg = '<path d="M' + h + ' 1 L' + (s - 1) + ' ' + h + ' L' + h + ' ' + (s - 1) + ' L1 ' + h + ' Z" fill="none" stroke="#bdbdbd" stroke-width="1.2"/>';
  else svg = '<rect x="1.5" y="1.5" width="' + (s - 3) + '" height="' + (s - 3) + '" fill="none" stroke="#8c8c8c" stroke-width="1.2"/>';
  return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 ' + s + " " + s + '" aria-hidden="true">' + svg + "</svg>";
}

/* ---------- dot-matrix numerals (5x7), drawn as SVG dots ---------- */
var DOTS = {
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"], "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"], "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"], "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"], "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"], "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
  "-": ["00000", "00000", "00000", "01110", "00000", "00000", "00000"]
};
function dotNum(value, o) {
  o = o || {}; var step = o.step || 4, r = o.r || 1.25, color = o.color || "#f2f2f2", text = String(value), x = 0, out = "";
  for (var i = 0; i < text.length; i++) {
    var g = DOTS[text.charAt(i)] || DOTS["-"];
    for (var y = 0; y < 7; y++) for (var k = 0; k < 5; k++) if (g[y].charAt(k) === "1") out += '<circle cx="' + (x + k * step + r + .5) + '" cy="' + (y * step + r + .5) + '" r="' + r + '"/>';
    x += 6 * step;
  }
  var w = Math.max(x - step, step) + r * 2 + 1, h = 6 * step + r * 2 + 1;
  return '<svg width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + " " + h + '" fill="' + color + '" role="img" aria-label="' + esc(text) + '">' + out + "</svg>";
}
function setDots(id, value, o) {
  var el = $(id), target = String(value);
  if (REDUCED) { el.innerHTML = dotNum(target, o); return; }
  var n = 0, timer = setInterval(function () {
    n++;
    if (n >= 8) { clearInterval(timer); el.innerHTML = dotNum(target, o); return; }
    var junk = ""; for (var i = 0; i < target.length; i++) junk += Math.floor(Math.random() * 10);
    el.innerHTML = dotNum(junk, o);
  }, 40);
}

/* ---------- API ---------- */
function api(path, opts) {
  return fetch(path, opts).then(function (res) { return res.json().then(function (body) { if (!res.ok) throw new Error(body.error || res.statusText); return body; }); });
}
function setBusy(on) {
  var b = $("go"); b.disabled = on; b.classList.toggle("busy", on); $("go-text").textContent = on ? "Analyzing" : "Analyze";
}

/* ---------- header / project ---------- */
function loadProjects() {
  return api("/api/projects").then(function (r) {
    var sel = $("project");
    sel.innerHTML = r.projects.map(function (p) { return '<option value="' + esc(p.name) + '">' + esc(p.name) + "</option>"; }).join("");
    if (!r.projects.length) { setLed("", "No project"); renderEmptyProjects(); return; }
    sel.onchange = loadGraph;
    return loadGraph();
  });
}
function setLed(kind, text) { $("led").className = "led " + kind; $("led-text").textContent = text; }
function renderEmptyProjects() {
  $("results").innerHTML = '<div class="empty"><h3>No project yet.<span>Register a PRD folder first.</span></h3><ol class="steps"><li><b>01</b><span>Run <em>docnexus init</em> in your PRD folder.</span></li><li><b>02</b><span>Ask your agent to index it with DocNexus.</span></li><li><b>03</b><span>Reload this page.</span></li></ol></div>';
  ["s-docs", "s-entities", "s-edges"].forEach(function (id) { $(id).innerHTML = dotNum("-", { color: "#5c5c5c", step: 3.6, r: 1.3 }); });
}
function loadGraph() {
  st.report = null; st.selected = null; renderEmptyResults();
  return api("/api/graph?project=" + encodeURIComponent($("project").value)).then(function (data) {
    st.data = data;
    var c = data.meta.counts, o = { step: 3.6, r: 1.3, color: "#f2f2f2" };
    setDots("s-docs", c.docs, o); setDots("s-entities", c.entities, o); setDots("s-edges", c.edges, o);
    if (data.stale) {
      var n = data.stale.changed + data.stale.added + data.stale.removed;
      setLed("warn", "Stale: " + n + " doc" + (n === 1 ? "" : "s") + " changed");
    } else setLed("ok", "Up to date");
    $("graph-fact").textContent = data.nodes.length + " nodes / " + data.edges.length + " edges";
    showOverview();
    erd.data = null; if (erd.active) openErd();
  }).catch(function (e) { setLed("warn", "Error"); $("msg").textContent = e.message; });
}

/* ---------- results ---------- */
function renderEmptyResults() {
  $("res-fact").textContent = "Waiting";
  $("results").innerHTML = '<div class="empty"><h3>Check a draft<span>against everything else.</span></h3><ol class="steps">' +
    '<li><b>01</b><span><em>Match</em> the entities and fields your draft touches.</span></li>' +
    '<li><b>02</b><span><em>Traverse</em> the graph two steps out to every PRD that depends on them.</span></li>' +
    '<li><b>03</b><span><em>Rank</em> each connection LOW, MEDIUM or HIGH, with the path that links it.</span></li></ol></div>';
}
function short(s, n) { s = String(s); return s.length > n ? s.slice(0, n - 1) + "\u2026" : s; }
function nodeChip(label) {
  var m = /^(entity|attribute|rule|doc) ([\s\S]*)$/.exec(label), type = m ? m[1] : "doc", name = m ? m[2] : label, t = type === "doc" ? "document" : type;
  if (t === "document") name = name.split("/").slice(-2).join("/");
  return '<span class="nd" title="' + esc(m ? m[2] : label) + '">' + glyph(t, 10) + "<span>" + esc(short(name, 34)) + "</span></span>";
}
function chain(steps) {
  if (!steps || !steps.length) return "";
  var out = [nodeChip(steps[0].from)];
  steps.forEach(function (s) {
    out.push('<span class="ed' + (s.direction === "in" ? " in" : "") + '">' + (s.direction === "in" ? "\u2190 " : "\u2192 ") + esc(s.edge) + "</span>");
    out.push(nodeChip(s.to));
  });
  return '<div class="chain" aria-label="Connection path">' + out.join("") + "</div>";
}
function docCard(doc, conn, i, note) {
  var crumb = [doc.featureArea].filter(Boolean).join(" / ");
  return '<article class="card" style="--i:' + i + '" data-path="' + esc(doc.path) + '">' +
    '<h4>' + (conn ? '<span class="chip ' + esc(conn.severity) + '" title="' + esc(conn.rationale) + '"><i></i>' + esc(conn.severity) + "</span>" : "") +
    '<span class="t">' + esc(doc.title) + "</span></h4>" +
    '<div class="crumb">' + (doc.platform ? '<span class="chip plat">' + esc(doc.platform) + "</span>" : "") + (crumb ? '<span class="mono">' + esc(crumb) + "</span>" : "") + (note ? '<span class="mono">' + esc(note) + "</span>" : "") + "</div>" +
    (conn && conn.rationale ? '<p class="why">' + esc(conn.rationale) + "</p>" : "") +
    (conn ? chain(conn.path) : "") +
    (conn && conn.sharedWith && conn.sharedWith.length ? '<div class="tags">' + conn.sharedWith.map(function (s) { return '<span class="pill">' + esc(s) + "</span>"; }).join("") + "</div>" : "") +
    '<div class="path"><span title="' + esc(doc.path) + '">' + esc(doc.path) + '</span><button type="button" class="copy" data-copy="' + esc(doc.path) + '">Copy</button></div></article>';
}
function group(num, title, count, body) {
  return '<section class="group"><header><b>' + num + "</b><h3>" + esc(title) + '</h3><span class="mono">' + count + "</span></header>" + (body || '<div class="none">None</div>') + "</section>";
}
function renderReport() {
  var r = st.report, i = 0, sev = r.severity || "LOW", total = r.entityConnections.length + r.directlyReferenced.length;
  $("res-fact").textContent = total + " connected";
  var html = '<div class="sum ' + esc(r.severity || "") + '">' + (r.severity === "HIGH" ? '<div class="glow"></div>' : "") +
    '<div class="big">' + dotNum(total, { step: 5.2, r: 2.1, color: r.severity === "HIGH" ? "#ff4d00" : "#f2f2f2" }) + "</div><div>" +
    '<span class="chip ' + esc(sev) + '"' + (r.severity ? "" : ' style="display:none"') + "><i></i>" + esc(sev) + "</span><p>" + esc(r.summary.replace(/^(HIGH|MEDIUM|LOW) severity: /, "")) + "</p>" +
    '<p class="how">Matched by ' + (r.method === "extraction" ? "agent extraction" : "name scan") + (r.unmatched.length ? " / not in graph: " + esc(r.unmatched.join(", ")) : "") + "</p></div></div>";
  html += group("01", "Directly referenced", r.directlyReferenced.length, r.directlyReferenced.map(function (d) { return docCard(d.doc, d.connection, i++); }).join(""));
  html += group("02", "Entity connections", r.entityConnections.length, r.entityConnections.map(function (c) { return docCard(c.doc, c, i++); }).join(""));
  html += group("03", "Shared definitions", r.sharedDefinitions.length, r.sharedDefinitions.map(function (d) {
    return '<article class="card" style="--i:' + (i++) + '"><h4><span class="t">' + esc(d.entity) + "</span></h4><dl class=\"spec\"><dt>Defined in</dt><dd>" + esc(d.definedIn.map(function (x) { return x.path; }).join(", ")) + "</dd>" +
      "<dt>Fields</dt><dd>" + (d.attributes.length ? d.attributes.map(function (a) { return '<span class="pill">' + esc(a) + "</span> "; }).join("") : "-") + "</dd><dt>Used by</dt><dd>" + d.referencedIn.length + " PRD" + (d.referencedIn.length === 1 ? "" : "s") + "</dd></dl></article>";
  }).join(""));
  html += group("04", "Weakly related", r.weaklyRelated.length, r.weaklyRelated.map(function (w) { return docCard({ path: w.path, title: w.title }, null, i++, "similarity " + w.score); }).join(""));
  $("results").innerHTML = html;
  $("results").scrollTop = 0;
}

/* ---------- analyze ---------- */
function analyze() {
  var text = $("draft").value;
  $("msg").textContent = "";
  if (!text.trim()) { $("msg").textContent = "Paste the PRD text first."; $("draft").focus(); return; }
  setBusy(true);
  $("res-fact").textContent = "Working";
  $("results").innerHTML = '<div class="loading"><div class="skel"></div><div class="skel"></div><div class="skel"></div></div>';
  api("/api/analyze", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ project: $("project").value, text: text, path: $("dpath").value || undefined }) })
    .then(function (report) {
      st.report = report; st.selected = null; renderReport();
      var touched = {}; report.touched.forEach(function (t) { touched[t.id] = true; });
      if (report.touched.length) setView(neighborhood(Object.keys(touched)), touched); else showOverview();
    })
    .catch(function (e) { $("msg").textContent = e.message; renderEmptyResults(); })
    .then(function () { setBusy(false); });
}

/* ---------- graph model ---------- */
var view = { nodes: [], edges: [], byId: {} };
function showOverview() {
  var keep = {}, ids = [];
  st.data.nodes.forEach(function (n) { if ((n.type === "entity" || n.type === "document") && ids.length < 300) { keep[n.id] = true; ids.push(n.id); } });
  setView(ids, {});
}
function setView(ids, touched) {
  var set = {}; ids.forEach(function (id) { set[id] = true; });
  var n = 0;
  view.nodes = st.data.nodes.filter(function (x) { return set[x.id]; }).map(function (x) {
    var a = n++ * 2.399963, rad = 18 * Math.sqrt(n);
    return Object.assign({}, x, { touched: !!touched[x.id], x: Math.cos(a) * rad, y: Math.sin(a) * rad, vx: 0, vy: 0 });
  });
  view.byId = {}; view.nodes.forEach(function (x) { view.byId[x.id] = x; });
  view.edges = st.data.edges.filter(function (e) { return set[e.source] && set[e.target]; });
  st.selected = null; renderDetail(); renderLegend();
  $("fig-label").textContent = "Fig. 01 / " + view.nodes.length + " nodes / " + view.edges.length + " edges";
  layout();
}
function neighborhood(touchedIds) {
  var adj = {}, byId = {};
  st.data.nodes.forEach(function (n) { byId[n.id] = n; });
  st.data.edges.forEach(function (e) { (adj[e.source] = adj[e.source] || []).push(e.target); (adj[e.target] = adj[e.target] || []).push(e.source); });
  var seen = {}; touchedIds.forEach(function (id) { seen[id] = true; });
  var frontier = touchedIds.slice();
  for (var d = 0; d < 2; d++) {
    var next = [];
    frontier.forEach(function (id) {
      if (byId[id] && byId[id].type === "document") return;
      (adj[id] || []).forEach(function (o) { if (!seen[o]) { seen[o] = true; next.push(o); } });
    });
    frontier = next;
  }
  return Object.keys(seen);
}

/* ---------- force layout ---------- */
var cv = $("graph"), ctx = cv.getContext("2d");
var W = 0, H = 0, DPR = 1, raf = 0, ticks = 0, cam = { x: 0, y: 0, k: 1 }, drag = null, fitPending = false;
function vis(n) { return st.shown[n.type]; }
function layout() {
  cancelAnimationFrame(raf); ticks = 0; fitPending = true;
  if (REDUCED) { for (var i = 0; i < 300; i++) simStep(); fit(); draw(); return; }
  for (var j = 0; j < 40; j++) simStep();
  fit(); loop();
}
function loop() { simStep(); if (ticks % 3 === 0 && fitPending && ticks < 90) fit(); draw(); if (++ticks < 260) raf = requestAnimationFrame(loop); else fitPending = false; }
function simStep() {
  var ns = view.nodes.filter(vis), i, j;
  for (i = 0; i < ns.length; i++) for (j = i + 1; j < ns.length; j++) {
    var a = ns[i], b = ns[j], dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy + .01;
    if (d2 > 120000) continue;
    var d = Math.sqrt(d2), f = 2600 / d2; a.vx += dx / d * f; a.vy += dy / d * f; b.vx -= dx / d * f; b.vy -= dy / d * f;
  }
  view.edges.forEach(function (e) {
    var a = view.byId[e.source], b = view.byId[e.target]; if (!a || !b || !vis(a) || !vis(b)) return;
    var dx = b.x - a.x, dy = b.y - a.y, d = Math.sqrt(dx * dx + dy * dy) || 1, len = e.type === "HAS_ATTRIBUTE" ? 46 : 92, f = (d - len) * .02;
    a.vx += dx / d * f; a.vy += dy / d * f; b.vx -= dx / d * f; b.vy -= dy / d * f;
  });
  ns.forEach(function (n) { n.vx -= n.x * .004; n.vy -= n.y * .004; n.vx *= .82; n.vy *= .82; if (n !== drag) { n.x += n.vx; n.y += n.vy; } });
}
function fit() {
  var ns = view.nodes.filter(vis); if (!ns.length || !W) return;
  var x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  ns.forEach(function (n) { x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x); y1 = Math.max(y1, n.y); });
  var pad = 64, k = Math.min((W - pad * 2) / Math.max(x1 - x0, 60), (H - pad * 2) / Math.max(y1 - y0, 60), 1.6);
  cam.k = Math.max(.2, k); cam.x = W / 2 - (x0 + x1) / 2 * cam.k; cam.y = H / 2 - (y0 + y1) / 2 * cam.k;
}
function resize() {
  var r = cv.getBoundingClientRect(); DPR = window.devicePixelRatio || 1; W = r.width; H = r.height;
  cv.width = Math.max(1, Math.round(W * DPR)); cv.height = Math.max(1, Math.round(H * DPR)); ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  if (view.nodes.length) { fit(); draw(); }
}
if (window.ResizeObserver) new ResizeObserver(resize).observe($("stage")); else addEventListener("resize", resize);

/* ---------- drawing ---------- */
var EDGE = { DEFINES: [.42, 1.4, null], REFERENCES: [.26, 1, [5, 4]], CONSTRAINED_BY: [.36, 1.1, [2, 3]], HAS_ATTRIBUTE: [.14, 1, null], RELATES_TO: [.42, 1.2, null], LINKS_TO: [.18, 1, [5, 4]] };
function drawGrid() {
  var cell = 32 * cam.k; if (cell < 10) cell *= 4;
  var ox = ((cam.x % cell) + cell) % cell, oy = ((cam.y % cell) + cell) % cell;
  ctx.strokeStyle = "rgba(255,255,255,.045)"; ctx.lineWidth = 1; ctx.beginPath();
  for (var x = ox; x < W; x += cell) { ctx.moveTo(Math.round(x) + .5, 0); ctx.lineTo(Math.round(x) + .5, H); }
  for (var y = oy; y < H; y += cell) { ctx.moveTo(0, Math.round(y) + .5); ctx.lineTo(W, Math.round(y) + .5); }
  ctx.stroke();
}
function nodeRadius(n) { return (n.type === "entity" ? 8 : n.type === "document" ? 6 : n.type === "rule" ? 6 : 4) / Math.pow(cam.k, .35); }
function drawNode(n, r, active) {
  ctx.lineWidth = 1.4;
  if (n.type === "entity") { ctx.fillStyle = n.touched ? "#ff4d00" : "#f2f2f2"; ctx.beginPath(); ctx.arc(n.x, n.y, r, 0, 7); ctx.fill(); }
  else if (n.type === "attribute") { ctx.fillStyle = n.touched ? "#ff4d00" : "#8c8c8c"; ctx.beginPath(); ctx.arc(n.x, n.y, r, 0, 7); ctx.fill(); }
  else if (n.type === "rule") { ctx.fillStyle = "#0a0a0a"; ctx.strokeStyle = n.touched ? "#ff4d00" : "#bdbdbd"; ctx.beginPath(); ctx.moveTo(n.x, n.y - r); ctx.lineTo(n.x + r, n.y); ctx.lineTo(n.x, n.y + r); ctx.lineTo(n.x - r, n.y); ctx.closePath(); ctx.fill(); ctx.stroke(); }
  else { ctx.fillStyle = "#0a0a0a"; ctx.strokeStyle = n.touched ? "#ff4d00" : "#8c8c8c"; ctx.fillRect(n.x - r, n.y - r, r * 2, r * 2); ctx.strokeRect(n.x - r, n.y - r, r * 2, r * 2); }
  if (active) { ctx.strokeStyle = "#ff4d00"; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(n.x, n.y, r + 5, 0, 7); ctx.stroke(); }
}
function draw() {
  if (!W) return;
  ctx.clearRect(0, 0, W, H); drawGrid();
  var ns = view.nodes.filter(vis), touched = ns.filter(function (n) { return n.touched; });
  ctx.save(); ctx.translate(cam.x, cam.y); ctx.scale(cam.k, cam.k);
  if (touched.length) { // one soft glow behind the nodes the draft touches
    var gx = 0, gy = 0; touched.forEach(function (n) { gx += n.x; gy += n.y; }); gx /= touched.length; gy /= touched.length;
    var gr = 150 / Math.sqrt(cam.k), g = ctx.createRadialGradient(gx, gy, 0, gx, gy, gr);
    g.addColorStop(0, "rgba(255,77,0,.20)"); g.addColorStop(.55, "rgba(255,77,0,.05)"); g.addColorStop(1, "rgba(255,77,0,0)");
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(gx, gy, gr, 0, 7); ctx.fill();
  }
  var sel = st.selected;
  view.edges.forEach(function (e) {
    var a = view.byId[e.source], b = view.byId[e.target]; if (!a || !b || !vis(a) || !vis(b)) return;
    var s = EDGE[e.type] || [.2, 1, null], on = sel && (e.source === sel || e.target === sel);
    ctx.strokeStyle = on ? "rgba(255,77,0,.85)" : "rgba(255,255,255," + s[0] + ")"; ctx.lineWidth = (on ? 1.6 : s[1]) / Math.sqrt(cam.k);
    ctx.setLineDash(s[2] || []); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  });
  ctx.setLineDash([]);
  ns.forEach(function (n) { drawNode(n, nodeRadius(n), n.id === sel); });
  ctx.restore();
  ctx.font = "500 11px " + getComputedStyle(document.body).fontFamily; ctx.textBaseline = "middle";
  ns.forEach(function (n) {
    if (!(n.type === "entity" || n.touched || n.id === sel || n.id === st.hover)) return;
    var label = n.type === "document" ? (n.title || n.name) : n.name, text = short(label, 30);
    var x = n.x * cam.k + cam.x + nodeRadius(n) * cam.k + 7, y = n.y * cam.k + cam.y;
    ctx.lineWidth = 3; ctx.strokeStyle = "rgba(8,8,8,.9)"; ctx.strokeText(text, x, y);
    ctx.fillStyle = n.touched || n.id === sel ? "#ff8a52" : "#f2f2f2"; ctx.fillText(text, x, y);
  });
}

/* ---------- graph interaction ---------- */
function toWorld(ev) { var r = cv.getBoundingClientRect(); return { x: (ev.clientX - r.left - cam.x) / cam.k, y: (ev.clientY - r.top - cam.y) / cam.k }; }
function pick(ev) {
  var p = toWorld(ev), best = null, bd = Infinity, lim = Math.pow(12 / cam.k, 2);
  view.nodes.forEach(function (n) { if (!vis(n)) return; var d = (n.x - p.x) * (n.x - p.x) + (n.y - p.y) * (n.y - p.y); if (d < bd && d < lim) { bd = d; best = n; } });
  return best;
}
cv.addEventListener("pointerdown", function (ev) {
  cv.setPointerCapture(ev.pointerId); var n = pick(ev); cv.classList.add("grabbing");
  drag = n || { pan: true, sx: ev.clientX - cam.x, sy: ev.clientY - cam.y, cx: ev.clientX, cy: ev.clientY, moved: 0 };
  if (n) select(n.id);
});
cv.addEventListener("pointermove", function (ev) {
  var r = cv.getBoundingClientRect();
  if (drag && drag.pan) { drag.moved = Math.max(drag.moved, Math.abs(ev.clientX - drag.cx) + Math.abs(ev.clientY - drag.cy)); cam.x = ev.clientX - drag.sx; cam.y = ev.clientY - drag.sy; fitPending = false; draw(); return; }
  if (drag) { var p = toWorld(ev); drag.x = p.x; drag.y = p.y; if (REDUCED) { draw(); } else { cancelAnimationFrame(raf); ticks = Math.min(ticks, 200); loop(); } return; }
  var n = pick(ev), id = n ? n.id : null; if (id !== st.hover) { st.hover = id; cv.style.cursor = n ? "pointer" : ""; draw(); }
});
function endDrag(ev) { if (drag && drag.pan && ev && ev.type === "pointerup" && drag.moved < 4) select(null); drag = null; cv.classList.remove("grabbing"); }
cv.addEventListener("pointerup", endDrag); cv.addEventListener("pointercancel", endDrag);
cv.addEventListener("wheel", function (ev) {
  ev.preventDefault(); var r = cv.getBoundingClientRect(), mx = ev.clientX - r.left, my = ev.clientY - r.top;
  zoomAt(mx, my, ev.deltaY < 0 ? 1.12 : 1 / 1.12);
}, { passive: false });
function zoomAt(mx, my, f) {
  var k = Math.min(4, Math.max(.15, cam.k * f)); f = k / cam.k; cam.x = mx - (mx - cam.x) * f; cam.y = my - (my - cam.y) * f; cam.k = k; fitPending = false; draw();
}
$("z-in").onclick = function () { zoomAt(W / 2, H / 2, 1.3); };
$("z-out").onclick = function () { zoomAt(W / 2, H / 2, 1 / 1.3); };
$("z-fit").onclick = function () { fit(); draw(); };

function select(id) {
  st.selected = id; renderDetail(); draw();
  var n = id && view.byId[id];
  if (n && n.type === "document") focusCard(n.path);
}
function focusCard(path) {
  var cards = document.querySelectorAll("#results .card[data-path]"), found = null;
  cards.forEach(function (c) { var on = c.dataset.path === path; c.classList.toggle("hl", on); if (on) found = c; });
  if (found) found.scrollIntoView({ block: "center", behavior: REDUCED ? "auto" : "smooth" });
}
function renderDetail() {
  var el = $("detail"), n = st.selected && view.byId[st.selected];
  if (!n) { el.hidden = true; el.innerHTML = ""; return; }
  var deg = view.edges.filter(function (e) { return e.source === n.id || e.target === n.id; }).length, rows = "";
  if (n.dataType && n.dataType !== "unknown") rows += "<dt>Type</dt><dd>" + esc(n.dataType) + "</dd>";
  if (n.constraints && n.constraints.length) rows += "<dt>Rules</dt><dd>" + esc(n.constraints.join("; ")) + "</dd>";
  if (n.aliases && n.aliases.length) rows += "<dt>Also</dt><dd>" + esc(n.aliases.join(", ")) + "</dd>";
  if (n.platform) rows += "<dt>Platform</dt><dd>" + esc(n.platform) + (n.featureArea ? " / " + esc(n.featureArea) : "") + "</dd>";
  if (n.docType) rows += "<dt>Kind</dt><dd>" + esc(n.docType) + "</dd>";
  rows += "<dt>Links</dt><dd>" + deg + "</dd>";
  el.hidden = false;
  el.innerHTML = '<div class="mono" style="display:flex;gap:8px;align-items:center">' + glyph(n.type, 10) + esc(LABEL[n.type]) + "</div><h5>" + esc(n.type === "document" ? (n.title || n.name) : n.name) + "</h5>" +
    (n.description ? "<p>" + esc(n.description) + "</p>" : "") + (n.path ? '<p class="mono" style="text-transform:none">' + esc(n.path) + "</p>" : "") + '<dl class="spec">' + rows + "</dl>";
}
function renderLegend() {
  $("legend").innerHTML = TYPES.map(function (t) {
    return '<button type="button" class="tog" data-t="' + t + '" aria-pressed="' + st.shown[t] + '">' + glyph(t, 10) + LABEL[t] + "</button>";
  }).join("");
  document.querySelectorAll("#legend .tog").forEach(function (b) {
    b.onclick = function () { var t = b.dataset.t; st.shown[t] = !st.shown[t]; b.setAttribute("aria-pressed", String(st.shown[t])); if (st.selected && !vis(view.byId[st.selected])) select(null); draw(); };
  });
}

/* ---------- results interaction ---------- */
$("results").addEventListener("click", function (ev) {
  var copy = ev.target.closest && ev.target.closest(".copy");
  if (copy) {
    var done = function () { copy.textContent = "Copied"; setTimeout(function () { copy.textContent = "Copy"; }, 1200); };
    if (navigator.clipboard) navigator.clipboard.writeText(copy.dataset.copy).then(done, function () {}); return;
  }
  var h = ev.target.closest && ev.target.closest(".card h4"), card = h && h.parentElement;
  if (card && card.dataset.path) { select("doc:" + card.dataset.path); focusCard(card.dataset.path); }
});
$("results").addEventListener("pointermove", function (ev) {
  var card = ev.target.closest && ev.target.closest(".card"); if (!card) return;
  var r = card.getBoundingClientRect(); card.style.setProperty("--mx", ev.clientX - r.left + "px"); card.style.setProperty("--my", ev.clientY - r.top + "px");
});

/* ---------- draft ---------- */
$("draft").addEventListener("input", function () { var n = this.value ? this.value.split("\n").length : 0; $("draft-count").textContent = n + (n === 1 ? " line" : " lines"); });
$("go").onclick = analyze;
$("go-kbd").textContent = MAC ? "\u2318 Enter" : "Ctrl Enter";
addEventListener("keydown", function (ev) {
  if (erd.active) { if (ev.key === "Escape") { if (erd.sel) erdSelect(null); else if (erd.focus) { erd.focus = null; erdRender(); } } return; }
  if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") { ev.preventDefault(); analyze(); }
  else if (ev.key === "Escape" && st.selected) select(null);
});

/* ---------- ERD view (Cytoscape + dagre, served from /vendor, loaded on first use) ---------- */
var erd = { active: false, data: null, project: null, cy: null, loading: null, byId: {}, adj: {}, focus: null, depth: 1, fields: false, orphans: false, dir: "LR", sel: null, q: "", visible: {} };
function loadScript(src) {
  return new Promise(function (resolve, reject) {
    var s = document.createElement("script"); s.src = src; s.onload = resolve;
    s.onerror = function () { reject(new Error("Could not load " + src)); }; document.head.appendChild(s);
  });
}
function loadVendor() {
  // cytoscape-dagre registers itself when window.cytoscape exists, so the order matters.
  if (!erd.loading) erd.loading = loadScript("/vendor/cytoscape.js").then(function () { return loadScript("/vendor/cytoscape-dagre.js"); }).catch(function (e) { erd.loading = null; throw e; });
  return erd.loading;
}
function setTab(name) {
  erd.active = name === "erd";
  $("analyze-view").hidden = erd.active; $("erd-view").hidden = !erd.active;
  $("tab-analyze").setAttribute("aria-pressed", String(!erd.active)); $("tab-erd").setAttribute("aria-pressed", String(erd.active));
  try { history.replaceState(null, "", erd.active ? "#erd" : location.pathname + location.search); } catch (e) {}
  if (erd.active) openErd();
}
function openErd() {
  var project = $("project").value;
  if (!project) return;
  if (erd.data && erd.project === project) { if (erd.cy) { erd.cy.resize(); erd.cy.fit(undefined, 40); } return; }
  $("erd-fact").textContent = "Loading";
  Promise.all([loadVendor(), api("/api/erd?project=" + encodeURIComponent(project))]).then(function (r) {
    erd.data = r[1]; erd.project = project; erd.focus = null; erd.sel = null; erd.q = ""; $("erd-q").value = "";
    erd.byId = {}; erd.adj = {};
    erd.data.entities.forEach(function (e) { erd.byId[e.id] = e; erd.adj[e.id] = []; });
    erd.data.relations.forEach(function (rel) { erd.adj[rel.source].push(rel.target); if (rel.target !== rel.source) erd.adj[rel.target].push(rel.source); });
    if (!erd.cy) initCy();
    erdRender(); renderErdDetail();
  }).catch(function (e) { $("erd-fact").textContent = "Error"; $("erd-detail").innerHTML = '<div class="err">' + esc(e.message) + "</div>"; });
}
function initCy() {
  var mono = getComputedStyle(document.body).getPropertyValue("--mono").trim() || "monospace";
  erd.cy = cytoscape({
    container: $("cy"), minZoom: .1, maxZoom: 3, boxSelectionEnabled: false, autounselectify: true,
    style: [
      { selector: "node", style: { shape: "round-rectangle", "background-color": "#0f0f0f", "border-width": 1, "border-color": "#4a4a4a", label: "data(label)", color: "#f2f2f2", "font-family": mono, "font-size": 12, "text-wrap": "wrap", "text-valign": "center", "text-halign": "center", "text-justification": "left", width: "data(w)", height: "data(h)" } },
      { selector: "edge", style: { width: 1.2, "curve-style": "bezier", "line-color": "#5a5a5a", "target-arrow-shape": "none", "font-family": mono, "font-size": 10, color: "#bdbdbd", "text-rotation": "autorotate", "text-background-color": "#080808", "text-background-opacity": 1, "text-background-padding": "2px" } },
      { selector: "edge.lbl, edge.hv", style: { label: "data(label)", "text-max-width": "170px", "text-wrap": "ellipsis", "z-index": 10 } },
      { selector: "node.match", style: { "border-color": "#ff8a52", "border-width": 2 } },
      { selector: "node.sel", style: { "border-color": "#ff4d00", "border-width": 2, "background-color": "#1a0f0a" } },
      { selector: "edge.lbl", style: { "line-color": "#ff4d00", width: 1.8, color: "#ff8a52" } },
      { selector: ".dim", style: { opacity: .18 } }
    ]
  });
  erd.cy.on("tap", "node", function (ev) { erdSelect(ev.target.id()); });
  erd.cy.on("dbltap", "node", function (ev) { erdFocus(ev.target.id()); });
  erd.cy.on("tap", function (ev) { if (ev.target === erd.cy) erdSelect(null); });
  erd.cy.on("mouseover", "edge", function (ev) { ev.target.addClass("hv"); });
  erd.cy.on("mouseout", "edge", function (ev) { ev.target.removeClass("hv"); });
  erd.cy.on("mouseover", "node", function () { $("cy").style.cursor = "pointer"; });
  erd.cy.on("mouseout", "node", function () { $("cy").style.cursor = ""; });
}
function erdVisible() {
  var ids = {}, d = erd.data;
  if (erd.focus && erd.byId[erd.focus]) {
    ids[erd.focus] = true;
    var frontier = [erd.focus];
    for (var i = 0; i < erd.depth; i++) {
      var next = [];
      frontier.forEach(function (id) { erd.adj[id].forEach(function (o) { if (!ids[o]) { ids[o] = true; next.push(o); } }); });
      frontier = next;
    }
    return ids;
  }
  d.entities.forEach(function (e) { if (erd.orphans || erd.adj[e.id].length || !d.relations.length) ids[e.id] = true; });
  return ids;
}
function erdLabel(e) {
  if (!erd.fields) return e.name + (e.attributes.length ? "\n" + e.attributes.length + (e.attributes.length === 1 ? " field" : " fields") : "");
  var rows = e.attributes.slice(0, 10).map(function (a) { return short(a.type, 12) + "  " + short(a.name, 28); });
  if (e.attributes.length > 10) rows.push("+" + (e.attributes.length - 10) + " more");
  return e.name + "\n" + "\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500" + (rows.length ? "\n" + rows.join("\n") : "\nno fields listed");
}
function erdRender() {
  var ids = erd.visible = erdVisible(), els = [], n = 0, m = 0;
  erd.data.entities.forEach(function (e) { if (ids[e.id]) { n++; var lab = erdLabel(e), lines = lab.split("\n"); els.push({ group: "nodes", data: { id: e.id, label: lab, w: Math.max.apply(null, lines.map(function (l) { return l.length; })) * 7.4 + 32, h: lines.length * 16 + 26 } }); } });
  erd.data.relations.forEach(function (r, i) { if (ids[r.source] && ids[r.target]) { m++; els.push({ group: "edges", data: { id: "r" + i, source: r.source, target: r.target, label: short(r.label, 48) } }); } });
  var cy = erd.cy;
  cy.batch(function () { cy.elements().remove(); cy.add(els); });
  cy.resize();
  cy.layout({ name: "dagre", rankDir: erd.dir, nodeSep: 36, rankSep: erd.fields ? 90 : 70, edgeSep: 12, fit: true, padding: 64, animate: false }).run();
  var hidden = erd.data.entities.length - n;
  $("erd-count").textContent = erd.data.entities.length + " total";
  $("erd-fact").textContent = n + " shown / " + m + " links" + (erd.focus ? "" : hidden ? " / " + hidden + " unlinked hidden" : "");
  $("erd-fields").setAttribute("aria-pressed", String(erd.fields)); $("erd-orphans").setAttribute("aria-pressed", String(erd.orphans || !!erd.focus));
  $("erd-dir").textContent = erd.dir === "LR" ? "Left to right" : "Top to bottom";
  $("erd-depth").hidden = !erd.focus; $("erd-all").hidden = !erd.focus;
  document.querySelectorAll("#erd-depth button").forEach(function (b) { b.setAttribute("aria-pressed", String(Number(b.dataset.d) === erd.depth)); });
  var base = "/api/erd.mmd?project=" + encodeURIComponent(erd.project);
  $("erd-mmd").href = erd.focus && erd.byId[erd.focus] ? base + "&entity=" + encodeURIComponent(erd.byId[erd.focus].name) + "&depth=" + erd.depth : base;
  erdMark(); renderErdList();
}
function erdMark() {
  var cy = erd.cy, q = erd.q.trim().toLowerCase();
  cy.elements().removeClass("dim sel lbl match");
  if (q) cy.nodes().forEach(function (nd) { if (erdMatches(erd.byId[nd.id()], q)) nd.addClass("match"); });
  var node = erd.sel && cy.getElementById(erd.sel);
  if (node && node.nonempty()) {
    cy.elements().not(node.closedNeighborhood()).addClass("dim");
    node.addClass("sel"); node.connectedEdges().addClass("lbl");
  }
}
function erdMatches(e, q) {
  return e.name.toLowerCase().indexOf(q) >= 0 || e.aliases.some(function (a) { return a.toLowerCase().indexOf(q) >= 0; });
}
function renderErdList() {
  var q = erd.q.trim().toLowerCase(), rows = erd.data.entities.filter(function (e) { return !q || erdMatches(e, q); });
  $("erd-list").innerHTML = rows.length ? '<ul class="erd-list">' + rows.slice(0, 500).map(function (e) {
    var cls = "erd-item" + (e.id === erd.sel ? " on" : "") + (erd.visible[e.id] ? "" : " off");
    return '<li><button type="button" class="' + cls + '" data-id="' + esc(e.id) + '"><span class="n">' + esc(e.name) + '</span><span class="mono">' + e.attributes.length + "f / " + erd.adj[e.id].length + "l</span></button></li>";
  }).join("") + "</ul>" : '<div class="none">No match</div>';
}
function erdSelect(id, center) {
  if (id && !erd.byId[id]) id = null;
  if (id && !erd.visible[id]) { erd.sel = id; erdFocus(id); return; }
  erd.sel = id; erdMark(); renderErdList(); renderErdDetail();
  if (id && center) { var nd = erd.cy.getElementById(id); if (nd.nonempty()) erd.cy.animate({ center: { eles: nd } }, { duration: REDUCED ? 0 : 200 }); }
}
function erdFocus(id) {
  erd.focus = id; erd.sel = id; erdRender(); renderErdDetail();
}
function renderErdDetail() {
  var el = $("erd-detail"), e = erd.sel && erd.byId[erd.sel];
  $("erd-sel").textContent = e ? "1 selected" : "-";
  if (!e) { el.innerHTML = '<div class="empty"><h3>Pick an entity<span>to see its fields and rules.</span></h3><ol class="steps"><li><b>01</b><span><em>Click</em> an entity in the diagram or the list.</span></li><li><b>02</b><span><em>Double-click</em> it to focus on it and its neighbors.</span></li><li><b>03</b><span>Turn on <em>Fields</em> to draw columns inside each box.</span></li></ol></div>'; return; }
  var rel = [];
  erd.data.relations.forEach(function (r) {
    if (r.source === e.id) rel.push({ id: r.target, label: r.label, out: true });
    else if (r.target === e.id) rel.push({ id: r.source, label: r.label, out: false });
  });
  var h = '<div class="mono" style="display:flex;gap:8px;align-items:center">' + glyph("entity", 10) + "Entity</div><h5>" + esc(e.name) + "</h5>" +
    (e.aliases.length ? '<p class="why">Also called: ' + esc(e.aliases.join(", ")) + "</p>" : "") +
    '<div class="acts"><button type="button" class="tog" data-act="focus"' + (erd.focus === e.id ? " hidden" : "") + '>Focus on this</button></div>';
  h += "<h6>Fields<span>" + e.attributes.length + "</span></h6>";
  h += e.attributes.length ? '<table class="ftab">' + e.attributes.map(function (a) { return "<tr><td>" + esc(a.name) + '</td><td class="ty">' + esc(a.type) + '</td><td class="cs">' + esc(a.constraints.join("; ")) + "</td></tr>"; }).join("") + "</table>" : '<div class="none">None listed</div>';
  h += "<h6>Relationships<span>" + rel.length + "</span></h6>";
  h += rel.length ? '<ul class="plist">' + rel.map(function (r) { var o = erd.byId[r.id]; return '<li><span class="ed">' + (r.out ? "\u2192" : "\u2190") + '</span><button type="button" data-id="' + esc(r.id) + '">' + esc(o.name) + "</button> " + esc(r.label) + "</li>"; }).join("") + "</ul>" : '<div class="none">None</div>';
  if (e.rules.length) h += "<h6>Rules<span>" + e.rules.length + '</span></h6><ul class="plist">' + e.rules.map(function (r) { return "<li>" + esc(r) + "</li>"; }).join("") + "</ul>";
  h += "<h6>Defined in<span>" + e.definedIn.length + "</span></h6>" + pathList(e.definedIn);
  h += "<h6>Referenced in<span>" + e.referencedIn.length + "</span></h6>" + pathList(e.referencedIn);
  el.innerHTML = h;
}
function pathList(paths) { return paths.length ? '<ul class="plist">' + paths.map(function (p) { return "<li>" + esc(p) + "</li>"; }).join("") + "</ul>" : '<div class="none">None</div>'; }

$("tab-analyze").onclick = function () { setTab("analyze"); };
$("tab-erd").onclick = function () { setTab("erd"); };
$("erd-list").addEventListener("click", function (ev) { var b = ev.target.closest && ev.target.closest("[data-id]"); if (b) erdSelect(b.dataset.id, true); });
$("erd-detail").addEventListener("click", function (ev) {
  var b = ev.target.closest && ev.target.closest("button"); if (!b) return;
  if (b.dataset.act === "focus" && erd.sel) erdFocus(erd.sel); else if (b.dataset.id) erdSelect(b.dataset.id, true);
});
$("erd-q").addEventListener("input", function () {
  erd.q = this.value; if (!erd.data) return; erdMark(); renderErdList();
});
$("erd-q").addEventListener("keydown", function (ev) {
  if (ev.key !== "Enter" || !erd.data) return;
  var q = erd.q.trim().toLowerCase(), hit = q && erd.data.entities.filter(function (e) { return erdMatches(e, q); })[0];
  if (hit) { ev.preventDefault(); erdSelect(hit.id, true); }
});
$("erd-fields").onclick = function () { erd.fields = !erd.fields; if (erd.data) erdRender(); };
$("erd-orphans").onclick = function () { if (erd.focus) return; erd.orphans = !erd.orphans; if (erd.data) erdRender(); };
$("erd-dir").onclick = function () { erd.dir = erd.dir === "LR" ? "TB" : "LR"; if (erd.data) erdRender(); };
$("erd-all").onclick = function () { erd.focus = null; erdRender(); };
$("erd-depth").addEventListener("click", function (ev) { var b = ev.target.closest && ev.target.closest("button"); if (b) { erd.depth = Number(b.dataset.d); erdRender(); } });
$("erd-png").onclick = function () {
  if (!erd.cy) return;
  var a = document.createElement("a"); a.href = erd.cy.png({ full: true, scale: 2, bg: "#0a0a0a" }); a.download = "erd.png"; a.click();
};
$("ez-in").onclick = function () { if (erd.cy) erd.cy.zoom({ level: erd.cy.zoom() * 1.3, renderedPosition: { x: erd.cy.width() / 2, y: erd.cy.height() / 2 } }); };
$("ez-out").onclick = function () { if (erd.cy) erd.cy.zoom({ level: erd.cy.zoom() / 1.3, renderedPosition: { x: erd.cy.width() / 2, y: erd.cy.height() / 2 } }); };
$("ez-fit").onclick = function () { if (erd.cy) erd.cy.fit(undefined, 40); };
if (window.ResizeObserver) new ResizeObserver(function () { if (erd.cy && erd.active) erd.cy.resize(); }).observe($("erd-stage"));

renderEmptyResults();
resize();
if (location.hash === "#erd") setTab("erd");
loadProjects().catch(function (e) { setLed("warn", "Error"); $("msg").textContent = e.message; });

(function () {
  var MIN = 200;
  function setup(mainId, key, ids) {
    var main = $(mainId), w = { a: 0, c: 0 };
    try { var sv = JSON.parse(localStorage.getItem(key) || "null"); if (sv) { w.a = +sv.a || 0; w.c = +sv.c || 0; } } catch (e) {}
    function apply() {
      ["a", "c"].forEach(function (k) { if (w[k]) main.style.setProperty("--w-" + k, w[k] + "px"); });
    }
    function save() { try { localStorage.setItem(key, JSON.stringify(w)); } catch (e) {} }
    function wire(id, k, o, sign) {
      var g = $(id);
      function cur() { return w[k] || g.parentNode.getBoundingClientRect().width; }
      function other() { return w[o] || main.children[k === "a" ? 2 : 0].getBoundingClientRect().width; }
      function set(v) { w[k] = Math.max(MIN, Math.min(v, main.clientWidth - other() - 300)); apply(); }
      g.addEventListener("pointerdown", function (e) {
        e.preventDefault(); g.setPointerCapture(e.pointerId); g.classList.add("on");
        var x0 = e.clientX, w0 = cur();
        function mv(ev) { set(w0 + sign * (ev.clientX - x0)); }
        function up() { g.classList.remove("on"); g.removeEventListener("pointermove", mv); g.removeEventListener("pointerup", up); g.removeEventListener("pointercancel", up); save(); }
        g.addEventListener("pointermove", mv); g.addEventListener("pointerup", up); g.addEventListener("pointercancel", up);
      });
      g.addEventListener("keydown", function (e) {
        var d = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
        if (!d) return;
        e.preventDefault(); set(cur() + sign * d * (e.shiftKey ? 80 : 20)); save();
      });
      g.addEventListener("dblclick", function () { w[k] = 0; main.style.removeProperty("--w-" + k); save(); });
    }
    wire(ids[0], "a", "c", 1);
    wire(ids[1], "c", "a", -1);
    apply();
  }
  setup("erd-view", "docnexus.erd.widths", ["grip-a-erd", "grip-c-erd"]);
  setup("analyze-view", "docnexus.analyze.widths", ["grip-a-an", "grip-c-an"]);
})();
</script>
</body>
</html>`;
