// Web Worker that hosts Pyodide, so fits don't freeze the page.
//
// Protocol:
//   page -> worker : { id, cmd: 'evaluate' | 'fit', payload }
//   worker -> page : { id, ok: true, result } | { id, ok: false, error }
//                    { type: 'status', state: 'loading' | 'ready' | 'error', text }

const PYODIDE_VERSION = '0.27.7';
const PYODIDE_URL = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;

importScripts(PYODIDE_URL + 'pyodide.js');

function status(state, text) {
  self.postMessage({ type: 'status', state, text });
}

// Fetch the first of several candidate URLs that exists (relative to this worker).
async function fetchFirst(candidates) {
  for (const url of candidates) {
    try {
      const resp = await fetch(url, { cache: 'no-cache' });
      if (resp.ok) return await resp.text();
    } catch (_) { /* try the next one */ }
  }
  throw new Error(`Could not fetch any of: ${candidates.join(', ')}`);
}

async function init() {
  status('loading', 'Loading Python runtime…');
  const pyodide = await loadPyodide({ indexURL: PYODIDE_URL });

  status('loading', 'Loading numpy and scipy…');
  await pyodide.loadPackage(['numpy', 'scipy', 'micropip']);

  status('loading', 'Installing lmfit…');
  const micropip = pyodide.pyimport('micropip');
  await micropip.install('lmfit');

  status('loading', 'Loading deuteron_fit…');
  // deuteron_fit.py lives at the repo root; a local copy next to the page also works.
  const moduleSrc = await fetchFirst(['../deuteron_fit.py', './deuteron_fit.py']);
  const runnerSrc = await fetchFirst(['./fit_runner.py']);
  pyodide.FS.writeFile('deuteron_fit.py', moduleSrc);
  pyodide.FS.writeFile('fit_runner.py', runnerSrc);
  const runner = pyodide.pyimport('fit_runner');

  status('ready', 'Ready');
  return runner;
}

const ready = init().catch((err) => {
  status('error', `Failed to start Python: ${err.message || err}`);
  throw err;
});

self.onmessage = async (event) => {
  const { id, cmd, payload } = event.data;
  try {
    const runner = await ready;
    const json = JSON.stringify(payload);
    let out;
    if (cmd === 'evaluate') out = runner.evaluate(json);
    else if (cmd === 'fit') out = runner.run_fit(json);
    else throw new Error(`Unknown command: ${cmd}`);
    self.postMessage({ id, ok: true, result: JSON.parse(out) });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err.message || err) });
  }
};
