const REPO = "xKotelek/status";
const RAW = `https://raw.githubusercontent.com/${REPO}/master`;
const DAYS = 90;

const GROUPS = [
  {
    name: "quickshop",
    url: "https://quickshop.kotelek.dev",
    services: [
      { slug: "quickshop", label: "Storefronts and dashboard", live: "https://quickshop.kotelek.dev/" },
      { slug: "quickshop-api", label: "API", live: "https://quickshop.kotelek.dev/api/health", health: true },
      { slug: "custom-store-domains", label: "Custom store domains", live: "https://domains.quickshop.kotelek.dev/healthz" },
    ],
  },
  {
    name: "quickpay",
    url: "https://quickpay.kotelek.dev",
    services: [
      { slug: "quickpay", label: "Checkout and dashboard", live: "https://quickpay.kotelek.dev/" },
      { slug: "quickpay-api", label: "API", live: "https://quickpay.kotelek.dev/api/health", health: true },
    ],
  },
];

const STATE_TEXT = { up: "Operational", degraded: "Degraded", down: "Outage" };
const dayKey = (date) => date.toISOString().slice(0, 10);
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};

async function getJson(url) {
  const res = await fetch(`${url}${url.includes("?") ? "&" : "?"}t=${Date.now()}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

async function getHistory(slug) {
  try {
    const res = await fetch(`${RAW}/history/${slug}.yml?t=${Date.now()}`, { cache: "no-store" });
    const text = await res.text();
    const pick = (key) => (text.match(new RegExp(`^${key}: (.+)$`, "m")) || [])[1];
    return { lastUpdated: pick("lastUpdated"), startTime: pick("startTime") };
  } catch {
    return {};
  }
}

// The GitHub API allows 60 unauthenticated requests an hour per address. The page refreshes every
// minute, so asking GitHub on every refresh used up that allowance within half an hour, after which
// the page fell back to the time of the last status change. Answers are kept in the browser and asked
// for again only every few minutes (GitHub's data changes only when a scheduled run finishes), and the
// last answer is used whenever GitHub refuses.
const GITHUB_MAX_AGE_MS = 10 * 60 * 1000;

function readCache(key) {
  try {
    const cached = JSON.parse(localStorage.getItem(key) || "null");
    return cached && "data" in cached ? cached : null;
  } catch {
    return null;
  }
}

async function githubJson(url, key) {
  const cached = readCache(key);
  if (cached && Date.now() - cached.at < GITHUB_MAX_AGE_MS) return cached.data;
  try {
    const data = await getJson(url);
    try {
      localStorage.setItem(key, JSON.stringify({ at: Date.now(), data }));
    } catch {}
    return data;
  } catch (error) {
    if (cached) return cached.data;
    throw error;
  }
}

async function lastCheck() {
  try {
    const data = await githubJson(`https://api.github.com/repos/${REPO}/actions/workflows/uptime.yml/runs?status=success&per_page=1`, "status:runs");
    return data.workflow_runs?.[0]?.updated_at;
  } catch {
    try {
      // Written by earlier versions of this page.
      return localStorage.getItem("status:last-check") || undefined;
    } catch {
      return undefined;
    }
  }
}

// Upptime writes a history file only when a status changes, so without the run time the newest
// file says when something last changed, not when the last check ran.
function scheduleLine(checked, changed) {
  const latestChange = changed.filter(Boolean).sort((a, b) => new Date(a) - new Date(b)).pop();
  if (checked && (!latestChange || new Date(checked) >= new Date(latestChange))) {
    return { hero: `Full scheduled check ${relative(checked)}.`, footer: `History from the scheduled check ${relative(checked)}` };
  }
  if (latestChange) {
    return { hero: `Last status change recorded ${relative(latestChange)}.`, footer: `History updated ${relative(latestChange)}` };
  }
  return { hero: "", footer: "" };
}

// A check from the visitor's browser, between the scheduled runs. Health endpoints answer
// with CORS and report their database; the other addresses only show they are reachable.
const LIVE_TIMEOUT_MS = 8000;
const SLOW_MS = 3000;

async function timed(url, init) {
  const started = performance.now();
  const response = await fetch(`${url}${url.includes("?") ? "&" : "?"}t=${Date.now()}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(LIVE_TIMEOUT_MS),
    ...init,
  });
  return { response, ms: Math.round(performance.now() - started) };
}

async function liveCheck(service) {
  if (!service.live) return null;
  try {
    if (service.health) {
      try {
        const { response, ms } = await timed(service.live);
        const body = await response.json().catch(() => ({}));
        if (response.ok && body.status === "ok") return { state: ms > SLOW_MS ? "degraded" : "up", ms, text: "API and database answer" };
        return { state: "degraded", ms, text: "The API answers but reports a problem" };
      } catch (error) {
        if (error?.name === "TimeoutError") throw error;
        // No CORS answer (an older deployment): fall back to reachability.
      }
    }
    const { ms } = await timed(service.live, { method: "HEAD", mode: "no-cors" });
    return { state: ms > SLOW_MS ? "degraded" : "up", ms, text: "Reachable" };
  } catch {
    // The visitor's own connection can fail too, so this never claims an outage by itself.
    return { state: "degraded", ms: null, text: "Not reachable from your browser" };
  }
}

function dayState(minutes) {
  if (minutes == null) return "up";
  if (minutes >= 30) return "down";
  if (minutes > 0) return "degraded";
  return "up";
}

function formatDay(date) {
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

function relative(iso) {
  if (!iso) return "";
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (minutes < 1) return "just now";
  if (minutes === 1) return "1 minute ago";
  if (minutes < 60) return `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
}

function renderBars(site, history) {
  const bars = el("div", "bars");
  const start = history.startTime ? new Date(dayKey(new Date(history.startTime))) : null;
  const today = new Date(dayKey(new Date()));
  for (let i = DAYS - 1; i >= 0; i -= 1) {
    const day = new Date(today);
    day.setUTCDate(day.getUTCDate() - i);
    const key = dayKey(day);
    const tracked = !start || day >= start;
    const minutes = site.dailyMinutesDown ? site.dailyMinutesDown[key] : undefined;
    const state = tracked ? dayState(minutes) : "empty";
    const bar = el("div", `bar ${state === "empty" ? "" : state}`.trim());
    bar.tabIndex = 0;
    const detail = !tracked ? "Not monitored yet" : minutes ? `${minutes} min of downtime` : "No downtime";
    bar.dataset.tip = `${formatDay(day)}|${detail}`;
    bar.setAttribute("aria-label", `${formatDay(day)}: ${detail}`);
    bars.append(bar);
  }
  return bars;
}

function renderService(service, site, history, live) {
  const wrap = el("div", "service");
  const head = el("div", "service-head");
  const name = el("div", "service-name");
  const state = site ? site.status : "unknown";
  name.append(el("span", `dot ${state}`), el("span", null, service.label));
  head.append(name);
  if (state === "up") name.append(el("span", "sr-only", ` ${STATE_TEXT.up}`));
  else head.append(el("span", `pill ${state}`, STATE_TEXT[state] || "Unknown"));
  wrap.append(head);
  if (live) {
    const line = el("p", `live ${live.state}`);
    line.append(el("span", `dot ${live.state}`), el("span", null, `Live from your browser: ${live.text}${live.ms != null ? `, ${live.ms} ms` : ""}`));
    wrap.append(line);
  }

  if (!site) {
    wrap.append(el("p", "muted", "No data yet."));
    return wrap;
  }

  wrap.append(renderBars(site, history));
  const legend = el("div", "bars-legend");
  const left = el("span");
  left.append(el("span", "full", `${DAYS} days ago`), el("span", "short", "45 days ago"));
  legend.append(left, el("span", null, "Today"));
  wrap.append(legend);

  const stats = el("div", "stats");
  const stat = (label, value) => {
    const item = el("span", null, `${label} `);
    item.append(el("b", null, value));
    return item;
  };
  stats.append(stat("Uptime 30d", site.uptimeMonth || site.uptime), stat("Response", `${site.timeWeek || site.time} ms`));
  wrap.append(stats);
  return wrap;
}

function renderHero(sites, schedule, lives) {
  const hero = document.getElementById("hero");
  const tracked = GROUPS.flatMap((g) => g.services).map((s) => sites[s.slug]).filter(Boolean);
  const down = tracked.filter((s) => s.status === "down").length;
  const unreachable = Object.values(lives).filter((live) => live && live.state !== "up").length;
  const degraded = tracked.filter((s) => s.status === "degraded").length + unreachable;
  let state = "up";
  let text = "All systems operational";
  if (down === tracked.length && down > 0) {
    state = "down";
    text = "Major outage";
  } else if (down > 0) {
    state = "down";
    text = "Partial outage";
  } else if (degraded > 0) {
    state = "degraded";
    text = "Degraded performance";
  }
  hero.dataset.state = state;
  document.getElementById("hero-text").textContent = text;
  const checkedLive = Object.values(lives).some(Boolean);
  const parts = [];
  if (checkedLive) parts.push("Checked live from your browser just now.");
  if (schedule.hero) parts.push(schedule.hero);
  document.getElementById("hero-sub").textContent = parts.join(" ");
}

async function renderIncidents(sites) {
  const box = document.getElementById("incidents");
  try {
    const issues = await githubJson(`https://api.github.com/repos/${REPO}/issues?state=all&per_page=30`, "status:issues");
    const incidents = issues.filter((issue) => !issue.pull_request).slice(0, 10);
    box.replaceChildren();
    if (!incidents.length) {
      box.append(el("p", "muted", "No incidents so far."));
      return;
    }
    const names = Object.fromEntries(GROUPS.flatMap((g) => g.services.map((s) => [s.slug, `${g.name}: ${s.label}`])));
    for (const issue of incidents) {
      const row = el("div", "incident");
      const main = el("div");
      const title = el("a", "incident-title");
      title.href = issue.html_url;
      const open = issue.state === "open";
      title.append(el("span", `dot ${open ? "down" : "up"}`), el("span", null, issue.title.replace(/^[^\w]+/u, "")));
      const label = (issue.labels || []).map((l) => names[l.name]).find(Boolean);
      const opened = new Date(issue.created_at);
      let meta = `${label ? `${label}. ` : ""}Started ${formatDay(opened)}, ${opened.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
      if (!open && issue.closed_at) {
        const minutes = Math.max(1, Math.round((new Date(issue.closed_at) - opened) / 60000));
        meta += `. Resolved in ${minutes} min`;
      }
      main.append(title, el("div", "incident-meta", meta));
      row.append(main, el("span", `pill ${open ? "down" : "up"}`, open ? "Ongoing" : "Resolved"));
      box.append(row);
    }
  } catch {
    box.replaceChildren(el("p", "muted", "Incident history is unavailable right now."));
  }
}

async function render() {
  const summary = await getJson(`${RAW}/history/summary.json`);
  const sites = Object.fromEntries(summary.map((s) => [s.slug, s]));
  const slugs = GROUPS.flatMap((g) => g.services.map((s) => s.slug));
  const histories = Object.fromEntries(await Promise.all(slugs.map(async (slug) => [slug, await getHistory(slug)])));
  const services = GROUPS.flatMap((g) => g.services);
  const [checked, liveResults] = await Promise.all([lastCheck(), Promise.all(services.map(liveCheck))]);
  const lives = Object.fromEntries(services.map((s, i) => [s.slug, liveResults[i]]));
  const schedule = scheduleLine(checked, Object.values(histories).map((h) => h.lastUpdated));

  renderHero(sites, schedule, lives);

  const groups = document.getElementById("groups");
  groups.replaceChildren(
    ...GROUPS.map((group) => {
      const panel = el("article", "panel group");
      const head = el("div", "group-head");
      const name = el("h2", "group-name");
      const link = el("a", null, group.name);
      link.href = group.url;
      name.append(link);
      const states = group.services.map((s) => sites[s.slug]?.status);
      const state = states.includes("down") ? "down" : states.includes("degraded") ? "degraded" : "up";
      head.append(name, el("span", `pill ${state}`, STATE_TEXT[state]));
      panel.append(head, ...group.services.map((s) => renderService(s, sites[s.slug], histories[s.slug] || {}, lives[s.slug])));
      return panel;
    })
  );

  // The live check runs on every refresh, so its time is always current; the history comes from the
  // scheduled checks, which GitHub runs a few times a day.
  const liveAt = Object.values(lives).some(Boolean)
    ? `Live check at ${new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}. `
    : "";
  document.getElementById("updated").textContent = `${liveAt}${schedule.footer}`.trim();
  renderIncidents(sites);
}

function setupTips() {
  const tip = document.getElementById("tip");
  const show = (target) => {
    const [day, detail] = target.dataset.tip.split("|");
    tip.replaceChildren(el("b", null, day), document.createTextNode(detail));
    tip.hidden = false;
    const rect = target.getBoundingClientRect();
    const left = Math.min(window.innerWidth - tip.offsetWidth - 8, Math.max(8, rect.left + rect.width / 2 - tip.offsetWidth / 2));
    tip.style.left = `${left}px`;
    tip.style.top = `${Math.max(8, rect.top - tip.offsetHeight - 10)}px`;
  };
  const hide = () => {
    tip.hidden = true;
  };
  document.addEventListener("pointerover", (e) => (e.target.dataset?.tip ? show(e.target) : hide()));
  document.addEventListener("focusin", (e) => (e.target.dataset?.tip ? show(e.target) : hide()));
  document.addEventListener("scroll", hide, { passive: true });
}

setupTips();
render().catch(() => {
  document.getElementById("hero-text").textContent = "Status is unavailable right now";
  document.getElementById("hero-sub").textContent = "Try again in a moment.";
});
setInterval(() => render().catch(() => {}), 60000);
