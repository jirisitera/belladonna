import type { EventKind, LiveEvent, Origin, Ranked, Stats } from "../types";
import type { Globe } from "./globe";

const LIVE_INTERVAL = 4000;
const STATS_INTERVAL = 60_000;
const REPLAY_INTERVAL = 300;
const COUNT_MILLISECONDS = 1600;
const FEED_LENGTH = 9;
const COUNTRIES_LENGTH = 9;
const ACTIONS: Record<EventKind, string> = {
  connect: "connected",
  failed: "failed to log in",
  success: "logged in",
  command: "ran a command",
  download: "downloaded a file",
};
const numbers = new Intl.NumberFormat("en");
const months = new Intl.DateTimeFormat("en", { month: "long", year: "numeric" });

function find(id: string) {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Missing element: ${id}`);
  }
  return element;
}
function createElement(tag: string, className: string, text = "") {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}
async function load<T>(path: string): Promise<T> {
  const response = await fetch(path);
  if (!response.ok) {
    throw new Error(`${path}: HTTP ${response.status}`);
  }
  return response.json();
}
function repeat(interval: number, run: () => Promise<void>) {
  let timer = 0;
  let running = false;
  const next = async () => {
    window.clearTimeout(timer);
    if (running || document.hidden) {
      return;
    }
    running = true;
    await run();
    running = false;
    timer = window.setTimeout(next, interval);
  };
  document.addEventListener("visibilitychange", next);
  void next();
}

const tooltip = find("tooltip");
const status = find("status");
const feed = find("feed");
const counts = new Map<string, number>();
const countryNames = new Intl.DisplayNames("en", { type: "region" });
let globe: Globe | null = null;
let origins: Origin[] = [];
let lastEventId: number | undefined;
const counters = [...document.querySelectorAll<HTMLElement>("[data-count]")].map((element) => ({ element, shown: 0, frame: 0 }));
let totals: Stats["totals"] | null = null;
let totalsSeen = false;

function showTooltip(title: string, value: string, x: number, y: number) {
  tooltip.replaceChildren(createElement("strong", "block font-semibold", value), createElement("span", "text-foreground-dim", title));
  tooltip.hidden = false;
  const { width, height } = tooltip.getBoundingClientRect();
  const left = Math.max(8, Math.min(x - width / 2, document.documentElement.clientWidth - width - 8));
  const top = y - height - 14 < 8 ? y + 18 : y - height - 14;
  tooltip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
}
function hideTooltip() {
  tooltip.hidden = true;
}
function onHover(code: string | null, x: number, y: number) {
  if (!code) {
    hideTooltip();
    return;
  }
  const count = counts.get(code) ?? 0;
  showTooltip(countryNames.of(code) ?? code, count === 1 ? "1 connection" : `${numbers.format(count)} connections`, x, y);
}
function onZoom(canZoomIn: boolean, canZoomOut: boolean) {
  find("zoom-in").ariaDisabled = String(!canZoomIn);
  find("zoom-out").ariaDisabled = String(!canZoomOut);
}
function setOnline(online: boolean) {
  status.dataset.state = online ? "live" : "offline";
  status.textContent = online ? "Live" : "Offline";
}
function showNote(id: string, text: string) {
  find(id).replaceChildren(createElement("li", "py-1.5 text-sm text-foreground-muted", text));
}
function renderRanking(id: string, rows: Ranked[]) {
  if (!rows.length) {
    showNote(id, "Nothing yet");
    return;
  }
  const most = Math.max(1, ...rows.map(({ count }) => count));
  const items = rows.map(({ label, count }) => {
    const item = createElement("li", "rank");
    item.style.setProperty("--share", `${(count / most) * 100}%`);
    const name = createElement("span", "truncate", label);
    name.title = label;
    item.append(name, createElement("span", "tabular-nums text-foreground-dim", numbers.format(count)));
    return item;
  });
  find(id).replaceChildren(...items);
}
function renderHours(hours: number[]) {
  const most = Math.max(1, ...hours);
  find("hours-peak").textContent = `Peak: ${numbers.format(Math.max(...hours))} per hour`;
  find("hours").replaceChildren(
    ...hours.map((count, i) => {
      const ago = 24 - i;
      const title = ago === 1 ? "In the last hour" : `${ago - 1} to ${ago} hours ago`;
      const value = count === 1 ? "1 connection" : `${numbers.format(count)} connections`;
      const column = createElement("li", "hour focus-ring");
      column.tabIndex = 0;
      column.setAttribute("aria-label", `${title}: ${value}`);
      column.style.setProperty("--share", `${(count / most) * 100}%`);
      const show = () => {
        const rect = column.getBoundingClientRect();
        showTooltip(title, value, rect.left + rect.width / 2, rect.bottom - (rect.height * count) / most);
      };
      column.addEventListener("pointerenter", show);
      column.addEventListener("focus", show);
      column.addEventListener("pointerleave", hideTooltip);
      column.addEventListener("blur", hideTooltip);
      return column;
    })
  );
}
function countTotals() {
  if (!totals || !totalsSeen) {
    return;
  }
  const instant = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const start = performance.now();
  for (const counter of counters) {
    const from = counter.shown;
    const to = totals[counter.element.dataset.count as keyof Stats["totals"]];
    const step = () => {
      const progress = instant ? 1 : Math.min(1, (performance.now() - start) / COUNT_MILLISECONDS);
      counter.shown = Math.round(to - (to - from) * (1 - progress) ** 4);
      counter.element.textContent = numbers.format(counter.shown);
      if (progress < 1) {
        counter.frame = requestAnimationFrame(step);
      }
    };
    cancelAnimationFrame(counter.frame);
    step();
  }
}
async function updateStats() {
  let stats: Stats;
  try {
    stats = await load<Stats>("/api/stats.json");
  } catch (error) {
    console.error(error);
    if (!totals) {
      for (const id of ["hours", "countries", "networks", "usernames", "passwords", "commands"]) {
        showNote(id, "No data");
      }
    }
    return;
  }
  for (const [name, value] of Object.entries(stats.totals)) {
    for (const element of document.querySelectorAll(`[data-total="${name}"]`)) {
      element.textContent = numbers.format(value);
    }
  }
  if (stats.since) {
    find("since").textContent = months.format(new Date(stats.since));
  }
  totals = stats.totals;
  countTotals();
  counts.clear();
  for (const { code, count } of stats.countries) {
    if (code) {
      counts.set(code, count);
    }
  }
  origins = stats.origins;
  globe?.setData(stats.countries, origins);
  renderHours(stats.hours);
  renderRanking("countries", stats.countries.slice(0, COUNTRIES_LENGTH));
  renderRanking("networks", stats.networks);
  renderRanking("usernames", stats.usernames);
  renderRanking("passwords", stats.passwords);
  renderRanking("commands", stats.commands);
}
function createFeedItem({ code, country, kind }: LiveEvent) {
  const item = createElement("li", "flex animate-slide-in items-baseline gap-3 py-1.5");
  const text = createElement("span", "truncate text-foreground-dim");
  text.append(createElement("span", "text-foreground", country), ` ${ACTIONS[kind]}`);
  item.append(createElement("span", "w-6 shrink-0 text-sm text-foreground-muted", code ?? "??"), text);
  return item;
}
async function updateLive() {
  let events: LiveEvent[];
  try {
    events = await load<LiveEvent[]>("/api/live.json");
  } catch (error) {
    console.error(error);
    setOnline(false);
    if (lastEventId === undefined) {
      showNote("feed", "No data");
    }
    return;
  }
  setOnline(true);
  const isFirst = lastEventId === undefined;
  const added = events.filter(({ id }) => id > (lastEventId ?? 0)).sort((a, b) => a.id - b.id);
  if (!added.length) {
    if (isFirst) {
      showNote("feed", "Waiting for someone to knock…");
      lastEventId = 0;
    }
    return;
  }
  if (!lastEventId) {
    feed.replaceChildren();
  }
  lastEventId = added[added.length - 1].id;

  // go through events on by one when a batch arrives
  added.forEach((event, i) => {
    const show = () => {
      feed.prepend(createFeedItem(event));
      while (feed.children.length > FEED_LENGTH) {
        feed.lastElementChild?.remove();
      }
      if (!isFirst && event.kind === "connect" && event.lat !== null && event.lon !== null) {
        globe?.launch(event.lat, event.lon, true);
      }
    };
    if (isFirst) {
      show();
    } else {
      window.setTimeout(show, (i / added.length) * LIVE_INTERVAL);
    }
  });
}
function replay() {
  let pick = Math.random() * origins.reduce((sum, { count }) => sum + Math.sqrt(count), 0);
  const origin = origins.find(({ count }) => (pick -= Math.sqrt(count)) <= 0);
  if (origin) {
    globe?.launch(origin.lat, origin.lon, false);
  }
}

new IntersectionObserver(
  ([entry], observer) => {
    if (entry.isIntersecting) {
      observer.disconnect();
      totalsSeen = true;
      countTotals();
    }
  },
  { threshold: 0.5 }
).observe(find("totals"));
repeat(STATS_INTERVAL, updateStats);
repeat(LIVE_INTERVAL, updateLive);
window.addEventListener("scroll", hideTooltip, { passive: true });

import("./globe")
  .then(({ createGlobe }) => createGlobe(find("globe"), find("stage"), onHover, onZoom))
  .then((created) => {
    globe = created;
    globe.setData(
      [...counts].map(([code, count]) => ({ code, count })),
      origins
    );
    window.setInterval(replay, REPLAY_INTERVAL);
    find("zoom-in").addEventListener("click", () => globe?.zoomIn());
    find("zoom-out").addEventListener("click", () => globe?.zoomOut());
    find("zoom").hidden = false;
  })
  .catch((error: unknown) => {
    console.error(error);
    find("globe-error").hidden = false;
  });
