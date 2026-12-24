// ============================================================================
// Liquid Glass refraction for the navigation (css/glass.css, section B8)
// ----------------------------------------------------------------------------
// Apple's Liquid Glass bends whatever is behind it at its rounded edge, the
// way a thick glass lens does. Blur alone can't do that, so every navigation
// surface (the tab bar, the Evaluations ⇄ Breakdown control and the other
// segmented controls) gets an SVG filter of its own:
//
//   • a displacement map drawn for that surface's exact size and corner
//     radius: neutral in the middle, then a convex bevel near the edge that
//     pulls the backdrop inward, so cards and colours stretch and curve as
//     they slide under the rim;
//   • the red, green and blue channels shifted by slightly different amounts,
//     for the faint rainbow fringe real glass shows at its edge.
//
// CSS applies it with `backdrop-filter: var(--lg-filter) blur() saturate()`.
// Only Chromium (Chrome, Edge, Samsung Internet, Android) renders an SVG
// filter in `backdrop-filter`; Safari and Firefox would drop the whole
// property, blur included. So the filter is only switched on where it works
// (html.lg-refract), and everywhere else the bars keep their frosted blur.
// Translucent surfaces off, Reduce Transparency and Increase Contrast all
// turn it off in CSS.
// ============================================================================

const TARGETS = ".tabbar, .segmented";
const SVG_NS = "http://www.w3.org/2000/svg";

/** How strongly each surface bends light: the bevel's width and the largest
 *  shift in px. The floating tab bar is the thickest glass. */
function lensFor(el, w, h) {
  const bar = el.classList.contains("tabbar");
  return {
    bezel: Math.min(h * (bar ? 0.34 : 0.3), bar ? 24 : 18),
    shift: bar ? 16 : 10,
  };
}

/**
 * The displacement at one pixel of a w×h rounded rectangle with corner
 * radius r and a bevel `bezel` px wide. Returns [dx, dy], each in -1…1: the
 * direction to sample the backdrop from, already scaled by the bevel's
 * curve. Zero in the flat middle; at the very edge it points straight
 * inward, so the backdrop just inside the rim is stretched out to the edge.
 */
export function lensVector(x, y, w, h, r, bezel) {
  const hw = w / 2;
  const hh = h / 2;
  r = Math.max(0, Math.min(r, hw, hh));
  const px = Math.abs(x - hw);
  const py = Math.abs(y - hh);
  const qx = px - (hw - r);
  const qy = py - (hh - r);
  let d;
  let nx;
  let ny;
  if (qx > 0 && qy > 0) {
    // A corner: distance to the arc, normal along the radius.
    const len = Math.hypot(qx, qy);
    d = r - len;
    nx = qx / len;
    ny = qy / len;
  } else if (qx > qy) {
    d = hw - px; // the left or right edge is nearer
    nx = 1;
    ny = 0;
  } else {
    d = hh - py; // the top or bottom edge is nearer
    nx = 0;
    ny = 1;
  }
  if (d < 0 || bezel <= 0) return [0, 0]; // outside the shape
  const t = Math.max(0, Math.min(1, 1 - d / bezel));
  // A circular bevel: flat where it starts, steepest at the rim.
  const m = 1 - Math.sqrt(1 - t * t);
  const sx = x < hw ? -1 : 1;
  const sy = y < hh ? -1 : 1;
  return [-nx * sx * m, -ny * sy * m];
}

/** RGBA pixels for feDisplacementMap: red = x shift, green = y shift,
 *  128 = none. */
export function lensMap(w, h, r, bezel) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [dx, dy] = lensVector(x + 0.5, y + 0.5, w, h, r, bezel);
      const i = (y * w + x) * 4;
      data[i] = Math.round(128 + dx * 127);
      data[i + 1] = Math.round(128 + dy * 127);
      data[i + 2] = 128;
      data[i + 3] = 255;
    }
  }
  return data;
}

/** Whether this browser draws SVG filters inside backdrop-filter. */
export function canRefract(nav = typeof navigator === "undefined" ? null : navigator) {
  const brands = nav?.userAgentData?.brands;
  return Array.isArray(brands) && brands.some((b) => /Chromium/i.test(b.brand));
}

let booted = false;
let defs = null;
let count = 0;
const surfaces = new Map(); // element → { id, filter, key }

export function initRefraction() {
  if (booted || typeof document === "undefined" || !canRefract()) return;
  booted = true;
  document.documentElement.classList.add("lg-refract");

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  svg.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none";
  defs = document.createElementNS(SVG_NS, "defs");
  svg.append(defs);
  document.body.append(svg);

  const sizes = new ResizeObserver((entries) => {
    for (const entry of entries) draw(entry.target);
  });
  const scan = () => {
    for (const el of document.querySelectorAll(TARGETS)) {
      if (surfaces.has(el)) continue;
      surfaces.set(el, { id: `lg-${++count}`, filter: null, key: "" });
      sizes.observe(el);
      draw(el);
    }
    // Forget surfaces that left the page (re-rendered screens).
    for (const [el, s] of surfaces) {
      if (el.isConnected) continue;
      sizes.unobserve(el);
      s.filter?.remove();
      surfaces.delete(el);
    }
  };
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      scan();
    });
  }).observe(document.body, { childList: true, subtree: true });
  scan();
}

/** (Re)build one surface's filter for its current size. */
function draw(el) {
  const s = surfaces.get(el);
  if (!s) return;
  const w = Math.round(el.offsetWidth);
  const h = Math.round(el.offsetHeight);
  if (w < 8 || h < 8) return; // hidden screen: draw when it shows
  const r = Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, h / 2, w / 2);
  const { bezel, shift } = lensFor(el, w, h);
  const key = `${w}x${h}r${r}`;
  if (key === s.key) return;
  s.key = key;

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.putImageData(new ImageData(lensMap(w, h, r, bezel), w, h), 0, 0);
  const map = canvas.toDataURL("image/png");

  // feDisplacementMap moves each pixel by scale × (channel − 0.5), so a full
  // channel (±127) shifts by half the scale.
  const scale = shift * 2;
  const channel = (n, k) => {
    const v = ["0", "0", "0"];
    v[n] = "1";
    return `<feDisplacementMap in="SourceGraphic" in2="map" scale="${(scale * k).toFixed(1)}" xChannelSelector="R" yChannelSelector="G" result="d${n}"/>
      <feColorMatrix in="d${n}" type="matrix" values="${v[0]} 0 0 0 0  0 ${v[1]} 0 0 0  0 0 ${v[2]} 0 0  0 0 0 1 0" result="c${n}"/>`;
  };
  // A fresh id each time, so the browser can't keep showing the old size.
  const id = `${s.id}-${++count}`;
  const filter = document.createElementNS(SVG_NS, "filter");
  filter.id = id;
  for (const [k, v] of Object.entries({
    x: "0", y: "0", width: w, height: h,
    filterUnits: "userSpaceOnUse", primitiveUnits: "userSpaceOnUse",
    "color-interpolation-filters": "sRGB",
  })) filter.setAttribute(k, String(v));
  // Red bends the most and blue the least: the edge's faint rainbow.
  filter.innerHTML = `<feImage href="${map}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="map"/>
      ${channel(0, 1)}${channel(1, 0.94)}${channel(2, 0.88)}
      <feBlend in="c0" in2="c1" mode="screen" result="rg"/>
      <feBlend in="rg" in2="c2" mode="screen"/>`;
  s.filter?.remove();
  defs.append(filter);
  s.filter = filter;
  el.style.setProperty("--lg-filter", `url(#${id})`);
}
