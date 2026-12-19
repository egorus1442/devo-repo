/**
 * Простые диаграммы отчёта: модель вставляет в Markdown блоки ```chart и ```flow с JSON,
 * код проверяет их и рисует SVG. Одна и та же картинка идёт в UI и в PDF (pdfmake понимает SVG).
 *
 * chart: {"type":"bar"|"line"|"pie"|"timeline","title":"…","unit":"…","labels":[…],"series":[{"name":"…","values":[…]}]}
 *        для pie — "labels" и "values"; для timeline — "items":[{"date":"…","text":"…"}]
 * flow:  {"title":"…","direction":"TB"|"LR","nodes":[{"id":"a","label":"…"}],"edges":[{"from":"a","to":"b","label":"…"}]}
 */

export interface ChartSeries {
  name: string;
  values: number[];
}

export interface XYChart {
  kind: 'chart';
  type: 'bar' | 'line';
  title: string;
  unit: string;
  labels: string[];
  series: ChartSeries[];
}

export interface PieChart {
  kind: 'chart';
  type: 'pie';
  title: string;
  unit: string;
  labels: string[];
  values: number[];
}

export interface TimelineChart {
  kind: 'chart';
  type: 'timeline';
  title: string;
  items: Array<{ date: string; text: string }>;
}

export type ChartSpec = XYChart | PieChart | TimelineChart;

export interface FlowSpec {
  kind: 'flow';
  title: string;
  direction: 'TB' | 'LR';
  nodes: Array<{ id: string; label: string }>;
  edges: Array<{ from: string; to: string; label: string }>;
}

export type DiagramSpec = ChartSpec | FlowSpec;

export interface RenderedDiagram {
  svg: string;
  width: number;
  height: number;
  title: string;
}

export const DIAGRAM_LANGS = ['chart', 'flow'] as const;

export const PALETTE = ['#3B6FE0', '#14A38B', '#E8A317', '#E05252', '#8B5CF6', '#64748B'];
const FONT = 'Roboto, Inter, Helvetica, Arial, sans-serif';
const INK = '#1F2937';
const MUTED = '#6B7280';
const GRID = '#E5E7EB';

const str = (v: unknown, max = 80): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(/\s/g, '').replace(',', '.')) : NaN;
  return Number.isFinite(n) ? n : null;
};

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text.trim()) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Разбор и проверка блока диаграммы; `null` — блок некорректен и в отчёт не идёт. */
export function parseDiagram(lang: string, text: string): DiagramSpec | null {
  const obj = parseJson(text);
  if (!obj) return null;
  const title = str(obj.title, 100);

  if (lang === 'flow') {
    const seen = new Set<string>();
    const nodes = (Array.isArray(obj.nodes) ? obj.nodes : [])
      .map((n) => {
        const o = (n ?? {}) as Record<string, unknown>;
        const id = str(o.id, 40);
        return { id, label: str(o.label, 90) || id };
      })
      .filter((n) => n.id && !seen.has(n.id) && seen.add(n.id))
      .slice(0, 16);
    if (nodes.length < 2) return null;
    const ids = new Set(nodes.map((n) => n.id));
    const edges = (Array.isArray(obj.edges) ? obj.edges : [])
      .map((e) => {
        const o = (e ?? {}) as Record<string, unknown>;
        return { from: str(o.from, 40), to: str(o.to, 40), label: str(o.label, 40) };
      })
      .filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to)
      .slice(0, 30);
    if (edges.length === 0) return null;
    const direction = str(obj.direction).toUpperCase() === 'LR' ? 'LR' : 'TB';
    return { kind: 'flow', title, direction, nodes, edges };
  }

  if (lang !== 'chart') return null;
  const type = str(obj.type).toLowerCase();
  const unit = str(obj.unit, 16);

  if (type === 'timeline') {
    const items = (Array.isArray(obj.items) ? obj.items : [])
      .map((it) => {
        const o = (it ?? {}) as Record<string, unknown>;
        return { date: str(o.date, 30), text: str(o.text, 160) };
      })
      .filter((it) => it.date && it.text)
      .slice(0, 12);
    return items.length >= 2 ? { kind: 'chart', type: 'timeline', title, items } : null;
  }

  const labels = (Array.isArray(obj.labels) ? obj.labels : []).map((l) => str(String(l ?? ''), 60)).slice(0, 12);
  if (labels.length === 0 || labels.some((l) => !l)) return null;

  if (type === 'pie') {
    const rawValues = Array.isArray(obj.values)
      ? obj.values
      : Array.isArray((obj.series as Array<{ values?: unknown }> | undefined)?.[0]?.values)
      ? (obj.series as Array<{ values: unknown[] }>)[0]!.values
      : [];
    const values = labels.map((_, i) => num(rawValues[i]));
    if (values.some((v) => v === null || v < 0) || values.every((v) => v === 0)) return null;
    return { kind: 'chart', type: 'pie', title, unit, labels, values: values as number[] };
  }

  if (type !== 'bar' && type !== 'line') return null;
  const rawSeries = Array.isArray(obj.series)
    ? obj.series
    : Array.isArray(obj.values)
    ? [{ name: '', values: obj.values }]
    : [];
  const series: ChartSeries[] = [];
  for (const s of rawSeries.slice(0, 4)) {
    const o = (s ?? {}) as Record<string, unknown>;
    const values = labels.map((_, i) => num((Array.isArray(o.values) ? o.values : [])[i]));
    if (values.some((v) => v === null)) return null;
    series.push({ name: str(o.name, 40), values: values as number[] });
  }
  if (series.length === 0) return null;
  return { kind: 'chart', type, title, unit, labels, series };
}

// ---------- SVG helpers ----------

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fmt = (n: number) => (Math.round(n * 10) / 10).toString();

/** Примерная ширина текста (для разметки без измерения шрифта). */
function textWidth(s: string, size: number): number {
  let w = 0;
  for (const ch of s) w += /[A-Z\u0410-\u042FШЩЖМЮ]/.test(ch) ? 0.66 : /[ilj.,:;'!|]/.test(ch) ? 0.3 : ch === ' ' ? 0.28 : 0.55;
  return w * size;
}

function wrap(text: string, maxWidth: number, size: number, maxLines = 3): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const word of words) {
    const candidate = cur ? `${cur} ${word}` : word;
    if (textWidth(candidate, size) <= maxWidth || !cur) cur = candidate;
    else {
      lines.push(cur);
      cur = word;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = `${kept[maxLines - 1]!.replace(/[\s,.;:]+$/, '')}…`;
    return kept;
  }
  return lines;
}

function text(x: number, y: number, s: string, opts: { size?: number; anchor?: 'start' | 'middle' | 'end'; weight?: 'bold'; color?: string } = {}): string {
  return `<text x="${fmt(x)}" y="${fmt(y)}" font-family="${FONT}" font-size="${opts.size ?? 11}" fill="${opts.color ?? INK}"${
    opts.anchor && opts.anchor !== 'start' ? ` text-anchor="${opts.anchor}"` : ''
  }${opts.weight ? ' font-weight="bold"' : ''}>${esc(s)}</text>`;
}

function svgDoc(width: number, height: number, body: string): string {
  const w = Math.ceil(width);
  const h = Math.ceil(height);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect x="0" y="0" width="${w}" height="${h}" fill="#FFFFFF"/>${body}</svg>`;
}

function niceMax(value: number): number {
  if (value <= 0) return 1;
  const exp = Math.pow(10, Math.floor(Math.log10(value)));
  const f = value / exp;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nice * exp;
}

function shortNum(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${fmt(n / 1e9)} млрд`;
  if (abs >= 1e6) return `${fmt(n / 1e6)} млн`;
  if (abs >= 1e4) return `${fmt(n / 1e3)} тыс`;
  return Number.isInteger(n) ? String(n) : fmt(n);
}

function legend(series: Array<{ name: string }>, x: number, y: number): string {
  let cx = x;
  return series
    .map((s, i) => {
      const part = `<rect x="${fmt(cx)}" y="${fmt(y - 9)}" width="10" height="10" rx="2" fill="${PALETTE[i % PALETTE.length]}"/>${text(cx + 15, y, s.name, { size: 10.5, color: MUTED })}`;
      cx += 30 + textWidth(s.name, 10.5);
      return part;
    })
    .join('');
}

// ---------- charts ----------

function renderBar(spec: XYChart): RenderedDiagram {
  const named = spec.series.filter((s) => s.name);
  const horizontal = spec.labels.some((l) => textWidth(l, 11) > 90) || spec.labels.length > 7;
  const max = niceMax(Math.max(...spec.series.flatMap((s) => s.values), 0));
  const unit = spec.unit ? ` ${spec.unit}` : '';
  const legendH = named.length > 1 ? 24 : 0;

  if (horizontal) {
    const labelW = Math.min(220, Math.max(...spec.labels.map((l) => Math.min(textWidth(l, 11), 220)))) + 12;
    const width = 620;
    const plotW = width - labelW - 70;
    const groupH = Math.max(26, spec.series.length * 16 + 12);
    const top = 12 + legendH;
    const height = top + spec.labels.length * groupH + 26;
    const barH = (groupH - 12) / spec.series.length;
    let body = named.length > 1 ? legend(named, labelW, 16) : '';
    for (let t = 0; t <= 4; t += 1) {
      const x = labelW + (plotW * t) / 4;
      body += `<line x1="${fmt(x)}" y1="${top}" x2="${fmt(x)}" y2="${fmt(height - 22)}" stroke="${GRID}" stroke-width="1"/>`;
      body += text(x, height - 8, shortNum((max * t) / 4), { size: 9.5, anchor: 'middle', color: MUTED });
    }
    spec.labels.forEach((label, i) => {
      const gy = top + i * groupH;
      const lines = wrap(label, labelW - 12, 11, 2);
      lines.forEach((ln, li) => {
        body += text(labelW - 10, gy + groupH / 2 + 4 + (li - (lines.length - 1) / 2) * 13, ln, { anchor: 'end', size: 11 });
      });
      spec.series.forEach((s, si) => {
        const v = s.values[i]!;
        const w = Math.max(1, (plotW * Math.max(0, v)) / max);
        const y = gy + 6 + si * barH;
        body += `<rect x="${labelW}" y="${fmt(y)}" width="${fmt(w)}" height="${fmt(barH - 3)}" rx="3" fill="${PALETTE[si % PALETTE.length]}"/>`;
        body += text(labelW + w + 5, y + barH / 2 + 2.5, `${shortNum(v)}${unit}`, { size: 9.5, color: MUTED });
      });
    });
    return { svg: svgDoc(width, height, body), width, height, title: spec.title };
  }

  const width = 620;
  const left = 48;
  const top = 18 + legendH;
  const plotH = 210;
  const labelLines = spec.labels.map((l) => wrap(l, Math.max(50, (width - left - 10) / spec.labels.length - 8), 10.5, 2));
  const bottom = 14 + Math.max(...labelLines.map((l) => l.length)) * 13;
  const height = top + plotH + bottom;
  const plotW = width - left - 10;
  const groupW = plotW / spec.labels.length;
  const barW = Math.min(46, (groupW - 14) / spec.series.length);
  let body = named.length > 1 ? legend(named, left, 16) : '';
  for (let t = 0; t <= 4; t += 1) {
    const y = top + plotH - (plotH * t) / 4;
    body += `<line x1="${left}" y1="${fmt(y)}" x2="${width - 10}" y2="${fmt(y)}" stroke="${GRID}" stroke-width="1"/>`;
    body += text(left - 6, y + 3.5, shortNum((max * t) / 4), { size: 9.5, anchor: 'end', color: MUTED });
  }
  spec.labels.forEach((_, i) => {
    const gx = left + i * groupW + (groupW - barW * spec.series.length) / 2;
    spec.series.forEach((s, si) => {
      const v = s.values[i]!;
      const h = Math.max(1, (plotH * Math.max(0, v)) / max);
      const x = gx + si * barW;
      body += `<rect x="${fmt(x + 1)}" y="${fmt(top + plotH - h)}" width="${fmt(barW - 2)}" height="${fmt(h)}" rx="3" fill="${PALETTE[si % PALETTE.length]}"/>`;
      body += text(x + barW / 2, top + plotH - h - 5, `${shortNum(v)}${unit}`, { size: 9.5, anchor: 'middle', color: MUTED });
    });
    labelLines[i]!.forEach((ln, li) => {
      body += text(left + i * groupW + groupW / 2, top + plotH + 16 + li * 13, ln, { size: 10.5, anchor: 'middle' });
    });
  });
  return { svg: svgDoc(width, height, body), width, height, title: spec.title };
}

function renderLine(spec: XYChart): RenderedDiagram {
  const named = spec.series.filter((s) => s.name);
  const width = 620;
  const left = 48;
  const top = 18 + (named.length > 0 ? 24 : 0);
  const plotH = 200;
  const height = top + plotH + 34;
  const plotW = width - left - 24;
  const all = spec.series.flatMap((s) => s.values);
  const minV = Math.min(0, ...all);
  const max = niceMax(Math.max(...all) - minV) + minV;
  const yOf = (v: number) => top + plotH - ((v - minV) / (max - minV || 1)) * plotH;
  const xOf = (i: number) => left + 8 + (spec.labels.length === 1 ? plotW / 2 : (i * (plotW - 16)) / (spec.labels.length - 1));
  let body = named.length > 0 ? legend(named, left, 16) : '';
  for (let t = 0; t <= 4; t += 1) {
    const v = minV + ((max - minV) * t) / 4;
    const y = yOf(v);
    body += `<line x1="${left}" y1="${fmt(y)}" x2="${width - 16}" y2="${fmt(y)}" stroke="${GRID}" stroke-width="1"/>`;
    body += text(left - 6, y + 3.5, shortNum(v), { size: 9.5, anchor: 'end', color: MUTED });
  }
  const step = Math.ceil(spec.labels.length / 8);
  spec.labels.forEach((l, i) => {
    if (i % step === 0) body += text(xOf(i), top + plotH + 18, l, { size: 10, anchor: 'middle' });
  });
  spec.series.forEach((s, si) => {
    const color = PALETTE[si % PALETTE.length];
    const d = s.values.map((v, i) => `${i === 0 ? 'M' : 'L'} ${fmt(xOf(i))} ${fmt(yOf(v))}`).join(' ');
    body += `<path d="${d}" fill="none" stroke="${color}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>`;
    s.values.forEach((v, i) => {
      body += `<circle cx="${fmt(xOf(i))}" cy="${fmt(yOf(v))}" r="3.4" fill="#FFFFFF" stroke="${color}" stroke-width="2"/>`;
    });
    if (spec.series.length === 1 && s.values.length <= 10) {
      s.values.forEach((v, i) => {
        body += text(xOf(i), yOf(v) - 8, `${shortNum(v)}${spec.unit ? ` ${spec.unit}` : ''}`, { size: 9.5, anchor: 'middle', color: MUTED });
      });
    }
  });
  return { svg: svgDoc(width, height, body), width, height, title: spec.title };
}

function renderPie(spec: PieChart): RenderedDiagram {
  const total = spec.values.reduce((a, b) => a + b, 0);
  const r = 92;
  const cx = 120;
  const cy = 112;
  const height = Math.max(230, 30 + spec.labels.length * 24);
  const width = 600;
  let body = '';
  let angle = -Math.PI / 2;
  spec.values.forEach((v, i) => {
    const share = v / total;
    const color = PALETTE[i % PALETTE.length];
    if (share >= 0.9999) {
      body += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}"/>`;
    } else if (share > 0) {
      const end = angle + share * Math.PI * 2;
      const large = share > 0.5 ? 1 : 0;
      const p = (a: number) => `${fmt(cx + r * Math.cos(a))} ${fmt(cy + r * Math.sin(a))}`;
      body += `<path d="M ${cx} ${cy} L ${p(angle)} A ${r} ${r} 0 ${large} 1 ${p(end)} Z" fill="${color}" stroke="#FFFFFF" stroke-width="2"/>`;
      angle = end;
    }
  });
  body += `<circle cx="${cx}" cy="${cy}" r="${r * 0.55}" fill="#FFFFFF"/>`;
  body += text(cx, cy + 5, `${shortNum(total)}${spec.unit ? ` ${spec.unit}` : ''}`, { size: 14, anchor: 'middle', weight: 'bold' });
  const ly = Math.max(20, cy - (spec.labels.length * 24) / 2 + 12);
  spec.labels.forEach((l, i) => {
    const y = ly + i * 24;
    const pct = Math.round((spec.values[i]! / total) * 1000) / 10;
    body += `<rect x="250" y="${fmt(y - 10)}" width="12" height="12" rx="3" fill="${PALETTE[i % PALETTE.length]}"/>`;
    const label = wrap(l, 230, 11, 1)[0] ?? l;
    body += text(270, y, label, { size: 11 });
    body += text(width - 12, y, `${shortNum(spec.values[i]!)}${spec.unit ? ` ${spec.unit}` : ''} · ${pct}%`, { size: 11, anchor: 'end', color: MUTED });
  });
  return { svg: svgDoc(width, height, body), width, height, title: spec.title };
}

function renderTimeline(spec: TimelineChart): RenderedDiagram {
  const width = 600;
  const dateW = 12 + Math.min(150, Math.max(...spec.items.map((it) => textWidth(it.date, 11) * 1.1 + 10)));
  const lineX = dateW + 18;
  let y = 22;
  let body = '';
  const rows = spec.items.map((it) => {
    const lines = wrap(it.text, width - lineX - 30, 11, 3);
    const row = { it, lines, y };
    y += Math.max(30, lines.length * 15 + 16);
    return row;
  });
  const height = y;
  body += `<line x1="${lineX}" y1="14" x2="${lineX}" y2="${fmt(height - 14)}" stroke="${GRID}" stroke-width="2"/>`;
  for (const row of rows) {
    body += text(dateW, row.y + 4, row.it.date, { size: 11, anchor: 'end', weight: 'bold', color: PALETTE[0] });
    body += `<circle cx="${lineX}" cy="${row.y}" r="5" fill="#FFFFFF" stroke="${PALETTE[0]}" stroke-width="2.4"/>`;
    row.lines.forEach((ln, li) => {
      body += text(lineX + 16, row.y + 4 + li * 15, ln, { size: 11 });
    });
  }
  return { svg: svgDoc(width, height, body), width, height, title: spec.title };
}

// ---------- flow ----------

function renderFlow(spec: FlowSpec): RenderedDiagram {
  const ids = spec.nodes.map((n) => n.id);
  const out = new Map(ids.map((id) => [id, [] as string[]]));
  for (const e of spec.edges) out.get(e.from)!.push(e.to);

  // Обратные рёбра (циклы) отсекаются обходом в глубину, затем — ранги по длиннейшему пути.
  const back = new Set<string>();
  const state = new Map<string, number>();
  const visit = (id: string) => {
    state.set(id, 1);
    for (const to of out.get(id)!) {
      if (state.get(to) === 1) back.add(`${id}>${to}`);
      else if (!state.has(to)) visit(to);
    }
    state.set(id, 2);
  };
  const indeg = new Map(ids.map((id) => [id, 0]));
  for (const e of spec.edges) indeg.set(e.to, indeg.get(e.to)! + 1);
  for (const id of ids) if (indeg.get(id) === 0 && !state.has(id)) visit(id);
  for (const id of ids) if (!state.has(id)) visit(id);

  const rank = new Map(ids.map((id) => [id, 0]));
  for (let pass = 0; pass < ids.length; pass += 1) {
    let changed = false;
    for (const e of spec.edges) {
      if (back.has(`${e.from}>${e.to}`)) continue;
      const r = rank.get(e.from)! + 1;
      if (r > rank.get(e.to)!) {
        rank.set(e.to, r);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const layers: string[][] = [];
  for (const id of ids) (layers[rank.get(id)!] ??= []).push(id);
  for (let r = 1; r < layers.length; r += 1) {
    const prev = layers[r - 1] ?? [];
    const pos = (id: string) => {
      const parents = spec.edges.filter((e) => e.to === id && prev.includes(e.from)).map((e) => prev.indexOf(e.from));
      return parents.length > 0 ? parents.reduce((a, b) => a + b, 0) / parents.length : Infinity;
    };
    layers[r] = (layers[r] ?? []).slice().sort((a, b) => pos(a) - pos(b));
  }

  const tb = spec.direction === 'TB';
  const boxW = tb ? 168 : 150;
  const fontSize = 11;
  const label = new Map(spec.nodes.map((n) => [n.id, wrap(n.label, boxW - 20, fontSize, 3)]));
  const boxH = Math.max(...spec.nodes.map((n) => label.get(n.id)!.length)) * 14 + 20;
  const gapMain = tb ? 52 : 64;
  const gapCross = tb ? 22 : 20;
  const maxPerLayer = Math.max(...layers.map((l) => l?.length ?? 0));
  const crossSize = maxPerLayer * (tb ? boxW : boxH) + (maxPerLayer - 1) * gapCross;
  const hasBack = back.size > 0;
  const pad = 16;
  const extra = hasBack ? 46 : 0;

  const pos = new Map<string, { x: number; y: number }>();
  layers.forEach((layer, r) => {
    const size = layer.length * (tb ? boxW : boxH) + (layer.length - 1) * gapCross;
    const start = pad + (crossSize - size) / 2;
    layer.forEach((id, k) => {
      const main = pad + r * ((tb ? boxH : boxW) + gapMain);
      const cross = start + k * ((tb ? boxW : boxH) + gapCross);
      pos.set(id, tb ? { x: cross, y: main } : { x: main, y: cross });
    });
  });
  const mainSize = layers.length * (tb ? boxH : boxW) + (layers.length - 1) * gapMain;
  let width = (tb ? crossSize + extra : mainSize) + pad * 2;
  let height = (tb ? mainSize : crossSize + extra) + pad * 2;
  /** Внешняя граница блоков на уровнях от a до b: обратная стрелка обходит их снаружи. */
  const outerEdge = (ra: number, rb: number) => {
    const [lo, hi] = ra < rb ? [ra, rb] : [rb, ra];
    let edge = 0;
    for (const id of ids) {
      const r = rank.get(id)!;
      if (r < lo || r > hi) continue;
      const p = pos.get(id)!;
      edge = Math.max(edge, tb ? p.x + boxW : p.y + boxH);
    }
    return edge;
  };

  let edges = '';
  let edgeLabels = '';
  const arrow = (x: number, y: number, dx: number, dy: number) => {
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const s = 7;
    return `<path d="M ${fmt(x)} ${fmt(y)} L ${fmt(x - ux * s - uy * s * 0.6)} ${fmt(y - uy * s + ux * s * 0.6)} L ${fmt(x - ux * s + uy * s * 0.6)} ${fmt(y - uy * s - ux * s * 0.6)} Z" fill="#94A3B8"/>`;
  };
  const labelAt = (x: number, y: number, s: string) => {
    if (!s) return '';
    const w = textWidth(s, 9.5) + 10;
    return `<rect x="${fmt(x - w / 2)}" y="${fmt(y - 9)}" width="${fmt(w)}" height="15" rx="4" fill="#FFFFFF" stroke="${GRID}"/>${text(x, y + 2.5, s, { size: 9.5, anchor: 'middle', color: MUTED })}`;
  };
  for (const e of spec.edges) {
    const a = pos.get(e.from)!;
    const b = pos.get(e.to)!;
    if (back.has(`${e.from}>${e.to}`) || rank.get(e.to)! <= rank.get(e.from)!) {
      if (tb) {
        const x1 = a.x + boxW;
        const y1 = a.y + boxH / 2;
        const x2 = b.x + boxW;
        const y2 = b.y + boxH / 2;
        const ox = outerEdge(rank.get(e.from)!, rank.get(e.to)!) + 28;
        const s = y2 < y1 ? 1 : -1;
        edges += `<path d="M ${fmt(x1)} ${fmt(y1)} L ${fmt(ox - 12)} ${fmt(y1)} Q ${fmt(ox)} ${fmt(y1)}, ${fmt(ox)} ${fmt(y1 - 12 * s)} L ${fmt(ox)} ${fmt(y2 + 12 * s)} Q ${fmt(ox)} ${fmt(y2)}, ${fmt(ox - 12)} ${fmt(y2)} L ${fmt(x2 + 2)} ${fmt(y2)}" fill="none" stroke="#94A3B8" stroke-width="1.6" stroke-dasharray="5 4"/>`;
        edges += arrow(x2, y2, -1, 0);
        const lw = e.label ? textWidth(e.label, 9.5) + 10 : 0;
        edgeLabels += labelAt(ox, (y1 + y2) / 2, e.label);
        width = Math.max(width, ox + lw / 2 + pad);
      } else {
        const x1 = a.x + boxW / 2;
        const y1 = a.y + boxH;
        const x2 = b.x + boxW / 2;
        const y2 = b.y + boxH;
        const oy = outerEdge(rank.get(e.from)!, rank.get(e.to)!) + 28;
        const s = x2 < x1 ? 1 : -1;
        edges += `<path d="M ${fmt(x1)} ${fmt(y1)} L ${fmt(x1)} ${fmt(oy - 12)} Q ${fmt(x1)} ${fmt(oy)}, ${fmt(x1 - 12 * s)} ${fmt(oy)} L ${fmt(x2 + 12 * s)} ${fmt(oy)} Q ${fmt(x2)} ${fmt(oy)}, ${fmt(x2)} ${fmt(oy - 12)} L ${fmt(x2)} ${fmt(y2 + 2)}" fill="none" stroke="#94A3B8" stroke-width="1.6" stroke-dasharray="5 4"/>`;
        edges += arrow(x2, y2, 0, -1);
        edgeLabels += labelAt((x1 + x2) / 2, oy, e.label);
        height = Math.max(height, oy + 12 + pad);
      }
      continue;
    }
    const [x1, y1, x2, y2] = tb
      ? [a.x + boxW / 2, a.y + boxH, b.x + boxW / 2, b.y]
      : [a.x + boxW, a.y + boxH / 2, b.x, b.y + boxH / 2];
    const mid = tb ? (y1 + y2) / 2 : (x1 + x2) / 2;
    const d = tb
      ? `M ${fmt(x1)} ${fmt(y1)} C ${fmt(x1)} ${fmt(mid)}, ${fmt(x2)} ${fmt(mid)}, ${fmt(x2)} ${fmt(y2 - 2)}`
      : `M ${fmt(x1)} ${fmt(y1)} C ${fmt(mid)} ${fmt(y1)}, ${fmt(mid)} ${fmt(y2)}, ${fmt(x2 - 2)} ${fmt(y2)}`;
    edges += `<path d="${d}" fill="none" stroke="#94A3B8" stroke-width="1.6"/>`;
    edges += tb ? arrow(x2, y2, 0, 1) : arrow(x2, y2, 1, 0);
    edgeLabels += labelAt((x1 + x2) / 2, (y1 + y2) / 2, e.label);
  }

  let nodes = '';
  spec.nodes.forEach((n) => {
    const p = pos.get(n.id)!;
    const first = rank.get(n.id) === 0;
    const fill = first ? '#EEF3FF' : '#FFFFFF';
    const stroke = first ? PALETTE[0] : '#CBD5E1';
    nodes += `<rect x="${fmt(p.x)}" y="${fmt(p.y)}" width="${boxW}" height="${boxH}" rx="10" fill="${fill}" stroke="${stroke}" stroke-width="1.4"/>`;
    const lines = label.get(n.id)!;
    lines.forEach((ln, li) => {
      nodes += text(p.x + boxW / 2, p.y + boxH / 2 + 4 + (li - (lines.length - 1) / 2) * 14, ln, { size: fontSize, anchor: 'middle', weight: first ? 'bold' : undefined });
    });
  });

  return { svg: svgDoc(width, height, edges + nodes + edgeLabels), width, height, title: spec.title };
}

export function renderDiagram(spec: DiagramSpec): RenderedDiagram {
  if (spec.kind === 'flow') return renderFlow(spec);
  switch (spec.type) {
    case 'bar':
      return renderBar(spec);
    case 'line':
      return renderLine(spec);
    case 'pie':
      return renderPie(spec);
    case 'timeline':
      return renderTimeline(spec);
  }
}

/** Разбор и отрисовка блока кода; `null` — это не диаграмма или она некорректна. */
export function diagramFromCode(lang: string, text: string): RenderedDiagram | null {
  if (!(DIAGRAM_LANGS as readonly string[]).includes(lang)) return null;
  const spec = parseDiagram(lang, text);
  return spec ? renderDiagram(spec) : null;
}
