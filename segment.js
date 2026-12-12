// Item outlines for the stage: SAM 2.1 (tiny) runs in the browser, prompted with each
// item's box from the vision model, and returns a pixel mask. From the mask we build
// a cut-out of the item (for the lift) and a traced SVG outline (for the border).
// Everything here is best-effort: if the model can't load, the page keeps its brackets.

const TRANSFORMERS = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js";
const MODEL_ID = "onnx-community/sam2.1-hiera-tiny-ONNX";

let loading = null;

async function pickDevice() {
  try {
    if (navigator.gpu && (await navigator.gpu.requestAdapter())) return "webgpu";
  } catch { /* no WebGPU */ }
  return "wasm";
}

// Loads the library and model once. onProgress(0..1) reports the first download.
function load(onProgress) {
  if (!loading) {
    loading = (async () => {
      const tf = await import(TRANSFORMERS);
      tf.env.allowLocalModels = false;
      const device = await pickDevice();
      const files = new Map();
      const progress_callback = (p) => {
        if (p.status !== "progress" || !p.total) return;
        files.set(p.file, [p.loaded, p.total]);
        let loaded = 0;
        let total = 0;
        for (const [l, t] of files.values()) { loaded += l; total += t; }
        // Small config files finish first; only report once the weights are in the total.
        if (total > 4e6) onProgress?.(loaded / total);
      };
      const dtype = device === "webgpu"
        ? { vision_encoder: "fp16", prompt_encoder_mask_decoder: "fp16" }
        : { vision_encoder: "q8", prompt_encoder_mask_decoder: "q8" };
      const [model, processor] = await Promise.all([
        tf.Sam2Model.from_pretrained(MODEL_ID, { device, dtype, progress_callback }),
        tf.AutoProcessor.from_pretrained(MODEL_ID),
      ]);
      return { tf, model, processor, device };
    })();
    loading.catch(() => { loading = null; });
  }
  return loading;
}

// ---- Mask geometry ---------------------------------------------------------

// Keeps the mask inside the item's box (plus a small margin) so it can't leak into
// neighbours, then drops specks: only components at least 4% of the largest survive.
function cleanMask(bits, w, h, rect) {
  const [bx0, by0, bx1, by1] = rect;
  const lab = new Int32Array(w * h);
  const sizes = [0];
  const stack = [];
  for (let y = by0; y < by1; y++) {
    for (let x = bx0; x < bx1; x++) {
      const i = y * w + x;
      if (!bits[i] || lab[i]) continue;
      const id = sizes.length;
      let size = 0;
      lab[i] = id;
      stack.push(i);
      while (stack.length) {
        const j = stack.pop();
        size++;
        const jx = j % w;
        const jy = (j - jx) / w;
        if (jx > bx0 && bits[j - 1] && !lab[j - 1]) { lab[j - 1] = id; stack.push(j - 1); }
        if (jx < bx1 - 1 && bits[j + 1] && !lab[j + 1]) { lab[j + 1] = id; stack.push(j + 1); }
        if (jy > by0 && bits[j - w] && !lab[j - w]) { lab[j - w] = id; stack.push(j - w); }
        if (jy < by1 - 1 && bits[j + w] && !lab[j + w]) { lab[j + w] = id; stack.push(j + w); }
      }
      sizes.push(size);
    }
  }
  const largest = Math.max(0, ...sizes);
  const keep = sizes.map((s) => s > 0 && s >= largest * 0.04);
  return { lab, keep, sizes, area: sizes.reduce((a, s, id) => a + (keep[id] ? s : 0), 0) };
}

const DIRS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];

// Moore-neighbour trace of one component's outer boundary, starting at its first
// pixel in raster order (so its west neighbour is background).
function trace(lab, w, h, id, sx, sy) {
  const inside = (x, y) => x >= 0 && y >= 0 && x < w && y < h && lab[y * w + x] === id;
  const pts = [[sx, sy]];
  let cx = sx;
  let cy = sy;
  let back = 4;
  let first = -1;
  for (let guard = 0; guard < w * h * 4; guard++) {
    let moved = -1;
    for (let k = 1; k <= 8; k++) {
      const d = (back + k) % 8;
      if (inside(cx + DIRS[d][0], cy + DIRS[d][1])) { moved = d; break; }
    }
    if (moved < 0) break; // single pixel
    if (cx === sx && cy === sy && moved === first) break;
    if (first < 0) first = moved;
    const prev = (moved + 7) % 8; // the background cell checked just before
    const px = cx + DIRS[prev][0];
    const py = cy + DIRS[prev][1];
    cx += DIRS[moved][0];
    cy += DIRS[moved][1];
    back = DIRS.findIndex(([dx, dy]) => dx === px - cx && dy === py - cy);
    pts.push([cx, cy]);
  }
  return pts;
}

// Ramer-Douglas-Peucker on a closed ring. The trace ends where it starts, so split the
// ring at the point farthest from the start; otherwise the first chord has no length.
function simplify(pts, eps) {
  if (pts.length < 4) return pts;
  const [sx, sy] = pts[0];
  let split = 1;
  for (let i = 1; i < pts.length; i++) {
    if (Math.hypot(pts[i][0] - sx, pts[i][1] - sy) > Math.hypot(pts[split][0] - sx, pts[split][1] - sy)) split = i;
  }
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[split] = keep[pts.length - 1] = 1;
  const stack = [[0, split], [split, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a];
    const [bx, by] = pts[b];
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    let far = -1;
    let best = eps;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * pts[i][0] - dx * pts[i][1] + bx * ay - by * ax) / len;
      if (d > best) { best = d; far = i; }
    }
    if (far > 0) {
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

// One pass of Chaikin corner cutting, so the outline reads as drawn, not pixelated.
function smooth(pts) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % pts.length];
    out.push([0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1], [0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1]);
  }
  return out;
}

// SVG path in the crop's own pixel space (origin at the crop's top-left).
function outlinePath(m, w, h, ox, oy) {
  const seen = new Set();
  const parts = [];
  for (let i = 0; i < m.lab.length; i++) {
    const id = m.lab[i];
    if (!id || !m.keep[id] || seen.has(id)) continue;
    seen.add(id);
    const x = i % w;
    const ring = trace(m.lab, w, h, id, x, (i - x) / w);
    if (ring.length < 8) continue;
    const pts = smooth(simplify(ring, 1.1));
    parts.push("M" + pts.map(([px, py]) => `${(px + 0.5 - ox).toFixed(1)} ${(py + 0.5 - oy).toFixed(1)}`).join("L") + "Z");
  }
  return parts.join("");
}

// ---- Shapes ------------------------------------------------------------------

/**
 * Turns the model's full-image mask for one box into a shape, or null when the mask
 * misses. box is [x0, y0, x1, y1] in image pixels. Returns { rect, alpha, area, path }:
 * rect is the crop [x0, y0, x1, y1] in image pixels, alpha the crop's 0/1 mask, and
 * path the outline in crop pixels. No DOM here, so the example builder can use it too.
 */
export function maskToShape(bits, W, H, box) {
  const mx = Math.max(4, (box[2] - box[0]) * 0.04);
  const my = Math.max(4, (box[3] - box[1]) * 0.04);
  const rect = [
    Math.max(0, Math.floor(box[0] - mx)), Math.max(0, Math.floor(box[1] - my)),
    Math.min(W, Math.ceil(box[2] + mx)), Math.min(H, Math.ceil(box[3] + my)),
  ];
  const m = cleanMask(bits, W, H, rect);
  const boxArea = (box[2] - box[0]) * (box[3] - box[1]);
  // A mask that covers almost none of its box is a miss; keep the brackets instead.
  if (m.area < boxArea * 0.08) return null;
  const cw = rect[2] - rect[0];
  const ch = rect[3] - rect[1];
  const alpha = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const id = m.lab[(y + rect[1]) * W + x + rect[0]];
      if (id && m.keep[id]) alpha[y * cw + x] = 1;
    }
  }
  return { rect, alpha, area: m.area, path: outlinePath(m, W, H, rect[0], rect[1]) };
}

// The item cut out of the image: its crop, transparent outside the mask.
export function cutout(img, rect, alpha) {
  const cw = rect[2] - rect[0];
  const ch = rect[3] - rect[1];
  const canvas = document.createElement("canvas");
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, rect[0], rect[1], cw, ch, 0, 0, cw, ch);
  const px = ctx.getImageData(0, 0, cw, ch);
  for (let i = 0; i < alpha.length; i++) if (!alpha[i]) px.data[i * 4 + 3] = 0;
  ctx.putImageData(px, 0, 0);
  return canvas;
}

// Masks travel in example files as run lengths over the crop, row by row, starting
// with a run of 0s: [0s, 1s, 0s, ...].
export function encodeRuns(alpha) {
  const runs = [];
  let value = 0;
  let n = 0;
  for (const a of alpha) {
    if (a === value) { n++; continue; }
    runs.push(n);
    value = a;
    n = 1;
  }
  runs.push(n);
  return runs;
}

export function decodeRuns(runs, size) {
  const alpha = new Uint8Array(size);
  let i = 0;
  runs.forEach((n, k) => {
    if (k % 2) alpha.fill(1, i, i + n);
    i += n;
  });
  return alpha;
}

/**
 * Rebuilds a shape baked into an example file ({ rect, runs, path, area }) on an
 * image that has loaded, in the same form segment() hands to onShape. Null if the
 * shape doesn't fit the image (say, the photo was swapped without re-baking).
 */
export function bakedShape(img, baked) {
  const { rect, runs, path, area } = baked || {};
  const W = img.naturalWidth;
  const H = img.naturalHeight;
  const fits = Array.isArray(rect) && rect.length === 4 && rect.every(Number.isInteger)
    && rect[0] >= 0 && rect[1] >= 0 && rect[2] <= W && rect[3] <= H && rect[2] > rect[0] && rect[3] > rect[1];
  if (!fits || !Array.isArray(runs) || typeof path !== "string" || !(area > 0)) return null;
  const size = (rect[2] - rect[0]) * (rect[3] - rect[1]);
  if (runs.reduce((a, n) => a + n, 0) !== size) return null;
  const alpha = decodeRuns(runs, size);
  return { canvas: cutout(img, rect, alpha), alpha, area, path, rect, w: W, h: H };
}

/** Runs the model on one box and returns its mask bits (full image, [1, 1, H, W]). */
export async function predictMask(model, processor, inputs, embeddings, box) {
  const input_boxes = processor.image_processor.reshape_input_points(
    [[box]], inputs.original_sizes, inputs.reshaped_input_sizes, true,
  );
  const out = await model({ ...embeddings, input_boxes });
  const scores = out.iou_scores.data;
  let best = 0;
  for (let k = 1; k < scores.length; k++) if (scores[k] > scores[best]) best = k;
  const one = out.pred_masks.slice(null, null, [best, best + 1]);
  const [mask] = await processor.post_process_masks(one, inputs.original_sizes, inputs.reshaped_input_sizes);
  return mask.data;
}

// ---- Public API --------------------------------------------------------------

/**
 * Segments every box in the image and calls onShape(index, shape) as each finishes.
 * boxes: [ymin, xmin, ymax, xmax] in 0-1000. shape: { canvas, alpha, area, path, rect, w, h }:
 * canvas is the cut-out crop, alpha its 0/1 mask, rect the crop [x0, y0, x1, y1] in image
 * pixels, path the outline in crop pixels, and w/h the image's pixel size.
 * isStale() lets the caller abandon the run when the image changes.
 */
export async function segment(src, boxes, { onShape, onProgress, onStatus, isStale }) {
  onStatus?.("loading");
  const { tf, model, processor } = await load(onProgress);
  if (isStale()) return;
  onStatus?.("reading");

  const raw = await tf.RawImage.fromURL(src);
  const inputs = await processor(raw);
  const embeddings = await model.get_image_embeddings(inputs);
  if (isStale()) return;

  const W = raw.width;
  const H = raw.height;
  const img = await createImageBitmap(await (await fetch(src)).blob());
  const order = boxes.map((b, i) => [i, (b[2] - b[0]) * (b[3] - b[1])]).sort((a, b) => b[1] - a[1]);

  for (const [index] of order) {
    if (isStale()) return;
    const [y0, x0, y1, x1] = boxes[index];
    const box = [x0 * W / 1000, y0 * H / 1000, x1 * W / 1000, y1 * H / 1000];
    const bits = await predictMask(model, processor, inputs, embeddings, box);
    const shape = maskToShape(bits, W, H, box);
    if (!shape) continue;
    onShape(index, { ...shape, canvas: cutout(img, shape.rect, shape.alpha), w: W, h: H });
    await new Promise((r) => setTimeout(r, 0)); // let the page paint between items
  }
  onStatus?.("done");
}
