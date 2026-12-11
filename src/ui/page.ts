/** Single-file browser UI. No external requests: the force layout is drawn on a canvas by hand. */
export const PAGE = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>DocNexus</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { --bg:#14161a; --panel:#1b1e24; --line:#2a2e36; --fg:#e6e8eb; --dim:#8b93a1; --accent:#4aa3ff; }
  * { box-sizing: border-box; }
  body { margin:0; font:14px/1.45 system-ui, sans-serif; background:var(--bg); color:var(--fg); height:100vh; display:flex; flex-direction:column; }
  header { display:flex; gap:12px; align-items:center; padding:8px 14px; border-bottom:1px solid var(--line); background:var(--panel); }
  header h1 { font-size:15px; margin:0; letter-spacing:.3px; }
  header .status { color:var(--dim); flex:1; }
  header .stale { color:#f0b429; }
  select, button, input, textarea { background:#23272f; color:var(--fg); border:1px solid var(--line); border-radius:6px; padding:6px 10px; font:inherit; }
  button { cursor:pointer; } button.primary { background:var(--accent); color:#06111f; border-color:var(--accent); font-weight:600; }
  button:disabled { opacity:.5; cursor:default; }
  main { flex:1; display:grid; grid-template-columns:30% 40% 30%; min-height:0; }
  section.pane { border-right:1px solid var(--line); overflow:auto; padding:12px; min-height:0; }
  section.pane:last-child { border-right:0; padding:0; position:relative; overflow:hidden; }
  textarea { width:100%; height:55vh; resize:vertical; font:13px/1.4 ui-monospace, monospace; }
  input[type=text] { width:100%; margin:8px 0; }
  label { color:var(--dim); font-size:12px; }
  details { margin-bottom:12px; } summary { cursor:pointer; font-weight:600; padding:4px 0; }
  .card { border:1px solid var(--line); background:var(--panel); border-radius:8px; padding:10px; margin:8px 0; }
  .card.hl { outline:2px solid var(--accent); }
  .card h4 { margin:0 0 4px; font-size:14px; cursor:pointer; }
  .crumb { color:var(--dim); font-size:12px; }
  .badge { display:inline-block; padding:1px 8px; border-radius:10px; font-size:11px; font-weight:700; margin-right:6px; color:#0b0d10; }
  .LOW { background:#4cc38a; } .MEDIUM { background:#f0b429; } .HIGH { background:#ff6b6b; }
  .plat { background:#3a4150; color:var(--fg); }
  .pill { display:inline-block; background:#2b3140; border-radius:10px; padding:0 8px; margin:2px 4px 2px 0; font-size:12px; }
  .path { color:var(--dim); font-size:12px; margin-top:4px; word-break:break-word; }
  .why { margin-top:4px; }
  canvas { width:100%; height:100%; display:block; }
  #filters { position:absolute; top:8px; left:8px; background:#14161acc; border:1px solid var(--line); border-radius:6px; padding:6px 8px; font-size:12px; }
  #filters label { display:block; color:var(--fg); }
  #tip { position:absolute; pointer-events:none; background:#000c; padding:4px 8px; border-radius:4px; font-size:12px; display:none; max-width:300px; }
  .empty { color:var(--dim); padding:20px 0; } .err { color:#ff8080; white-space:pre-wrap; }
</style>
</head>
<body>
<header>
  <h1>DocNexus</h1>
  <select id="project" title="Project"></select>
  <span class="status" id="status">loading…</span>
</header>
<main>
  <section class="pane">
    <label for="draft">Paste a new or modified PRD</label>
    <textarea id="draft" placeholder="# My PRD&#10;..."></textarea>
    <label for="dpath">Where will this PRD live? (optional, path relative to the project folder)</label>
    <input type="text" id="dpath" placeholder="business-requirements/…/my-prd.md">
    <button class="primary" id="go">Analyze</button>
    <div id="msg" class="err"></div>
  </section>
  <section class="pane" id="results"><div class="empty">Paste a PRD and press Analyze.</div></section>
  <section class="pane">
    <canvas id="graph"></canvas>
    <div id="filters"></div>
    <div id="tip"></div>
  </section>
</main>
<script>
"use strict";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[c]);
const COLORS = { entity:"#4aa3ff", attribute:"#27c4b0", rule:"#f0b429", document:"#8b93a1" };
const EDGE_W = { DEFINES:3, REFERENCES:2, CONSTRAINED_BY:2, HAS_ATTRIBUTE:1, RELATES_TO:1, LINKS_TO:1 };
let data = null, report = null, view = { nodes:[], edges:[] };
const shown = { entity:true, attribute:true, rule:true, document:true };

async function api(path, opts) {
  const res = await fetch(path, opts);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || res.statusText);
  return body;
}

async function loadProjects() {
  const { projects } = await api("/api/projects");
  const sel = $("project");
  sel.innerHTML = projects.map((p) => '<option value="' + esc(p.name) + '">' + esc(p.name) + "</option>").join("");
  if (!projects.length) { $("status").textContent = "No projects registered. Run docnexus init in your PRD folder, then ask your agent to index it."; return; }
  sel.onchange = loadGraph;
  await loadGraph();
}

async function loadGraph() {
  report = null;
  $("results").innerHTML = '<div class="empty">Paste a PRD and press Analyze.</div>';
  data = await api("/api/graph?project=" + encodeURIComponent($("project").value));
  const c = data.meta.counts;
  $("status").innerHTML = esc(c.docs + " docs → " + c.entities + " entities → " + c.edges + " edges") +
    (data.stale ? ' <span class="stale">· stale: ' + esc(JSON.stringify(data.stale)) + " (ask your agent to refresh the index)</span>" : "");
  showOverview();
}

function showOverview() {
  const keep = new Set(data.nodes.filter((n) => n.type === "entity" || n.type === "document").slice(0, 300).map((n) => n.id));
  setView([...keep], new Set());
}

function setView(ids, touched) {
  const set = new Set(ids);
  view.nodes = data.nodes.filter((n) => set.has(n.id)).map((n, i) => ({
    ...n, touched: touched.has(n.id), x: 200 + Math.cos(i) * 150 + Math.random() * 20, y: 200 + Math.sin(i) * 150 + Math.random() * 20, vx: 0, vy: 0,
  }));
  view.edges = data.edges.filter((e) => set.has(e.source) && set.has(e.target));
  buildFilters(); restart();
}

function neighborhood(touchedIds) {
  const adj = new Map();
  for (const e of data.edges) {
    if (!adj.has(e.source)) adj.set(e.source, []); if (!adj.has(e.target)) adj.set(e.target, []);
    adj.get(e.source).push(e.target); adj.get(e.target).push(e.source);
  }
  const byId = new Map(data.nodes.map((n) => [n.id, n]));
  const seen = new Set(touchedIds); let frontier = [...touchedIds];
  for (let d = 0; d < 2; d++) {
    const next = [];
    for (const id of frontier) {
      if (byId.get(id)?.type === "document") continue;
      for (const o of adj.get(id) || []) if (!seen.has(o)) { seen.add(o); next.push(o); }
    }
    frontier = next;
  }
  return [...seen];
}

$("go").onclick = async () => {
  $("msg").textContent = ""; $("go").disabled = true; $("go").textContent = "Analyzing…";
  try {
    report = await api("/api/analyze", { method:"POST", headers:{ "content-type":"application/json" },
      body: JSON.stringify({ project: $("project").value, text: $("draft").value, path: $("dpath").value || undefined }) });
    renderReport();
    const touched = new Set(report.touched.map((t) => t.id));
    if (touched.size) setView(neighborhood([...touched]), touched);
  } catch (e) { $("msg").textContent = e.message; }
  finally { $("go").disabled = false; $("go").textContent = "Analyze"; }
};

function card(doc, extra) {
  const c = extra.conn;
  return '<div class="card" data-path="' + esc(doc.path) + '">' +
    "<h4>" + (c ? '<span class="badge ' + c.severity + '" title="' + esc(c.rationale) + '">' + c.severity + "</span>" : "") + esc(doc.title) + "</h4>" +
    '<div class="crumb">' + esc([doc.platform, doc.featureArea].filter(Boolean).join(" / ")) + ' <span class="badge plat">' + esc(doc.platform || "shared") + "</span></div>" +
    (c ? '<div class="why">' + esc(c.rationale) + "</div>" : "") +
    (c ? '<div class="path">via ' + c.path.map((s) => esc(s.from + " —" + s.edge + "→ " + s.to)).join("<br>↳ ") + "</div>" : "") +
    (c && c.sharedWith ? "<div>" + c.sharedWith.map((s) => '<span class="pill">' + esc(s) + "</span>").join("") + "</div>" : "") +
    (extra.note ? '<div class="path">' + esc(extra.note) + "</div>" : "") +
    '<div class="path">' + esc(doc.path) + "</div></div>";
}

function renderReport() {
  const r = report;
  const sec = (title, n, html) => "<details open><summary>" + esc(title) + " (" + n + ")</summary>" + (html || '<div class="empty">None</div>') + "</details>";
  $("results").innerHTML =
    "<p><strong>" + esc(r.summary) + "</strong><br><span class='crumb'>Matched by " + esc(r.method === "llm" ? "LLM extraction" : "name scan") +
    (r.unmatched.length ? "; not in graph: " + esc(r.unmatched.join(", ")) : "") + "</span></p>" +
    sec("Directly Referenced", r.directlyReferenced.length, r.directlyReferenced.map((d) => card(d.doc, { conn: d.connection })).join("")) +
    sec("Entity Connections", r.entityConnections.length, r.entityConnections.map((c) => card(c.doc, { conn: c })).join("")) +
    sec("Shared Definitions", r.sharedDefinitions.length, r.sharedDefinitions.map((d) =>
      '<div class="card"><h4>' + esc(d.entity) + '</h4><div class="path">Defined in ' + esc(d.definedIn.map((x) => x.path).join(", ")) +
      "</div><div>" + d.attributes.map((a) => '<span class="pill">' + esc(a) + "</span>").join("") + '</div><div class="path">Referenced by ' + d.referencedIn.length + " docs</div></div>").join("")) +
    sec("Weakly Related", r.weaklyRelated.length, r.weaklyRelated.map((w) => card({ path:w.path, title:w.title }, { note:"text similarity " + w.score })).join(""));
  document.querySelectorAll("#results .card h4").forEach((h) => h.onclick = () => focusNode("doc:" + h.parentElement.dataset.path));
}

function focusCard(path) {
  document.querySelectorAll("#results .card").forEach((c) => c.classList.toggle("hl", c.dataset.path === path));
  const el = document.querySelector('#results .card[data-path="' + CSS.escape(path) + '"]');
  if (el) el.scrollIntoView({ block:"center", behavior:"smooth" });
}
function focusNode(id) { selected = id; draw(); }

// ---- force layout on canvas ----
const cv = $("graph"), ctx = cv.getContext("2d");
let W = 0, H = 0, raf = 0, ticks = 0, selected = null, hover = null, pan = { x:0, y:0, k:1 }, drag = null;

function resize() { const r = cv.parentElement.getBoundingClientRect(); const dpr = devicePixelRatio || 1; W = r.width; H = r.height; cv.width = W * dpr; cv.height = H * dpr; ctx.setTransform(dpr,0,0,dpr,0,0); draw(); }
addEventListener("resize", resize);

function restart() { ticks = 0; cancelAnimationFrame(raf); pan = { x:0, y:0, k:1 }; step(); }
function visible(n) { return shown[n.type]; }

function step() {
  const ns = view.nodes.filter(visible); const idx = new Map(ns.map((n) => [n.id, n]));
  const cx = W / 2, cy = H / 2;
  for (let i = 0; i < ns.length; i++) for (let j = i + 1; j < ns.length; j++) {
    const a = ns[i], b = ns[j]; let dx = a.x - b.x, dy = a.y - b.y, d2 = dx*dx + dy*dy + 0.01;
    if (d2 > 90000) continue; const f = 1800 / d2, d = Math.sqrt(d2);
    a.vx += dx / d * f; a.vy += dy / d * f; b.vx -= dx / d * f; b.vy -= dy / d * f;
  }
  for (const e of view.edges) {
    const a = idx.get(e.source), b = idx.get(e.target); if (!a || !b) continue;
    const dx = b.x - a.x, dy = b.y - a.y, d = Math.sqrt(dx*dx + dy*dy) || 1, f = (d - 70) * 0.02;
    a.vx += dx / d * f; a.vy += dy / d * f; b.vx -= dx / d * f; b.vy -= dy / d * f;
  }
  for (const n of ns) { n.vx += (cx - n.x) * 0.004; n.vy += (cy - n.y) * 0.004; n.vx *= 0.85; n.vy *= 0.85; if (n !== drag) { n.x += n.vx; n.y += n.vy; } }
  draw();
  if (++ticks < 300) raf = requestAnimationFrame(step);
}

function draw() {
  ctx.clearRect(0, 0, W, H); ctx.save(); ctx.translate(pan.x, pan.y); ctx.scale(pan.k, pan.k);
  const idx = new Map(view.nodes.filter(visible).map((n) => [n.id, n]));
  for (const e of view.edges) {
    const a = idx.get(e.source), b = idx.get(e.target); if (!a || !b) continue;
    ctx.strokeStyle = "#3a4150"; ctx.lineWidth = EDGE_W[e.type] || 1; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  }
  for (const n of idx.values()) {
    const r = n.type === "entity" ? 8 : n.type === "document" ? 6 : 4.5;
    ctx.fillStyle = n.touched ? "#ff5fa2" : COLORS[n.type]; ctx.beginPath(); ctx.arc(n.x, n.y, r, 0, 7); ctx.fill();
    if (n.id === selected) { ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; ctx.stroke(); }
    if (n.type === "entity" || n.touched || n.id === hover) { ctx.fillStyle = "#e6e8eb"; ctx.font = "11px system-ui"; ctx.fillText(n.name.slice(0, 28), n.x + r + 3, n.y + 4); }
  }
  ctx.restore();
}

function pick(ev) {
  const r = cv.getBoundingClientRect(), x = (ev.clientX - r.left - pan.x) / pan.k, y = (ev.clientY - r.top - pan.y) / pan.k;
  let best = null, bd = 144; for (const n of view.nodes.filter(visible)) { const d = (n.x - x) ** 2 + (n.y - y) ** 2; if (d < bd) { bd = d; best = n; } } return best;
}
cv.onmousedown = (ev) => { const n = pick(ev); drag = n || { pan:true, sx:ev.clientX - pan.x, sy:ev.clientY - pan.y }; if (n) { selected = n.id; if (n.type === "document") focusCard(n.path); } };
addEventListener("mouseup", () => { drag = null; });
cv.onmousemove = (ev) => {
  const r = cv.getBoundingClientRect();
  if (drag && drag.pan) { pan.x = ev.clientX - drag.sx; pan.y = ev.clientY - drag.sy; draw(); return; }
  if (drag) { drag.x = (ev.clientX - r.left - pan.x) / pan.k; drag.y = (ev.clientY - r.top - pan.y) / pan.k; if (ticks >= 300) { ticks = 200; step(); } return; }
  const n = pick(ev); hover = n ? n.id : null; const tip = $("tip");
  if (n) { tip.style.display = "block"; tip.style.left = ev.clientX - r.left + 12 + "px"; tip.style.top = ev.clientY - r.top + 12 + "px";
    tip.textContent = n.type + ": " + (n.description || n.title || n.name) + (n.constraints && n.constraints.length ? " [" + n.constraints.join(", ") + "]" : ""); }
  else tip.style.display = "none";
  draw();
};
cv.onwheel = (ev) => { ev.preventDefault(); const k = Math.min(4, Math.max(0.25, pan.k * (ev.deltaY < 0 ? 1.1 : 0.9))); pan.k = k; draw(); };

function buildFilters() {
  $("filters").innerHTML = Object.keys(COLORS).map((t) =>
    '<label><input type="checkbox" data-t="' + t + '"' + (shown[t] ? " checked" : "") + '> <span style="color:' + COLORS[t] + '">●</span> ' + t + "</label>").join("") +
    '<label><span style="color:#ff5fa2">●</span> touched by draft</label>';
  document.querySelectorAll("#filters input").forEach((i) => i.onchange = () => { shown[i.dataset.t] = i.checked; draw(); });
}

resize();
loadProjects().catch((e) => { $("status").textContent = e.message; });
</script>
</body>
</html>`;
