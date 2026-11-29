'use strict';

// ── Model definitions ──────────────────────────────────────────────────────
// Defaults match example.py so the example signal fits out of the box.

const PARAM_DEFS = {
  A:     { value: 0.03,     desc: 'Width due to dipolar broadening' },
  G:     { value: -0.00003, desc: 'Scale factor' },
  r:     { value: 1.2,      desc: 'Population ratio of m=+1 to m=-1 (r > 1 is positive polarization)' },
  wQ:    { value: 0.027,    desc: 'Quadrupolar splitting width (frequency units)' },
  wL:    { value: 32.69,    desc: 'Larmor frequency (frequency units)' },
  eta:   { value: 0.2,      desc: 'Peak asymmetry factor (start above 0: below 0.001 the line has no η dependence)' },
  xi:    { value: -0.001,   desc: 'False asymmetry correction from mistuning' },
  phase: { value: 0,        desc: 'Absorption/dispersion mixing angle (radians)' },
  c3:    { value: 0,        desc: 'Cubic baseline: w³ coefficient' },
  c2:    { value: 0,        desc: 'Cubic baseline: w² coefficient' },
  c1:    { value: 0,        desc: 'Cubic baseline: w coefficient' },
  c0:    { value: 0,        desc: 'Cubic baseline: constant' },
};

const BASE = ['A', 'G', 'r', 'wQ', 'wL', 'eta', 'xi'];
const KINDS = {
  fit: {
    names: BASE,
    desc: 'Absorption-only fit to the Dulya lineshape, as in the original C code.',
  },
  fit_complex: {
    names: [...BASE, 'phase'],
    desc: 'Absorption and its Kramers–Kronig dispersion partner, mixed by a phase angle.',
  },
  fit_complex_cubic: {
    names: [...BASE, 'phase', 'c3', 'c2', 'c1', 'c0'],
    desc: 'Complex lineshape plus a cubic polynomial baseline in frequency.',
  },
};

// ── State ──────────────────────────────────────────────────────────────────

const state = {
  pyReady: false,
  busy: false,
  kind: 'fit_complex',
  params: freshParams(),
  source: null,     // { name, format, events, delimiter, header, isExample }
  data: null,       // { freqs, signal }
  guess: null,      // initial-guess curve
  fit: null,        // result from fit_runner.run_fit
};

function freshParams() {
  const out = {};
  for (const [name, def] of Object.entries(PARAM_DEFS)) {
    out[name] = { value: def.value, vary: true, min: null, max: null };
  }
  return out;
}

const $ = (id) => document.getElementById(id);

// ── Worker RPC ─────────────────────────────────────────────────────────────

const worker = new Worker('worker.js');
const pending = new Map();
let nextId = 1;

worker.onmessage = (event) => {
  const msg = event.data;
  if (msg.type === 'status') {
    setStatus(msg.state, msg.text);
    if (msg.state === 'ready') {
      state.pyReady = true;
      updateButtons();
      requestPreview(0);
    }
    return;
  }
  const p = pending.get(msg.id);
  if (!p) return;
  pending.delete(msg.id);
  if (msg.ok) p.resolve(msg.result);
  else p.reject(new Error(msg.error));
};

worker.onerror = (e) => setStatus('error', `Worker error: ${e.message}`);

function call(cmd, payload) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, cmd, payload });
  });
}

const STATUS_DOT = { loading: 'busy', busy: 'busy', ready: 'ok', error: 'err' };

function setStatus(stateName, text) {
  $('status-dot').className = `dot ${STATUS_DOT[stateName] || ''}`;
  $('status-text').textContent = text;
}

// ── Data loading ───────────────────────────────────────────────────────────

function parseText(text, name) {
  const t = text.trim();
  if (t.startsWith('{') || t.startsWith('[')) {
    let value, format;
    try {
      value = JSON.parse(t);
      format = Array.isArray(value) ? 'json-array' : 'json';
    } catch (_) {
      value = t.split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));
      format = 'jsonl';
    }
    let events = Array.isArray(value) ? value : [value];
    // A bare 2-D numeric array ([[f, s], ...]) is a table, not a list of events.
    if (events.length && Array.isArray(events[0])) {
      return { name, format: 'json-table', events: [rowsToColumns(events, null)] };
    }
    events = events.filter((e) => e && typeof e === 'object');
    return { name, format, events };
  }
  return parseDelimited(t, name);
}

function parseDelimited(text, name) {
  const raw = text.split(/\r?\n/).map((l) => l.trim());
  // Index (in raw lines) of the first non-blank, non-comment line.
  const start = raw.findIndex((l) => l && !l.startsWith('#'));
  if (start < 0) throw new Error('File is empty.');
  const lines = raw.slice(start).filter((l) => l && !l.startsWith('#'));
  const delimiter = lines[0].includes(',') ? ',' : lines[0].includes(';') ? ';' : lines[0].includes('\t') ? '\t' : null;
  const split = (l) => (delimiter ? l.split(delimiter) : l.split(/\s+/)).map((s) => s.trim());
  let header = null;
  const first = split(lines[0]);
  if (first.some((s) => s === '' || !Number.isFinite(Number(s)))) {
    header = first;
    lines.shift();
  }
  const rows = lines.map(split).filter((r) => r.every((s) => s !== '' && Number.isFinite(Number(s)))).map((r) => r.map(Number));
  // np.loadtxt's skiprows counts comment lines too, so skip through the header line.
  const skiprows = header ? start + 1 : 0;
  return { name, format: 'table', delimiter, header, skiprows, events: [rowsToColumns(rows, header)] };
}

function rowsToColumns(rows, header) {
  const ncol = Math.max(...rows.map((r) => r.length));
  const cols = {};
  for (let j = 0; j < ncol; j++) {
    const key = header && header[j] ? header[j] : `column ${j + 1}`;
    cols[key] = rows.map((r) => r[j]);
  }
  return cols;
}

function numericArrayKeys(obj) {
  return Object.keys(obj).filter((k) => {
    const v = obj[k];
    return Array.isArray(v) && v.length > 2 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
  });
}

function eventLabel(ev, i) {
  const bits = [`#${i + 1}`];
  if (typeof ev.label === 'string') bits.push(ev.label);
  if (typeof ev.start_time === 'string') bits.push(ev.start_time.slice(0, 19));
  return bits.join(' · ');
}

function loadSource(source) {
  if (!source.events.length) throw new Error('No records found in file.');
  state.source = source;

  const evSel = $('event-select');
  evSel.innerHTML = '';
  source.events.forEach((ev, i) => evSel.add(new Option(eventLabel(ev, i), i)));
  $('event-wrap').hidden = source.events.length < 2;
  document.querySelectorAll('[data-needs-data]').forEach((el) => { el.hidden = false; });
  selectEvent(0);
}

function selectEvent(i) {
  const ev = state.source.events[i];
  const keys = numericArrayKeys(ev);
  if (keys.length < 2) throw new Error('Need at least two numeric columns/arrays (frequency and signal).');

  const xKey = keys.includes('freq_list') ? 'freq_list' : keys.find((k) => /freq/i.test(k)) || keys[0];
  const varies = (k) => ev[k].some((v) => v !== ev[k][0]);
  const yKey = keys.includes('fitsub') ? 'fitsub'
    : keys.find((k) => k !== xKey && varies(k)) || keys.find((k) => k !== xKey);
  for (const [id, sel] of [['x-select', xKey], ['y-select', yKey]]) {
    const el = $(id);
    el.innerHTML = '';
    keys.forEach((k) => el.add(new Option(k, k, false, k === sel)));
  }
  applyDataSelection();
}

function applyDataSelection() {
  const ev = state.source.events[Number($('event-select').value)];
  const xKey = $('x-select').value;
  const yKey = $('y-select').value;
  const n = Math.min(ev[xKey].length, ev[yKey].length);
  state.data = { freqs: ev[xKey].slice(0, n), signal: ev[yKey].slice(0, n), xKey, yKey };
  state.fit = null;
  state.guess = null;

  const f = state.data.freqs;
  const lo = Math.min(...f), hi = Math.max(...f);
  let summary = `${n} points, ${fmt(lo)} – ${fmt(hi)}.`;
  if (ev[xKey].length !== ev[yKey].length) summary += ' Arrays differ in length; truncated to the shorter.';
  $('data-summary').textContent = summary;

  renderResults();
  render();
  updateCode();
  updateButtons();
  requestPreview(0);
}

async function loadExample() {
  try {
    // Deployed site: example_data/ sits next to the page. Local checkout: repo root.
    let resp;
    for (const url of ['./example_data/example_data.json', '../example_data/example_data.json']) {
      resp = await fetch(url);
      if (resp.ok) break;
    }
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const source = parseText(await resp.text(), 'example_data/example_data.json');
    source.isExample = true;
    resetParams(false);
    loadSource(source);
    showMessage('');
  } catch (err) {
    showMessage(`Could not load the example data (${err.message}). Serve the repository root over HTTP — see web/README.md.`, true);
  }
}

async function loadFile(file) {
  try {
    const source = parseText(await file.text(), file.name);
    loadSource(source);
    showMessage('');
  } catch (err) {
    showMessage(`Could not read ${file.name}: ${err.message}`, true);
  }
}

// ── Parameters table ───────────────────────────────────────────────────────

function buildParamTable() {
  const body = $('param-body');
  body.innerHTML = '';
  for (const name of KINDS[state.kind].names) {
    const p = state.params[name];
    const tr = document.createElement('tr');
    tr.className = p.vary ? '' : 'fixed';
    tr.innerHTML = `
      <td>${name}</td>
      <td class="meaning">${PARAM_DEFS[name].desc}</td>
      <td><input type="number" step="any" class="val" aria-label="${name} starting value"></td>
      <td><input type="checkbox" aria-label="vary ${name}"></td>
      <td><input type="number" step="any" class="lim" placeholder="−∞" aria-label="${name} minimum"></td>
      <td><input type="number" step="any" class="lim" placeholder="+∞" aria-label="${name} maximum"></td>`;
    const [val, vary, min, max] = tr.querySelectorAll('input');
    val.value = p.value;
    vary.checked = p.vary;
    min.value = p.min ?? '';
    max.value = p.max ?? '';

    const onEdit = () => {
      const v = readNum(val);
      p.value = v === null ? NaN : v;
      p.vary = vary.checked;
      p.min = readNum(min);
      p.max = readNum(max);
      tr.className = p.vary ? '' : 'fixed';
      updateCode();
      updateButtons();
      requestPreview();
    };
    for (const el of [val, vary, min, max]) el.addEventListener('input', onEdit);
    body.appendChild(tr);
  }
}

function readNum(input) {
  const s = input.value.trim();
  if (s === '') return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
}

function paramsValid() {
  return KINDS[state.kind].names.every((n) => Number.isFinite(state.params[n].value));
}

function currentParams() {
  const out = {};
  for (const n of KINDS[state.kind].names) out[n] = { ...state.params[n] };
  return out;
}

function resetParams(refresh = true) {
  state.params = freshParams();
  buildParamTable();
  if (refresh) {
    updateCode();
    updateButtons();
    requestPreview(0);
  }
}

function useResults() {
  if (!state.fit) return;
  for (const [n, p] of Object.entries(state.fit.params)) {
    if (p.value !== null) state.params[n].value = +p.value.toPrecision(8);
  }
  buildParamTable();
  updateCode();
  requestPreview(0);
}

// ── Preview & fit ──────────────────────────────────────────────────────────

let previewTimer = null;
let previewSeq = 0;

function requestPreview(delay = 200) {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(runPreview, delay);
}

async function runPreview() {
  if (!state.pyReady || !state.data || !paramsValid()) return;
  const seq = ++previewSeq;
  try {
    const out = await call('evaluate', { kind: state.kind, freqs: state.data.freqs, params: currentParams() });
    if (seq !== previewSeq) return;
    state.guess = out.curve;
    render();
  } catch (err) {
    showMessage(`Preview failed: ${err.message}`, true);
  }
}

async function runFit() {
  if (!state.pyReady || !state.data || !paramsValid() || state.busy) return;
  state.busy = true;
  updateButtons();
  setStatus('busy', `Running ${state.kind}…`);
  showMessage('');
  const t0 = performance.now();
  try {
    state.fit = await call('fit', {
      kind: state.kind, freqs: state.data.freqs, signal: state.data.signal, params: currentParams(),
    });
    state.fit.elapsed = (performance.now() - t0) / 1000;
    renderResults();
    render();
  } catch (err) {
    showMessage(`Fit failed: ${err.message}`, true);
  } finally {
    state.busy = false;
    setStatus('ready', 'Ready');
    updateButtons();
  }
}

// ── Rendering ──────────────────────────────────────────────────────────────

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function render() {
  const plotEl = $('plot');
  if (typeof Plotly === 'undefined') {
    $('plot-empty').textContent = 'The plotting library (Plotly) failed to load — check your network connection.';
    return;
  }
  if (!state.data) {
    Plotly.purge(plotEl);
    $('plot-empty').hidden = false;
    return;
  }
  $('plot-empty').hidden = true;

  // Colors and fonts follow the page tokens (same scheme as nmr_coil_sim's canvases).
  const c = {
    bg: cssVar('--canvas-bg'), ink: cssVar('--ink'), muted: cssVar('--muted'), line: cssVar('--line'),
    fit: cssVar('--fitc'), resid: cssVar('--copper'),
  };
  const mono = cssVar('--f-mono');
  const x = state.data.freqs;
  const fitOk = state.fit && state.fit.kind === state.kind;

  const traces = [{
    x, y: state.data.signal, name: 'signal', type: 'scatter', mode: 'lines',
    line: { color: c.ink, width: 1.6 },
  }];
  if (state.guess) {
    traces.push({
      x, y: state.guess, name: 'starting values', type: 'scatter', mode: 'lines',
      line: { color: c.muted, width: 1.5, dash: 'dash' },
    });
  }
  if (fitOk) {
    traces.push({
      x, y: state.fit.best_fit, name: 'fit', type: 'scatter', mode: 'lines',
      line: { color: c.fit, width: 2 },
    });
    traces.push({
      x, y: state.fit.residual, name: 'residual', type: 'scatter', mode: 'lines',
      line: { color: c.resid, width: 1.3 }, yaxis: 'y2',
    });
  }

  const axis = {
    gridcolor: c.line, zerolinecolor: c.muted, linecolor: c.line, ticks: '',
    tickfont: { family: mono, size: 11, color: c.muted },
    exponentformat: 'e', automargin: true, showline: false,
  };
  const title = (text) => ({ text, font: { size: 11, color: c.muted } });
  const layout = {
    paper_bgcolor: c.bg, plot_bgcolor: c.bg,
    font: { color: c.muted, family: cssVar('--f-body'), size: 12 },
    margin: { l: 64, r: 18, t: 18, b: 44 },
    showlegend: false,
    hovermode: 'x unified',
    hoverlabel: { font: { family: mono, size: 11 } },
    xaxis: {
      ...axis, showgrid: true, ticklabelstandoff: 6,
      title: title(`frequency (${state.data.xKey})`), anchor: fitOk ? 'y2' : 'y',
    },
    yaxis: { ...axis, showgrid: false, title: title(state.data.yKey), domain: fitOk ? [0.3, 1] : [0, 1] },
  };
  if (fitOk) {
    layout.yaxis2 = { ...axis, showgrid: false, nticks: 4, title: title('residual'), domain: [0, 0.22] };
  }
  Plotly.react(plotEl, traces, layout, {
    responsive: true, displaylogo: false, modeBarButtonsToRemove: ['select2d', 'lasso2d'],
  });
}

function renderResults() {
  const fit = state.fit;
  $('fit-panel').hidden = !fit;
  $('use-results').disabled = !fit;

  const set = (id, text) => { $(id).textContent = text; };
  if (!fit) {
    for (const id of ['P-big', 'P-value', 'Pzz-value', 'r-value', 'redchi', 'npts', 'nfev', 'elapsed']) set(id, '–');
    for (const id of ['P-err', 'Pzz-err', 'r-err']) set(id, '');
    $('chips').innerHTML = '';
    return;
  }

  const pol = fit.polarization;
  const r = fit.params.r;
  const err = (e, f) => (e === null ? '–' : `±${f(e)}`);
  set('P-big', pct(pol.P));
  set('P-value', pct(pol.P));
  set('P-err', err(pol.P_err, pct));
  set('Pzz-value', pct(pol.Pzz));
  set('Pzz-err', err(pol.Pzz_err, pct));
  set('r-value', fmt(r.value));
  set('r-err', r.vary ? err(r.stderr, fmt) : 'fixed');

  const s = fit.stats;
  set('redchi', fmt(s.redchi));
  set('npts', `${s.ndata} / ${s.nvarys}`);
  set('nfev', String(s.nfev));
  set('elapsed', `${fit.elapsed.toFixed(2)} s`);

  const chips = [s.success ? ['ok', 'converged'] : ['bad', 'did not converge']];
  if (!s.errorbars) chips.push(['warn', 'no uncertainties']);
  chips.push(['neutral', fit.kind]);
  $('chips').innerHTML = chips.map(([cls, text]) => `<span class="chip ${cls}">${text}</span>`).join('');
  $('chips').title = s.message;

  const body = $('result-body');
  body.innerHTML = '';
  for (const [name, p] of Object.entries(fit.params)) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td class="mono" title="${PARAM_DEFS[name].desc}">${name}</td>
      <td class="num muted">${fmt(p.init)}</td>
      <td class="num">${fmt(p.value)}</td>
      <td class="num muted">${p.vary ? fmt(p.stderr) : 'fixed'}</td>`;
    body.appendChild(tr);
  }
  $('stderr-note').hidden = s.errorbars;
  $('report').textContent = fit.report;
}

function fmt(x) {
  if (x === null || x === undefined || Number.isNaN(x)) return '—';
  const a = Math.abs(x);
  if (a !== 0 && (a < 1e-3 || a >= 1e5)) return x.toExponential(4);
  return String(+x.toPrecision(6));
}

function pct(x) {
  return x === null ? '—' : `${(x * 100).toFixed(2)}%`;
}

function showMessage(text, isError = false) {
  const el = $('message');
  el.textContent = text;
  el.classList.toggle('bad', isError);
}

function updateButtons() {
  const ok = state.pyReady && state.data && paramsValid() && !state.busy;
  $('run-fit').disabled = !ok;
  $('run-fit').textContent = state.busy ? 'Fitting…' : 'Run fit';
}

// ── Equivalent Python ──────────────────────────────────────────────────────

function pyNum(x) {
  return Number.isInteger(x) ? `${x}` : String(x);
}

function pyValue(p) {
  const extras = [];
  if (!p.vary) extras.push(`'vary': False`);
  if (p.min !== null) extras.push(`'min': ${pyNum(p.min)}`);
  if (p.max !== null) extras.push(`'max': ${pyNum(p.max)}`);
  const v = Number.isFinite(p.value) ? pyNum(p.value) : '...';
  return extras.length ? `{'value': ${v}, ${extras.join(', ')}}` : v;
}

// Returns [import lines, data-loading lines] for the generated Python snippet.
function loadingCode() {
  const src = state.source;
  if (!src || !state.data) {
    return ['', `freqs  = [...]   # frequencies\nsignal = [...]   # signal points`];
  }
  const { xKey, yKey } = state.data;
  const i = Number($('event-select').value);
  const file = src.name;
  if (src.format === 'table') {
    const cols = Object.keys(src.events[0]);
    const usecols = `(${cols.indexOf(xKey)}, ${cols.indexOf(yKey)})`;
    const delim = src.delimiter ? `, delimiter=${JSON.stringify(src.delimiter)}` : '';
    const skip = src.skiprows ? `, skiprows=${src.skiprows}` : '';
    return ['import numpy as np\n',
      `freqs, signal = np.loadtxt("${file}"${delim}${skip},\n                           usecols=${usecols}, unpack=True)`];
  }
  if (src.format === 'json-table') {
    return ['import json\n',
      `with open("${file}") as f:\n    rows = json.load(f)\nfreqs  = [row[${xKey.split(' ')[1] - 1}] for row in rows]\nsignal = [row[${yKey.split(' ')[1] - 1}] for row in rows]`];
  }
  let load;
  if (src.format === 'jsonl') {
    load = `with open("${file}") as f:\n    events = [json.loads(line) for line in f if line.strip()]\ndata = events[${i}]`;
  } else if (src.format === 'json-array') {
    load = `with open("${file}") as f:\n    data = json.load(f)[${i}]`;
  } else {
    load = `with open("${file}") as f:\n    data = json.load(f)`;
  }
  return ['import json\n', `${load}\nfreqs  = data['${xKey}']\nsignal = data['${yKey}']`];
}

function updateCode() {
  const names = KINDS[state.kind].names;
  const width = Math.max(...names.map((n) => n.length)) + 3;
  const lines = names.map((n) => `    ${`'${n}':`.padEnd(width)} ${pyValue(state.params[n])},`);
  const [imports, load] = loadingCode();
  const code = `${imports}from deuteron_fit import ${state.kind}

${load}

initial_params = {
${lines.join('\n')}
}

result = ${state.kind}(freqs, signal, initial_params)

r, r_err = result.params['r'].value, result.params['r'].stderr
denom = r**2 + r + 1
P   = (r**2 - 1) / denom     # vector polarization
Pzz = (r - 1)**2 / denom     # tensor polarization
print(f"P = {P*100:.2f}%   Pzz = {Pzz*100:.2f}%")
print(result.fit_report())`;
  $('python-code').textContent = code;
}

// ── CSV export ─────────────────────────────────────────────────────────────

function downloadCsv() {
  if (!state.data) return;
  const cols = [['frequency', state.data.freqs], ['signal', state.data.signal]];
  if (state.guess) cols.push(['initial_guess', state.guess]);
  if (state.fit) cols.push(['best_fit', state.fit.best_fit], ['residual', state.fit.residual]);
  const rows = [cols.map((c) => c[0]).join(',')];
  for (let i = 0; i < state.data.freqs.length; i++) {
    rows.push(cols.map((c) => (c[1][i] ?? '')).join(','));
  }
  const blob = new Blob([rows.join('\n') + '\n'], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `deuteron_fit_${state.kind}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ── Wiring ─────────────────────────────────────────────────────────────────

function setKind(kind) {
  state.kind = kind;
  state.fit = null;
  document.querySelectorAll('#kind-seg button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.v === kind));
  });
  renderResults();
  $('kind-desc').textContent = KINDS[kind].desc;
  buildParamTable();
  updateCode();
  updateButtons();
  render();
  requestPreview(0);
}

function guard(fn) {
  return (...args) => {
    try { fn(...args); } catch (err) { showMessage(err.message, true); }
  };
}

$('load-example').addEventListener('click', loadExample);
$('file-input').addEventListener('change', (e) => {
  if (e.target.files[0]) loadFile(e.target.files[0]);
  e.target.value = '';
});
$('event-select').addEventListener('change', guard((e) => selectEvent(Number(e.target.value))));
$('x-select').addEventListener('change', guard(applyDataSelection));
$('y-select').addEventListener('change', guard(applyDataSelection));
document.querySelectorAll('#kind-seg button').forEach((b) =>
  b.addEventListener('click', () => { if (b.dataset.v !== state.kind) setKind(b.dataset.v); }));
$('reset-params').addEventListener('click', () => resetParams());
$('use-results').addEventListener('click', useResults);
$('run-fit').addEventListener('click', runFit);
$('download-csv').addEventListener('click', downloadCsv);
$('copy-code').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('python-code').textContent);
  $('copy-code').textContent = 'Copied';
  setTimeout(() => { $('copy-code').textContent = 'Copy'; }, 1200);
});
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', render);
if (document.fonts) document.fonts.ready.then(render);  // redraw once IBM Plex has loaded

setKind(state.kind);
loadExample();
