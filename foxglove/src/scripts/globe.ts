import GlobeGL from "globe.gl";
import type { Material, PerspectiveCamera } from "three";
import countriesUrl from "../assets/countries.json?url";
import type { Origin } from "../types";
import { DitherPass } from "./dither";
import { createGrid, SurfaceMaterial } from "./surface";

interface CountryShape {
  code: string | null;
  geometry: {
    type: "MultiPolygon";
    coordinates: number[][][][];
  };
}
interface Arc {
  lat: number;
  lon: number;
  live: boolean;
}

const TARGET = { code: "CZ", lat: 49.8, lon: 15.5 };
const ARC_MILLISECONDS = 2200;
const MAX_ARCS = 60;
const STILL_ARCS = 40;
const CAMERA = { lat: 38, lng: TARGET.lon };

const RECENTER_DELAY = 4000;
const RECENTER_MILLISECONDS = 2000;
// leaves space for arcs around the globe
const GLOBE_SIZE = 0.82;

const MAX_ZOOM = 2.0;
const ZOOM_STEP = MAX_ZOOM ** (1 / 3);
const HAZE_HEIGHT = 240;

const SWAY_DEGREES = 25;
const SWAY_SPEED = 0.45;
const SPIN_SLOWDOWN = 300;
const MAX_SPIN_SPEED = 20;

const DEGREES_PER_SPEED = 6;
const DRAG_THRESHOLD = 6;
const MAX_LATITUDE = 80;
const DOT_SIZE = 2;

const COLORS = {
  border: "rgba(0,0,0,0.99)",
  accent: [169, 204, 238],
  warm: [214, 200, 172],
};
const rgba = (color: number[], alpha: number) => `rgba(${color.join(",")},${alpha})`;

function isInside({ geometry }: CountryShape, lat: number, lon: number) {
  let inside = false;
  for (const ring of geometry.coordinates.flat()) {
    for (let i = 1; i < ring.length; i++) {
      const [lonA, latA] = ring[i - 1];
      const [lonB, latB] = ring[i];
      if (latA > lat !== latB > lat && lon < lonA + ((lat - latA) / (latB - latA)) * (lonB - lonA)) {
        inside = !inside;
      }
    }
  }
  return inside;
}

export async function createGlobe(
  container: HTMLElement,
  stage: HTMLElement,
  onHover: (code: string | null, x: number, y: number) => void,
  onZoom: (canZoomIn: boolean, canZoomOut: boolean) => void
) {
  const response = await fetch(countriesUrl);
  if (!response.ok) {
    throw new Error(`Could not load the map: HTTP ${response.status}`);
  }
  const shapes: CountryShape[] = await response.json();
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const heat = new Map<string, number>();
  const materials = new Map(
    shapes.map((shape) => [shape, new SurfaceMaterial(shape.code === TARGET.code ? COLORS.warm : COLORS.accent, 1.3, 0.3)])
  );
  let origins: Origin[] = [];
  let arcs: Arc[] = [];
  let hovered: string | null = null;
  let visible = true;
  let zoom = 1;
  let nextZoom = 1;
  let layout = { x: 0, y: 0, height: 1, radius: 1 };

  const globe = new GlobeGL(container, { animateIn: false, rendererConfig: { antialias: false, alpha: true } })
    .backgroundColor("rgba(0,0,0,0)")
    .showAtmosphere(false)
    .pointOfView(CAMERA)
    .polygonsData(shapes)
    .polygonGeoJsonGeometry("geometry")
    .polygonAltitude((shape) => ((shape as CountryShape).code === TARGET.code ? 0.012 : 0.006))
    .polygonCapMaterial((shape) => materials.get(shape as CountryShape)!)
    .polygonSideColor(() => "rgba(0,0,0,0)")
    .polygonStrokeColor(() => COLORS.border)
    .polygonsTransitionDuration(0)
    .pointLat("lat")
    .pointLng("lon")
    .pointColor(() => rgba(COLORS.accent, 1))
    .pointAltitude(0.014)
    .pointsTransitionDuration(0)
    .arcStartLat("lat")
    .arcStartLng("lon")
    .arcEndLat(() => TARGET.lat)
    .arcEndLng(() => TARGET.lon)
    .arcColor((arc: object) => {
      const color = (arc as Arc).live ? COLORS.warm : COLORS.accent;
      return [rgba(color, 0.35), rgba(color, 1)];
    })
    .arcStroke((arc: object) => ((arc as Arc).live ? 0.7 : 0.4))
    .arcAltitudeAutoScale(0.4)
    .arcsTransitionDuration(0);

  (globe.globeMaterial() as Material).colorWrite = false;
  const dither = new DitherPass(COLORS.accent, globe.camera());
  dither.overlay.add(createGrid((lat, lon) => globe.getCoords(lat, lon, 0), new SurfaceMaterial(COLORS.accent, 0.2, 0.07, 1)));
  globe.postProcessingComposer().addPass(dither);
  globe.postProcessingComposer().setPixelRatio(1 / DOT_SIZE);
  globe.renderer().setPixelRatio(1 / DOT_SIZE);

  const controls = globe.controls();
  controls.enableZoom = false;
  controls.enablePan = false;
  globe.renderer().domElement.style.touchAction = "pan-y";
  controls.autoRotateSpeed = SWAY_SPEED;
  const getTurn = (from: number, to: number) => ((((to - from) % 360) + 540) % 360) - 180;
  const getOffset = () => getTurn(TARGET.lon, globe.pointOfView().lng);
  let swaying = true;
  let dragging = false;
  let recentTurns: { time: number; lng: number }[] = [];
  function trackTurn(now: number) {
    recentTurns = [...recentTurns.filter(({ time }) => now - time < 100), { time: now, lng: globe.pointOfView().lng }];
  }
  controls.addEventListener("change", () => {
    if (!dragging) {
      trackTurn(performance.now());
    }
    const offset = getOffset();
    if (swaying && Math.abs(offset) > SWAY_DEGREES) {
      controls.autoRotateSpeed = Math.sign(offset) * SWAY_SPEED;
    }
  });

  let recenterTimer = 0;
  let recenterFrame = 0;
  let zoomFrame = 0;
  let spinFrame = 0;
  function recenter() {
    cancelAnimationFrame(spinFrame);
    controls.autoRotate = false;
    const from = { lat: globe.pointOfView().lat, offset: getOffset(), zoom };
    const start = performance.now();
    const step = () => {
      const progress = reducedMotion.matches ? 1 : Math.min(1, (performance.now() - start) / RECENTER_MILLISECONDS);
      const left = 1 - progress * progress * (3 - 2 * progress);
      globe.pointOfView({ lat: CAMERA.lat + (from.lat - CAMERA.lat) * left, lng: CAMERA.lng + from.offset * left });
      zoom = nextZoom = 1 + (from.zoom - 1) * left;
      updateZoom();
      if (progress < 1) {
        recenterFrame = requestAnimationFrame(step);
      } else {
        swaying = true;
        controls.autoRotateSpeed = Math.sign(controls.autoRotateSpeed) * SWAY_SPEED;
        controls.autoRotate = !reducedMotion.matches;
      }
    };
    step();
  }
  function hold() {
    window.clearTimeout(recenterTimer);
    cancelAnimationFrame(recenterFrame);
    cancelAnimationFrame(spinFrame);
    swaying = false;
    controls.autoRotate = false;
  }
  function release(time: number) {
    window.clearTimeout(recenterTimer);
    cancelAnimationFrame(spinFrame);
    if (reducedMotion.matches) {
      recenterTimer = window.setTimeout(recenter, RECENTER_DELAY);
    } else {
      spin(time);
    }
  }
  function spin(released: number) {
    const start = performance.now();
    const [first] = recentTurns.filter(({ time }) => released - time < 100);
    const turned = first ? getTurn(first.lng, globe.pointOfView().lng) : 0;
    const seconds = first ? Math.max(0.02, (released - first.time) / 1000) : 1;

    const thrown = -turned / seconds / DEGREES_PER_SPEED;
    const direction = Math.sign(thrown) || Math.sign(controls.autoRotateSpeed);
    const step = () => {
      const speed = Math.min(MAX_SPIN_SPEED, Math.abs(thrown)) * Math.exp((start - performance.now()) / SPIN_SLOWDOWN);
      controls.autoRotateSpeed = direction * Math.max(SWAY_SPEED, speed);
      if (speed > SWAY_SPEED) {
        spinFrame = requestAnimationFrame(step);
      } else {
        recenterTimer = window.setTimeout(recenter, RECENTER_DELAY);
      }
    };
    step();
    controls.autoRotate = true;
  }
  // touch has its own gestures below, so these only fire for the mouse
  controls.addEventListener("start", () => {
    controls.enableDamping = true;
    hold();
  });
  controls.addEventListener("end", () => release(performance.now()));

  function updateZoom() {
    const { x, y, height } = layout;
    const radius = layout.radius * zoom;
    dither.setGlobe(x / DOT_SIZE, (height - y) / DOT_SIZE, radius / DOT_SIZE);
    const fov = (globe.camera() as PerspectiveCamera).fov * (Math.PI / 180);
    const angle = Math.atan((radius / (height / 2)) * Math.tan(fov / 2));
    globe.pointOfView({ altitude: 1 / Math.sin(angle) - 1 });
    // the steps don't add up exactly because of rounding
    onZoom(nextZoom < MAX_ZOOM - 0.01, nextZoom > 1.01);
  }

  function zoomTo(value: number) {
    hold();
    release(performance.now());
    cancelAnimationFrame(zoomFrame);
    nextZoom = Math.min(MAX_ZOOM, Math.max(1, value));
    let last = performance.now();
    const step = () => {
      const now = performance.now();
      zoom += (nextZoom - zoom) * (1 - Math.exp((last - now) / 90));
      last = now;
      if (reducedMotion.matches || Math.abs(nextZoom - zoom) < 0.002) {
        zoom = nextZoom;
      } else {
        zoomFrame = requestAnimationFrame(step);
      }
      updateZoom();
    };
    step();
  }

  container.addEventListener(
    "wheel",
    (event) => {
      if (event.ctrlKey) {
        event.preventDefault();
        zoomTo(nextZoom * ZOOM_STEP ** (-Math.max(-20, Math.min(20, event.deltaY)) / 20));
      }
    },
    { passive: false }
  );

  const touches = new Map<number, { x: number; y: number }>();
  let touchStart = { x: 0, y: 0 };
  let lastTouch = { x: 0, y: 0, spread: 0 };
  let tapTimer = 0;
  function measureTouches() {
    const points = [...touches.values()];
    const x = points.reduce((sum, point) => sum + point.x, 0) / points.length;
    const y = points.reduce((sum, point) => sum + point.y, 0) / points.length;
    const spread = points.reduce((sum, point) => sum + Math.hypot(point.x - x, point.y - y), 0) / points.length;
    return { x, y, spread };
  }
  function grab(time: number) {
    hold();
    // drop the leftover momentum, so that the globe sticks to the finger
    const view = globe.pointOfView();
    controls.enableDamping = false;
    controls.update();
    globe.pointOfView(view);
    recentTurns = [];
    trackTurn(time);
  }
  function drag(time: number) {
    const touch = measureTouches();
    const { lat, lng } = globe.pointOfView();
    const degreesPerPixel = 180 / Math.PI / (layout.radius * zoom);
    const stretch = Math.max(0.5, Math.cos((lat * Math.PI) / 180));
    globe.pointOfView({
      lat: Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, lat + (touch.y - lastTouch.y) * degreesPerPixel)),
      lng: lng - ((touch.x - lastTouch.x) * degreesPerPixel) / stretch,
    });
    trackTurn(time);
    if (touch.spread && lastTouch.spread) {
      cancelAnimationFrame(zoomFrame);
      zoom = nextZoom = Math.min(MAX_ZOOM, Math.max(1, (zoom * touch.spread) / lastTouch.spread));
      updateZoom();
    }
    lastTouch = touch;
  }
  function tap(x: number, y: number, time: number) {
    const { left, top } = container.getBoundingClientRect();
    // has to happen before grabbing, which moves the camera
    const spot = globe.toGlobeCoords(x - left, y - top);
    grab(time);
    recenterTimer = window.setTimeout(recenter, RECENTER_DELAY);
    const shape = spot && shapes.find((shape) => isInside(shape, spot.lat, spot.lng));
    pointer = { x, y };
    hover(shape?.code ?? null);
    tapTimer = window.setTimeout(() => hover(null), RECENTER_DELAY);
  }
  function onTouch(event: PointerEvent) {
    if (event.pointerType !== "touch") {
      return;
    }
    // keeps the gesture away from the controls and the hover detection of globe.gl
    event.stopPropagation();
    // the time of the touch itself, as slow phones handle it late
    const { pointerId, clientX: x, clientY: y, timeStamp: time } = event;
    if (event.type === "pointerdown") {
      window.clearTimeout(tapTimer);
      hover(null);
      touches.set(pointerId, { x, y });
      if (touches.size === 1) {
        touchStart = { x, y };
      } else if (!dragging) {
        dragging = true;
        grab(time);
      }
      lastTouch = measureTouches();
    } else if (!touches.has(pointerId)) {
      return;
    } else if (event.type === "pointermove") {
      touches.set(pointerId, { x, y });
      if (dragging) {
        drag(time);
        return;
      }
      // vertical swipes are left to the browser, which scrolls the page and cancels the touch
      const across = Math.abs(x - touchStart.x);
      if (across > DRAG_THRESHOLD && across > Math.abs(y - touchStart.y)) {
        dragging = true;
        grab(time);
        lastTouch = measureTouches();
      }
    } else {
      touches.delete(pointerId);
      if (touches.size) {
        // carry on with the remaining fingers without a jump
        lastTouch = measureTouches();
        recentTurns = [];
      } else if (dragging) {
        dragging = false;
        release(time);
      } else if (event.type === "pointerup" && Math.hypot(x - touchStart.x, y - touchStart.y) <= DRAG_THRESHOLD) {
        tap(x, y, time);
      }
    }
  }
  for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel"] as const) {
    container.addEventListener(type, onTouch, { capture: true });
  }
  // stops the browser from scrolling or zooming the page in the middle of a gesture
  for (const type of ["touchstart", "touchmove"] as const) {
    container.addEventListener(
      type,
      (event) => {
        if (event.cancelable && (dragging || event.touches.length > 1)) {
          event.preventDefault();
        }
      },
      { passive: false }
    );
  }

  function updateColors() {
    for (const [{ code }, material] of materials) {
      if (code !== TARGET.code) {
        const strength = (code && heat.get(code)) || 0;
        material.setBrightness(0.22 + 0.45 * strength + (code && code === hovered ? 0.25 : 0), 0.08 + 0.08 * strength);
      }
    }
  }
  function updateMotion() {
    const still = reducedMotion.matches;
    controls.autoRotate = !still;
    dither.still = still;
    arcs = still ? origins.slice(0, STILL_ARCS).map(({ lat, lon }) => ({ lat, lon, live: false })) : [];
    globe
      .arcDashLength(still ? 1 : 0.5)
      .arcDashGap(still ? 0 : 4)
      .arcDashInitialGap(still ? 0 : 1)
      .arcDashAnimateTime(still ? 0 : ARC_MILLISECONDS)
      .arcsData(arcs);
  }

  function resize() {
    const outer = container.getBoundingClientRect();
    const inner = stage.getBoundingClientRect();
    const radius = (Math.min(inner.width, inner.height) * GLOBE_SIZE) / 2;

    const wholeDots = (size: number) => Math.ceil(size / DOT_SIZE) * DOT_SIZE;
    const width = wholeDots(container.clientWidth);
    const height = wholeDots(inner.bottom - outer.top + HAZE_HEIGHT);
    const x = inner.left + inner.width / 2 - outer.left;
    const y = inner.top + inner.height / 2 - outer.top;
    layout = { x, y, height, radius };
    globe
      .width(width)
      .height(height)
      .globeOffset([x - width / 2, y - height / 2]);
    updateZoom();
  }
  let pointer = {
    x: 0,
    y: 0,
  };
  container.addEventListener("pointermove", (event) => {
    pointer = {
      x: event.clientX,
      y: event.clientY,
    };
    if (hovered) {
      onHover(hovered, pointer.x, pointer.y);
    }
  });
  function hover(code: string | null) {
    if (code !== hovered) {
      hovered = code;
      updateColors();
    }
    onHover(code, pointer.x, pointer.y);
  }
  globe.onPolygonHover((shape) => hover((shape as CountryShape | null)?.code ?? null));
  container.addEventListener("pointerleave", (event) => {
    // lifting a finger also counts as leaving
    if (event.pointerType !== "touch") {
      hover(null);
    }
  });

  reducedMotion.addEventListener("change", updateMotion);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible) {
      globe.resumeAnimation();
    } else {
      globe.pauseAnimation();
    }
  }).observe(container);
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  observer.observe(stage);

  updateColors();
  updateMotion();
  resize();

  const canvas = globe.renderer().domElement;
  const show = () => {
    if (canvas.clientHeight === globe.height()) {
      container.classList.remove("opacity-0");
    } else {
      requestAnimationFrame(show);
    }
  };
  requestAnimationFrame(show);

  return {
    setData(countries: { code: string | null; count: number }[], points: Origin[]) {
      const most = Math.max(1, ...countries.map(({ count }) => count));
      heat.clear();
      for (const { code, count } of countries) {
        if (code) {
          // logarithmic heat
          heat.set(code, Math.log1p(count) / Math.log1p(most));
        }
      }
      origins = points;
      const mostPoints = Math.max(1, ...points.map(({ count }) => count));
      globe.pointsData(points).pointRadius((point) => 0.3 + 0.6 * Math.sqrt((point as Origin).count / mostPoints));
      updateColors();
      if (reducedMotion.matches) {
        updateMotion();
      }
    },
    zoomIn() {
      zoomTo(nextZoom * ZOOM_STEP);
    },
    zoomOut() {
      zoomTo(nextZoom / ZOOM_STEP);
    },
    launch(lat: number, lon: number, live: boolean) {
      if (!visible || document.hidden || reducedMotion.matches || arcs.length >= MAX_ARCS) {
        return;
      }
      const arc = { lat, lon, live };
      arcs = [...arcs, arc];
      globe.arcsData(arcs);
      window.setTimeout(() => {
        arcs = arcs.filter((other) => other !== arc);
        globe.arcsData(arcs);
      }, ARC_MILLISECONDS * 1.6);
    },
  };
}
export type Globe = Awaited<ReturnType<typeof createGlobe>>;
