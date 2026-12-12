// Bunchlook web page.
// Server text is only ever inserted with textContent or set as an attribute value.
// Link hrefs come only from the /analyze response or the bundled examples, and must be http(s).
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const form = $("analyze-form");
  const urlInput = $("image-url");
  const fileInput = $("image-file");
  const regionSel = $("region");
  const errorBox = $("error");
  const heroSlot = $("hero-slot");
  const barSlot = $("bar-slot");
  const landing = $("landing");
  const work = $("work");
  const titleEl = $("panel-title");
  const statusEl = $("status");
  const recEl = $("rec");
  const tcEl = $("tc");
  const loadingEl = $("loading");
  const stage = $("stage");
  const media = $("media");
  const previewImg = $("preview-img");
  const stageWait = $("stage-wait");
  const spotlight = $("spotlight");
  const hotspotsEl = $("hotspots");
  const shapesEl = $("shapes");
  const hud = $("hud");
  const itemsEl = $("items");
  const sourceEl = $("source");
  const alsoBox = $("also");
  const alsoEl = $("also-items");
  const panelBody = $("panel-body");
  const nextExampleBtn = $("next-example");
  const LABELS = { exact: "Exact match", likely: "Likely", similar: "Similar" };

  const reduceMQ = window.matchMedia("(prefers-reduced-motion: reduce)");

  function clientId() {
    let id = null;
    try { id = localStorage.getItem("bunchlook_client_id"); } catch { /* storage blocked */ }
    if (!id) {
      id = crypto.randomUUID ? crypto.randomUUID() : Date.now() + Math.random().toString(36).slice(2);
      try { localStorage.setItem("bunchlook_client_id", id); } catch { /* storage blocked */ }
    }
    return id;
  }
  // The public site (GitHub Pages) has no backend: <html data-static> turns off
  // every server call, and the example is the only result it can show.
  const STATIC = document.documentElement.hasAttribute("data-static");
  const STATIC_NOTE = "Live analysis isn't open yet. Try the example to see how it works";
  const CLIENT_ID = STATIC ? "" : clientId();

  // Shopping region: the visitor's own choice once they make one. Until then a guess,
  // made without asking for anything (no permission prompt, no lookup service):
  //   1. the time zone the device is set to, when it lies in a supported country. It
  //      says where someone lives and shops, and stays put when they travel or use a VPN;
  //   2. the country of their IP address, which the server reads from the host's
  //      country header (the hosted app only; the static site has no server);
  //   3. the nearest supported region to their time zone (Europe -> UK, NZ -> Australia);
  //   4. their language (en-IN -> IN), then US.
  // The list comes from the server so new regions appear without a page change.
  const hasRegion = (code) => !!code && [...regionSel.options].some((o) => o.value === code);
  let savedRegion = null;
  try { savedRegion = localStorage.getItem("bunchlook_region"); } catch { /* storage blocked */ }

  // [region the time zone is in, nearest region when it's in none]. The browser knows its zone.
  function timeZoneRegions() {
    let tz = "";
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { /* no Intl */ }
    if (/^Asia\/(Kolkata|Calcutta)$/.test(tz)) return ["IN", null];
    if (/^(Europe\/(London|Belfast)|GB)$/.test(tz)) return ["GB", null];
    if (/^Australia\//.test(tz)) return ["AU", null];
    if (/^(Canada\/.+|America\/(Toronto|Montreal|Vancouver|Edmonton|Winnipeg|Regina|Halifax|St_Johns|Moncton|Glace_Bay|Goose_Bay|Whitehorse|Dawson|Dawson_Creek|Fort_Nelson|Creston|Yellowknife|Inuvik|Cambridge_Bay|Iqaluit|Rankin_Inlet|Resolute|Swift_Current|Atikokan|Blanc-Sablon|Thunder_Bay|Nipigon|Rainy_River|Pangnirtung))$/.test(tz)) return ["CA", null];
    if (/^(US\/.+|Pacific\/Honolulu|America\/(New_York|Chicago|Denver|Los_Angeles|Phoenix|Anchorage|Adak|Boise|Detroit|Juneau|Sitka|Metlakatla|Nome|Yakutat|Menominee|Indiana\/.+|Kentucky\/.+|North_Dakota\/.+))$/.test(tz)) return ["US", null];
    if (/^(Europe\/|Atlantic\/(Reykjavik|Faroe|Madeira|Canary)$)/.test(tz)) return [null, "GB"];
    if (/^(Pacific\/(Auckland|Chatham)|NZ)/.test(tz)) return [null, "AU"];
    return [null, null];
  }
  const [zoneRegion, nearRegion] = timeZoneRegions();
  const langRegion = (navigator.languages || [navigator.language])
    .map((l) => (l.split("-")[1] || "").toUpperCase())
    .find(hasRegion);
  const chooseRegion = (ipRegion) =>
    [savedRegion, zoneRegion, ipRegion, nearRegion, langRegion].find(hasRegion) || "US";

  regionSel.value = chooseRegion(null);
  if (!STATIC) fetch("/regions").then((r) => r.json()).then((data) => {
    regionSel.replaceChildren(...data.regions.map((r) => {
      const o = document.createElement("option");
      o.value = r.code;
      o.textContent = r.name;
      return o;
    }));
    regionSel.value = hasRegion(chooseRegion(data.detected)) ? chooseRegion(data.detected) : data.default;
  }).catch(() => { /* keep the built-in list */ });

  let controller = null; // aborts a superseded request
  let rerun = null;      // repeats the current request when the region changes
  let objectUrl = null;  // active blob URL for an uploaded file's preview
  let recTimer = null;

  let boxed = [];        // [{ item, box }] in reading order, box = [ymin, xmin, ymax, xmax] in 0-1000
  let hotEls = [];       // one hotspot button per entry in boxed
  let rowEls = [];       // one list row per entry in boxed
  let thumbs = [];       // one thumbnail canvas per entry in boxed
  let selected = null;   // index into boxed while an item is framed
  let pointerHot = null; // item under the pointer (stage or list)
  let focusHot = null;   // item holding keyboard focus
  let shapes = [];       // per boxed index: { el, tilt, data } once its outline is traced
  let shapeRun = 0;      // bumps to abandon an outline run when the image or items change
  const shapeCache = new Map(); // image src + boxes -> traced shapes, so re-renders are instant
  const SVG_NS = "http://www.w3.org/2000/svg";

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }
  function icon(id) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "icon");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS(SVG_NS, "use");
    use.setAttribute("href", `#${id}`);
    svg.append(use);
    return svg;
  }

  const pad = (n) => String(n).padStart(2, "0");
  const labelOf = (item) => (item.label in LABELS ? item.label : "similar");
  const display = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : "");

  // ---- Views: the landing page, or the workspace with a result ----------------

  function setView(view) {
    document.body.dataset.view = view;
    landing.hidden = view !== "landing";
    work.hidden = view !== "work";
    (view === "work" ? barSlot : heroSlot).append(form);
  }

  // Timecode beside the title while a request runs.
  function startRec() {
    stopRec();
    const t0 = Date.now();
    const tick = () => {
      const s = Math.floor((Date.now() - t0) / 1000);
      tcEl.textContent = `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
    };
    tick();
    recTimer = setInterval(tick, 250);
    recEl.hidden = false;
  }
  function stopRec() {
    if (recTimer) clearInterval(recTimer);
    recTimer = null;
    recEl.hidden = true;
  }

  function reset() {
    if (controller) controller.abort();
    controller = new AbortController();
    errorBox.replaceChildren();
    nextExampleBtn.hidden = true;
    stopRec();
    clearStage();
    clearList();
    return controller.signal;
  }

  function showError(message) {
    stopRec();
    loadingEl.hidden = true;
    rerun = null;
    errorBox.replaceChildren(el("p", "alert", message));
    if (document.body.dataset.view === "work" && !boxed.length && !itemsEl.children.length) {
      // Nothing to show for this image: go back to the landing page with the message.
      revokePreviewUrl();
      setView("landing");
    }
  }

  function detailText(payload, res) {
    const d = payload && payload.detail;
    if (typeof d === "string") return d;
    if (Array.isArray(d)) {
      return d.map((e) => [(e.loc || []).slice(1).join("."), e.msg].filter(Boolean).join(": ")).join("; ");
    }
    return res.statusText || "Unexpected response";
  }

  function safeHref(url) {
    try {
      const u = new URL(url, location.href);
      return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
    } catch {
      return null;
    }
  }

  // The main store's chip carries the arrow; the rest stay plain so four fit on a line.
  function chip(link, className, srText) {
    const href = safeHref(link.url);
    if (!href) return null;
    const a = el("a", className, link.retailer_name);
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    if (className.includes("chip-main")) a.append(icon("i-out"));
    a.append(el("span", "sr-only", srText));
    return a;
  }

  // One line under the name: brand and model in ink, then what the item looks like.
  function metaLine(item) {
    const line = el("span", "meta");
    const who = [item.brand, item.model].filter(Boolean).join(" ");
    const attrs = [item.isbn && `ISBN ${item.isbn}`, ...(item.attributes || [])].filter(Boolean).join(" · ");
    if (who) line.append(el("span", "who", who));
    if (who && attrs) line.append(" · ");
    if (attrs) line.append(attrs);
    return line;
  }

  // ---- The list --------------------------------------------------------------

  function clearList() {
    itemsEl.replaceChildren();
    alsoEl.replaceChildren();
    alsoBox.hidden = true;
    sourceEl.hidden = true;
    sourceEl.replaceChildren();
    $("disclosure").textContent = "";
    rowEls = [];
    thumbs = [];
  }

  // Where the pin itself links to: often the product page of its main item.
  function renderSource(source) {
    const href = source && safeHref(source.url);
    sourceEl.replaceChildren();
    sourceEl.hidden = !href;
    if (!href) return;
    sourceEl.append(el("p", "source-label", source.store_name ? `This pin links to ${source.store_name}` : "This pin links to"));
    sourceEl.append(el("p", "source-title", source.title || source.domain));
    const a = el("a", "chip", source.domain);
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer nofollow";
    a.append(icon("i-out"), el("span", "sr-only", " (opens in a new tab)"));
    sourceEl.append(a);
  }

  // index: position in boxed (it then has a thumbnail and a spot on the image), or -1.
  function renderRow(item, index) {
    const label = labelOf(item);
    const row = el("li", "row");
    const onImage = index >= 0;

    const pick = el(onImage ? "button" : "div", "pick");
    if (onImage) {
      pick.type = "button";
      pick.setAttribute("aria-label", `Show ${item.name} on the image`);
    }
    const thumb = el("span", "thumb");
    const canvas = document.createElement("canvas");
    canvas.width = 112;
    canvas.height = 112;
    thumb.append(canvas);

    const text = el("span", "row-text");
    const nameRow = el("span", "row-name");
    if (onImage) nameRow.append(el("span", "no", pad(index + 1)));
    nameRow.append(el("span", "name", display(item.name)));
    text.append(nameRow);
    text.append(metaLine(item));
    pick.append(thumb, text);
    row.append(pick, el("span", `tag tag-${label}`, LABELS[label]));

    const links = el("div", "row-links");
    const shopVerb = label === "similar" ? "Find similar" : "Shop";
    const chips = el("div", "chips");
    (item.shop || []).forEach((link, i) => {
      const a = chip(link, i === 0 ? "chip chip-main" : "chip", `, ${shopVerb} ${item.name} (opens in a new tab)`);
      if (a) chips.append(a);
    });
    if (chips.children.length) links.append(chips);
    const cheaperLinks = (item.cheaper || []).map((link) => {
      const href = safeHref(link.url);
      if (!href) return null;
      const a = el("a", null, link.retailer_name);
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.append(el("span", "sr-only", `, cheaper options for ${item.name} (opens in a new tab)`));
      return a;
    }).filter(Boolean);
    if (cheaperLinks.length) {
      const cheaper = el("p", "cheaper");
      cheaper.append(el("span", null, item.cheaper_is_dupe ? "Lookalikes" : "Cheaper"), ...cheaperLinks);
      links.append(cheaper);
    }
    if (links.children.length) row.append(links);

    if (onImage) {
      pick.addEventListener("click", () => (selected === index ? closeSelection() : select(index)));
      row.addEventListener("pointerenter", () => { pointerHot = index; setHot(); });
      row.addEventListener("pointerleave", () => { pointerHot = null; setHot(); });
      pick.addEventListener("focus", () => { focusHot = index; setHot(); });
      pick.addEventListener("blur", () => { focusHot = null; setHot(); });
      pick.addEventListener("keydown", (event) => {
        const n = boxed.length;
        let j = null;
        if (event.key === "ArrowDown") j = (index + 1) % n;
        if (event.key === "ArrowUp") j = (index - 1 + n) % n;
        if (j === null) return;
        event.preventDefault();
        rowEls[j].querySelector(".pick").focus();
        if (selected !== null) select(j);
      });
      rowEls[index] = row;
      thumbs[index] = canvas;
    } else {
      thumb.hidden = true;
      row.classList.add("no-thumb");
    }
    return row;
  }

  // Thumbnail: the item's box from the photo, cropped square on the swatch colour.
  function drawThumb(index) {
    const canvas = thumbs[index];
    const img = previewImg;
    if (!canvas || !img.naturalWidth || shapes[index]) return;
    const [y0, x0, y1, x1] = boxed[index].box;
    const W = img.naturalWidth;
    const H = img.naturalHeight;
    const cx = ((x0 + x1) / 2000) * W;
    const cy = ((y0 + y1) / 2000) * H;
    const side = Math.max(((x1 - x0) / 1000) * W, ((y1 - y0) / 1000) * H) * 1.12;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height); // the swatch behind it is CSS, so it follows the theme
    try {
      ctx.drawImage(img, cx - side / 2, cy - side / 2, side, side, 0, 0, canvas.width, canvas.height);
    } catch { /* image not decodable yet */ }
  }

  // Once an item's outline is traced, its thumbnail becomes the cut-out itself.
  function drawCutThumb(index, data) {
    if (thumbs[index]) drawCut(thumbs[index], data);
  }
  function drawCut(canvas, data) {
    const [x0, y0, x1, y1] = data.rect;
    const cw = x1 - x0;
    const ch = y1 - y0;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const s = Math.min((canvas.width * 0.86) / cw, (canvas.height * 0.86) / ch);
    ctx.drawImage(data.canvas, (canvas.width - cw * s) / 2, (canvas.height - ch * s) / 2, cw * s, ch * s);
    canvas.parentElement.classList.add("is-cut");
  }

  // ---- Image source -------------------------------------------------------------

  function revokePreviewUrl() {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    }
  }

  function pinimgUrl(source) {
    try {
      const u = new URL(source);
      return u.protocol === "https:" && u.hostname === "i.pinimg.com" ? u.href : null;
    } catch {
      return null;
    }
  }

  // Where to load an image from: i.pinimg.com goes through the server's same-origin
  // copy (so the outline tracer can read the pixels); the bundled examples are local.
  function imageSrc(source) {
    if (typeof source === "string" && /^assets\/(examples\/)?[\w.-]+$/.test(source)) return source;
    const pin = pinimgUrl(source);
    return pin && `/image?url=${encodeURIComponent(pin)}`;
  }

  // Shows a File (object URL) or an i.pinimg.com image on the stage. Pin links only
  // resolve to an image once the server answers, so the stage waits until then.
  // Setting src again after clearing it always refires load, which starts the develop.
  function showStage(source) {
    let src = null;
    if (source instanceof File) {
      revokePreviewUrl();
      objectUrl = URL.createObjectURL(source);
      src = objectUrl;
    } else {
      src = imageSrc(source);
    }
    if (!src) {
      previewImg.removeAttribute("src");
      media.hidden = true;
      stageWait.hidden = false;
      return;
    }
    stageWait.hidden = true;
    media.hidden = false;
    if (previewImg.getAttribute("src") === src) return; // same image, keep its state
    media.classList.remove("is-live", "is-settled");
    previewImg.removeAttribute("src");
    previewImg.src = src;
  }

  previewImg.addEventListener("load", () => {
    if (previewImg.naturalWidth && previewImg.naturalHeight) {
      media.style.setProperty("--ratio", String(previewImg.naturalWidth / previewImg.naturalHeight));
    }
    media.classList.add("is-live");
    boxed.forEach((_, i) => drawThumb(i));
    startShapes();
  });
  previewImg.addEventListener("transitionend", (event) => {
    if (event.propertyName === "filter" && media.classList.contains("is-live")) media.classList.add("is-settled");
  });
  previewImg.addEventListener("error", () => {
    media.hidden = true;
    closeSelection();
  });

  // ---- Stage: hotspots, spotlight, framing ------------------------------------

  function splitItems(items) {
    const withBox = [];
    const without = [];
    for (const item of items || []) {
      const box = validBox(item.box);
      if (box) withBox.push({ item, box });
      else without.push(item);
    }
    withBox.sort((a, b) => a.box[0] - b.box[0] || a.box[1] - b.box[1]);
    return { boxed: withBox, rest: without };
  }

  function validBox(box) {
    if (!Array.isArray(box) || box.length !== 4) return null;
    if (!box.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
    const [y0, x0, y1, x1] = box.map((n) => Math.min(1000, Math.max(0, n)));
    return y1 > y0 && x1 > x0 ? [y0, x0, y1, x1] : null;
  }

  function setHot() {
    const shown = focusHot ?? pointerHot;
    hotEls.forEach((b, i) => b.classList.toggle("is-hot", i === shown));
    rowEls.forEach((r, i) => r && r.classList.toggle("is-hot", i === shown));
    shapes.forEach((sh, i) => sh && sh.el.classList.toggle("is-hot", i === shown));
    const shaped = shown !== null && !!shapes[shown];
    stage.classList.toggle("is-spot", shown !== null && !shaped);
    stage.classList.toggle("is-shape-spot", shaped);
    if (shown !== null && !shaped) {
      const [y0, x0, y1, x1] = boxed[shown].box;
      spotlight.style.left = `${x0 / 10}%`;
      spotlight.style.top = `${y0 / 10}%`;
      spotlight.style.width = `${(x1 - x0) / 10}%`;
      spotlight.style.height = `${(y1 - y0) / 10}%`;
    }
  }

  function makeHotspot(entry, index) {
    const { item, box } = entry;
    const [y0, x0, y1, x1] = box.map((n) => n / 10); // percent of the image
    const label = labelOf(item);
    const btn = el("button", "hotspot");
    btn.type = "button";
    btn.tabIndex = -1; // the list rows are the keyboard path; the image is for pointing
    btn.setAttribute("aria-hidden", "true");
    btn.style.setProperty("--x", `${x0}%`);
    btn.style.setProperty("--y", `${y0}%`);
    btn.style.setProperty("--w", `${x1 - x0}%`);
    btn.style.setProperty("--h", `${y1 - y0}%`);
    btn.style.setProperty("--i", String(index));
    btn.dataset.cap = y0 > 22 ? "above" : "below";
    btn.dataset.align = x0 > 60 ? "end" : "start";

    const caption = el("span", "caption");
    caption.append(el("span", "cap-name", display(item.name)), el("span", `tag cap-label tag-${label}`, LABELS[label]));
    btn.append(el("span", "corners"), el("span", "frame-no", pad(index + 1)), caption);

    btn.addEventListener("pointerenter", () => { pointerHot = index; setHot(); });
    btn.addEventListener("pointerleave", () => { pointerHot = null; setHot(); });
    btn.addEventListener("click", () => select(index, true));
    return btn;
  }

  // Maps one axis so the point lands at the centre of the visible frame and the image never
  // leaves a gap. off = where the untransformed image starts, p = point inside the image.
  function axis(frame, stageSize, mediaSize, p, s) {
    const off = (stageSize - mediaSize) / 2;
    const scaled = s * mediaSize;
    if (scaled <= frame) return (frame - scaled) / 2 - off;
    const t = frame / 2 - (off + s * p);
    return Math.min(-off, Math.max(frame - off - scaled, t));
  }

  // Reduced motion gets the same framing applied instantly, without the zoom.
  function frame(index) {
    const reduce = reduceMQ.matches;
    const W = media.offsetWidth;
    const H = media.offsetHeight;
    const sx = stage.clientWidth;
    const sy = stage.clientHeight;
    const [y0, x0, y1, x1] = boxed[index].box.map((n) => n / 1000);
    const bw = (x1 - x0) * W;
    const bh = (y1 - y0) * H;
    const s = reduce ? 1 : Math.min(2.6, Math.max(1, Math.min((0.5 * sy) / bh, (0.5 * sx) / bw)));
    const tx = axis(sx, sx, W, ((x0 + x1) / 2) * W, s);
    const ty = axis(sy, sy, H, ((y0 + y1) / 2) * H, s);
    media.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
    stage.style.setProperty("--inv", String(1 / s));
  }

  // fromImage: chosen on the photo, so bring its row into view in the list.
  function select(index, fromImage) {
    selected = index;
    hotEls.forEach((b, i) => b.classList.toggle("is-active", i === index));
    rowEls.forEach((r, i) => {
      if (!r) return;
      r.classList.toggle("is-active", i === index);
      const pick = r.querySelector(".pick");
      if (i === index) pick.setAttribute("aria-current", "true");
      else pick.removeAttribute("aria-current");
    });
    setActiveShape(index);
    stage.classList.add("is-cine");
    if (!media.hidden) frame(index);
    if (fromImage && rowEls[index]) {
      rowEls[index].scrollIntoView({ block: "nearest", behavior: reduceMQ.matches ? "auto" : "smooth" });
    }
  }

  function closeSelection() {
    if (selected === null) return;
    selected = null;
    stage.classList.remove("is-cine");
    hotEls.forEach((b) => b.classList.remove("is-active"));
    rowEls.forEach((r) => {
      if (!r) return;
      r.classList.remove("is-active");
      r.querySelector(".pick").removeAttribute("aria-current");
    });
    setActiveShape(null);
    media.style.transform = "";
    stage.style.setProperty("--inv", "1");
  }

  function clearStage() {
    closeSelection();
    boxed = [];
    hotEls = [];
    hotspotsEl.replaceChildren();
    shapeRun++;
    shapes = [];
    shapesEl.replaceChildren();
    stage.classList.remove("is-shape-spot", "is-lifted");
    hud.hidden = true;
    pointerHot = null;
    focusHot = null;
    setHot();
  }

  function render(data, note) {
    stopRec();
    loadingEl.hidden = true;
    clearStage();
    clearList();
    const split = splitItems(data.items);
    boxed = split.boxed;

    hotEls = boxed.map((entry, i) => makeHotspot(entry, i));
    hotspotsEl.replaceChildren(...hotEls);
    hotspotsEl.classList.toggle("is-dense", hotEls.length > 16);

    itemsEl.replaceChildren(...boxed.map((entry, i) => renderRow(entry.item, i)));
    alsoEl.replaceChildren(...split.rest.map((item) => renderRow(item, -1)));
    alsoBox.hidden = split.rest.length === 0;
    if (!boxed.length && split.rest.length) {
      // No positions at all: list them as the main list.
      itemsEl.replaceChildren(...alsoEl.children);
      alsoBox.hidden = true;
    }
    if (previewImg.complete && previewImg.naturalWidth) boxed.forEach((_, i) => drawThumb(i));
    startShapes();

    const n = data.items ? data.items.length : 0;
    titleEl.textContent = n ? `${n} ${n === 1 ? "item" : "items"}` : "No items found";
    if (!n) itemsEl.replaceChildren(el("li", "empty", "Nothing in this image looks like something you can buy"));
    statusEl.textContent = note;
    renderSource(data.source);
    $("disclosure").textContent = data.disclosure || "";
    panelBody.scrollTop = 0;
  }

  // Clicking an outlined item selects it; clicking the backdrop pulls back out.
  stage.addEventListener("click", (event) => {
    if (event.target.closest(".hotspot")) return;
    const hit = hitTest(event);
    if (hit !== null) select(hit, true);
    else closeSelection();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && selected !== null) closeSelection();
  });
  window.addEventListener("resize", () => {
    if (selected !== null && !media.hidden) frame(selected);
  });

  // ---- Outlines: traced item shapes, the lift and the tilt -----------------------

  // Waits until both the image and the items are in, then traces outlines in the
  // background. The brackets stay until each item's outline arrives.
  function startShapes() {
    if (!boxed.length || !media.classList.contains("is-live") || shapes.length) return;
    const src = previewImg.currentSrc || previewImg.src;
    if (!src) return;
    const boxes = boxed.map((b) => b.box);
    const key = src + JSON.stringify(boxes);
    const run = ++shapeRun;
    shapes = new Array(boxed.length).fill(null);
    const cached = shapeCache.get(key);
    if (cached) {
      cached.forEach((data, i) => data && addShape(i, data, false));
      return;
    }
    const traced = new Array(boxed.length).fill(null);
    let done = 0;
    const isStale = () => run !== shapeRun;
    // The examples carry their outlines, so there is no model to load: they arrive
    // one after another, largest first, as a live trace would.
    const baked = boxed.map((b) => b.item.shape);
    if (baked.some(Boolean)) {
      import("./segment.js")
        .then(({ bakedShape }) => {
          const order = baked.map((b, i) => [i, b ? b.area : 0]).filter(([, a]) => a).sort((a, b) => b[1] - a[1]);
          const step = reduceMQ.matches ? 0 : Math.min(140, 1400 / order.length);
          order.forEach(([i], k) => setTimeout(() => {
            if (isStale()) return;
            const data = bakedShape(previewImg, baked[i]);
            if (!data) return;
            traced[i] = data;
            addShape(i, data, true);
            if (++done === order.length) shapeCache.set(key, traced);
          }, 200 + k * step));
        })
        .catch((err) => console.warn("Bunchlook: example outlines unavailable, keeping brackets.", err));
      return;
    }
    const show = (text) => {
      if (isStale()) return;
      hud.textContent = text;
      hud.hidden = !text;
    };
    import("./segment.js")
      .then(({ segment }) => segment(src, boxes, {
        isStale,
        onProgress: (f) => show(`Loading outlines ${String(Math.round(f * 100)).padStart(2, " ")}%`),
        onStatus: (s) => {
          if (s === "reading") show(`Tracing ${pad(0)}/${pad(boxes.length)}`);
          if (s === "done") {
            shapeCache.set(key, traced);
            show("");
          }
        },
        onShape: (i, data) => {
          if (isStale()) return;
          traced[i] = data;
          show(`Tracing ${pad(++done)}/${pad(boxes.length)}`);
          addShape(i, data, true);
        },
      }))
      .catch((err) => {
        console.warn("Bunchlook: outlines unavailable, keeping brackets.", err);
        show("");
      });
  }

  // An item's traced shape: the cut-out, a light sweep and the outline, placed over
  // its spot on the photo. tilt is the layer that leans toward the pointer.
  function shapeEl(data, label) {
    const [x0, y0, x1, y1] = data.rect;
    const cw = x1 - x0;
    const ch = y1 - y0;
    const node = document.createElement("div");
    node.className = "shape";
    node.style.left = `${(x0 / data.w) * 100}%`;
    node.style.top = `${(y0 / data.h) * 100}%`;
    node.style.width = `${(cw / data.w) * 100}%`;
    node.style.height = `${(ch / data.h) * 100}%`;
    node.style.setProperty("--label", `var(--hue-${label})`);

    const lift = node.appendChild(document.createElement("div"));
    lift.className = "shape-lift";
    const tilt = lift.appendChild(document.createElement("div"));
    tilt.className = "shape-tilt";

    const cut = document.createElement("canvas");
    cut.width = cw;
    cut.height = ch;
    cut.getContext("2d").drawImage(data.canvas, 0, 0);
    cut.className = "shape-cut";

    // Light sweep across the item while it is lifted, clipped to its silhouette.
    const sheen = document.createElement("span");
    sheen.className = "shape-sheen";
    const maskUrl = `url("${data.canvas.toDataURL()}")`;
    sheen.style.maskImage = maskUrl;
    sheen.style.webkitMaskImage = maskUrl;

    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", `0 0 ${cw} ${ch}`);
    svg.setAttribute("preserveAspectRatio", "none");
    svg.classList.add("shape-line");
    for (const cls of ["line-glow", "line-ink"]) {
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("d", data.path);
      path.setAttribute("pathLength", "1");
      path.setAttribute("class", cls);
      svg.append(path);
    }
    tilt.append(cut, sheen, svg);
    return { node, tilt };
  }

  function addShape(index, data, arriving) {
    const { node, tilt } = shapeEl(data, labelOf(boxed[index].item));
    shapesEl.append(node);

    shapes[index] = { el: node, tilt, data };
    hotEls[index]?.classList.add("has-shape");
    drawCutThumb(index, data);
    if (arriving && !reduceMQ.matches) {
      node.classList.add("is-arriving");
      node.addEventListener("animationend", () => node.classList.remove("is-arriving"), { once: true });
    }
    setHot();
    if (selected === index) setActiveShape(index);
  }

  function setActiveShape(index) {
    shapes.forEach((sh, i) => {
      if (!sh) return;
      sh.el.classList.toggle("is-active", i === index);
      if (i !== index) setTilt(sh, 0, 0);
    });
    stage.classList.toggle("is-lifted", index !== null && !!shapes[index]);
  }

  function setTilt(sh, rx, ry) {
    sh.tilt.style.setProperty("--rx", `${rx.toFixed(2)}deg`);
    sh.tilt.style.setProperty("--ry", `${ry.toFixed(2)}deg`);
    sh.tilt.style.setProperty("--mx", `${(50 + ry * 4).toFixed(1)}%`);
    sh.tilt.style.setProperty("--my", `${(50 - rx * 4).toFixed(1)}%`);
  }

  // Which item is under the pointer, by its traced shape (smallest wins when shapes
  // overlap, so a wallet inside a bag stays reachable). Unshaped items keep their buttons.
  function hitTest(event) {
    const r = media.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const u = (event.clientX - r.left) / r.width;
    const v = (event.clientY - r.top) / r.height;
    let hit = null;
    let hitArea = Infinity;
    shapes.forEach((sh, i) => {
      if (!sh) return;
      const { rect, w, h, alpha, area } = sh.data;
      const x = Math.floor(u * w) - rect[0];
      const y = Math.floor(v * h) - rect[1];
      const cw = rect[2] - rect[0];
      if (x < 0 || y < 0 || x >= cw || y >= rect[3] - rect[1]) return;
      if (alpha[y * cw + x] && area < hitArea) {
        hit = i;
        hitArea = area;
      }
    });
    return hit;
  }

  stage.addEventListener("pointermove", (event) => {
    if (!shapes.some(Boolean)) return;
    if (!event.target.closest(".hotspot")) {
      const hit = hitTest(event);
      if (hit !== pointerHot) {
        pointerHot = hit;
        setHot();
      }
      stage.classList.toggle("is-pointing", hit !== null);
    }
    // The lifted item leans toward the pointer.
    const sh = selected !== null && shapes[selected];
    if (sh && !reduceMQ.matches && event.pointerType === "mouse") {
      const r = sh.el.getBoundingClientRect();
      const dx = Math.max(-1, Math.min(1, (event.clientX - (r.left + r.width / 2)) / Math.max(r.width, 200)));
      const dy = Math.max(-1, Math.min(1, (event.clientY - (r.top + r.height / 2)) / Math.max(r.height, 200)));
      setTilt(sh, -dy * 12, dx * 14);
    }
  });
  stage.addEventListener("pointerleave", () => {
    stage.classList.remove("is-pointing");
    if (pointerHot !== null && shapes[pointerHot]) {
      pointerHot = null;
      setHot();
    }
    const sh = selected !== null && shapes[selected];
    if (sh) setTilt(sh, 0, 0);
  });

  // ---- Requests -----------------------------------------------------------------

  async function runRequest(requestFn, previewSource, rerunFn) {
    if (STATIC) {
      errorBox.replaceChildren(el("p", "alert", STATIC_NOTE));
      return;
    }
    rerun = rerunFn;
    const signal = reset();
    setView("work");
    titleEl.textContent = "Finding items";
    statusEl.textContent = "";
    loadingEl.hidden = false;
    startRec();
    showStage(previewSource);
    try {
      const res = await requestFn(signal);
      const payload = await res.json().catch(() => null);
      if (signal.aborted) return;
      if (!res.ok) return showError(detailText(payload, res));
      showStage(previewSource instanceof File ? previewSource : (payload && payload.image_url) || previewSource);
      render(payload, payload.cached ? "Saved result" : "New analysis");
    } catch {
      if (!signal.aborted) showError("Could not reach Bunchlook. Check that the server is running and try again");
    }
  }

  function analyze(url) {
    return runRequest(
      (signal) => fetch("/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image_url: url, include_dupes: true, region: regionSel.value, client_id: CLIENT_ID }),
        signal,
      }),
      url,
      () => analyze(url),
    );
  }

  function analyzeFile(file) {
    if (!file.type.startsWith("image/")) return showError("That file isn't an image");
    const params = new URLSearchParams({ client_id: CLIENT_ID, include_dupes: "true", region: regionSel.value });
    return runRequest(
      (signal) => fetch(`/analyze-upload?${params}`, {
        method: "POST",
        headers: { "Content-Type": file.type },
        body: file,
        signal,
      }),
      file,
      () => analyzeFile(file),
    );
  }

  // ---- Examples: bundled results, each with its photo and baked outlines ----------

  let examplesList = null;
  function examples() {
    if (!examplesList) {
      examplesList = fetch("examples/index.json").then((r) => {
        if (!r.ok) throw new Error(`examples: ${r.status}`);
        return r.json();
      });
      examplesList.catch(() => { examplesList = null; });
    }
    return examplesList;
  }

  async function fetchExample(file, signal) {
    if (!/^[\w-]+\.json$/.test(file)) throw new Error("bad example name");
    const res = await fetch(`examples/${file}`, { signal });
    if (!res.ok) throw new Error(`example: ${res.status}`);
    return res.json();
  }

  // A random example not seen yet (remembered across visits), so the examples come
  // round in turn instead of the same one again and again. Never the one on show.
  function nextExample(list, current) {
    let seen = [];
    try { seen = JSON.parse(localStorage.getItem("bunchlook_examples_seen")) || []; } catch { /* storage blocked */ }
    let fresh = list.filter((e) => e.file !== current && !seen.includes(e.file));
    if (!fresh.length) {
      seen = [];
      fresh = list.filter((e) => e.file !== current);
    }
    const pick = fresh[Math.floor(Math.random() * fresh.length)] || list[0];
    seen.push(pick.file);
    try { localStorage.setItem("bunchlook_examples_seen", JSON.stringify(seen)); } catch { /* storage blocked */ }
    return pick;
  }

  let showcaseFile = null;  // the example on the landing page, opened first
  let exampleFile = null;   // the example in the workspace

  async function showExample(file) {
    rerun = () => showExample(file);
    const signal = reset();
    setView("work");
    try {
      const data = await fetchExample(file, signal);
      exampleFile = file;
      showStage(data.image_url || "");
      render(data, "Example");
      nextExampleBtn.hidden = false;
    } catch {
      if (!signal.aborted) showError("Could not load the example");
    }
  }

  async function openExample() {
    try {
      const list = await examples();
      let file = showcaseFile;
      showcaseFile = null; // the landing example once, then new ones
      if (!file) file = nextExample(list, exampleFile).file;
      showExample(file);
    } catch {
      showError("Could not load the example");
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const url = urlInput.value.trim();
    if (url) return analyze(url);
    errorBox.replaceChildren(el("p", "alert", "Upload a photo, or paste a link"));
    urlInput.focus();
  });
  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    urlInput.value = "";
    analyzeFile(file);
    fileInput.value = ""; // choosing the same file again still triggers change
  });
  $("sample-btn").addEventListener("click", openExample);
  nextExampleBtn.addEventListener("click", openExample);

  // Light or dark: follows the system until the visitor picks one, then remembers it.
  const themeBtn = $("theme-btn");
  const syncThemeBtn = () => {
    const dark = document.documentElement.dataset.theme === "dark";
    themeBtn.setAttribute("aria-pressed", String(dark));
  };
  syncThemeBtn();
  themeBtn.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("bunchlook_theme", next); } catch { /* storage blocked */ }
    syncThemeBtn();
  });
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (event) => {
    let saved = null;
    try { saved = localStorage.getItem("bunchlook_theme"); } catch { /* storage blocked */ }
    if (saved) return;
    document.documentElement.dataset.theme = event.matches ? "dark" : "light";
    syncThemeBtn();
  });
  regionSel.addEventListener("change", () => {
    try { localStorage.setItem("bunchlook_region", regionSel.value); } catch { /* storage blocked */ }
    if (rerun) rerun(); // saved analyses come back instantly with the new region's stores
  });

  // Drop an image anywhere on the page.
  let dragDepth = 0;
  const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes("Files");
  document.addEventListener("dragenter", (event) => {
    if (!hasFiles(event)) return;
    dragDepth++;
    document.body.classList.add("is-dragging");
  });
  document.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) document.body.classList.remove("is-dragging");
  });
  document.addEventListener("dragover", (event) => { if (hasFiles(event)) event.preventDefault(); });
  document.addEventListener("drop", (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth = 0;
    document.body.classList.remove("is-dragging");
    const file = event.dataTransfer.files[0];
    if (file) analyzeFile(file);
  });
  // Pasting an image (not a link) analyses it straight away.
  document.addEventListener("paste", (event) => {
    const file = [...(event.clipboardData?.files || [])].find((f) => f.type.startsWith("image/"));
    if (file) {
      event.preventDefault();
      analyzeFile(file);
    }
  });

  // ---- Landing showcase: an example, its items lifting off the photo in turn -------

  function showcaseRow(item, i, cut) {
    const row = el("div", "row");
    const thumb = el("span", "thumb is-cut");
    const canvas = document.createElement("canvas");
    canvas.width = 112;
    canvas.height = 112;
    thumb.append(canvas);
    if (cut) drawCut(canvas, cut);
    const text = el("span", "row-text");
    const nameRow = el("span", "row-name");
    nameRow.append(el("span", "no", pad(i + 1)), el("span", "name", display(item.name)));
    text.append(nameRow);
    text.append(metaLine(item));
    const pick = el("div", "pick");
    pick.append(thumb, text);
    const label = labelOf(item);
    const chips = el("div", "chips");
    (item.shop || []).slice(0, 3).forEach((l, k) => chips.append(el("span", k ? "chip" : "chip chip-main", l.retailer_name)));
    const links = el("div", "row-links");
    links.append(chips);
    row.append(pick, el("span", `tag tag-${label}`, LABELS[label]), links);
    return row;
  }

  (async function buildShowcase() {
    const showcase = $("showcase");
    try {
      const list = await examples();
      const entry = nextExample(list, null);
      const data = await fetchExample(entry.file);
      const src = imageSrc(data.image_url || "");
      if (!src) return;
      const img = $("showcase-img");
      const marks = $("showcase-marks");
      const panel = $("showcase-panel");
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
        img.src = src;
      });
      const { bakedShape } = await import("./segment.js");
      showcase.hidden = false;
      const place = () => {
        marks.style.left = `${img.offsetLeft}px`;
        marks.style.top = `${img.offsetTop}px`;
        marks.style.width = `${img.offsetWidth}px`;
        marks.style.height = `${img.offsetHeight}px`;
      };
      place();
      window.addEventListener("resize", place);

      // Every item is outlined and takes a turn lifting off the photo. The panel floats
      // over one lower corner; when the item in turn is under it, it moves across.
      const shaped = data.items.filter((it) => validBox(it.box) && it.shape);
      let panelX = 0; // how far the panel is moved right, in px
      // Share of an item's box the panel would cover if moved dx px right.
      const covered = (it, dx) => {
        const ir = img.getBoundingClientRect();
        const pr = panel.getBoundingClientRect();
        const [y0, x0, y1, x1] = validBox(it.box).map((n) => n / 1000);
        const l = ir.left + x0 * ir.width;
        const r = ir.left + x1 * ir.width;
        const t = ir.top + y0 * ir.height;
        const b = ir.top + y1 * ir.height;
        const pl = pr.left - panelX + dx;
        const overlap = Math.max(0, Math.min(r, pl + pr.width) - Math.max(l, pl))
          * Math.max(0, Math.min(b, pr.bottom) - Math.max(t, pr.top));
        return overlap / ((r - l) * (b - t) || 1);
      };
      const movePanelFor = (it) => {
        const far = Math.max(0, showcase.clientWidth - panel.offsetWidth);
        const here = covered(it, panelX);
        const there = covered(it, panelX ? 0 : far);
        if (here > 0.25 && there < here) panelX = panelX ? 0 : far;
        panel.style.transform = panelX ? `translateX(${panelX}px)` : "";
      };
      const cuts = shaped.map((it) => bakedShape(img, it.shape));
      if (!cuts.length || cuts.some((c) => !c)) throw new Error("example outlines don't fit");
      showcaseFile = entry.file;
      if (entry.about) showcase.setAttribute("aria-label", `Example result: ${entry.about}, each item found`);

      // Largest first, so the big pieces draw in before the small ones.
      const order = shaped.map((_, i) => i).sort((a, b) => cuts[b].area - cuts[a].area);
      const stagger = Math.min(260, 1600 / shaped.length);
      const nodes = shaped.map((item, i) => {
        const { node } = shapeEl(cuts[i], labelOf(item));
        node.style.setProperty("--i", String(order.indexOf(i)));
        node.style.setProperty("--stagger", `${stagger}ms`);
        node.append(el("span", "frame-no", pad(i + 1)));
        marks.append(node);
        return node;
      });
      const turns = order;

      // The panel: the item in turn, then the next two.
      const showRows = (k, hot) => {
        const idx = [0, 1, 2].map((d) => turns[(k + d) % turns.length]).filter((v, d, a) => a.indexOf(v) === d);
        panel.replaceChildren(...idx.map((i, d) => {
          const row = showcaseRow(shaped[i], i, cuts[i]);
          if (d === 0 && hot) row.classList.add("is-hot");
          return row;
        }));
      };
      showRows(0, false);

      // The outlines draw themselves in, then each item takes a turn lifting off the
      // photo while it leads the panel. Still for reduced motion.
      if (reduceMQ.matches) return;
      marks.classList.add("is-intro");
      let turn = -1;
      const next = () => {
        if (landing.hidden || document.hidden) return;
        marks.classList.remove("is-intro");
        turn = (turn + 1) % turns.length;
        nodes.forEach((n, i) => n.classList.toggle("is-hot", i === turns[turn]));
        showRows(turn, true);
        movePanelFor(shaped[turns[turn]]);
        showcase.classList.add("is-spot");
      };
      setTimeout(() => {
        next();
        setInterval(next, 2600);
      }, 1500 + shaped.length * stagger);
    } catch {
      showcase.hidden = true;
    }
  })();
})();
