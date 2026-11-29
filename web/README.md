# Web interface

A browser demo of `deuteron_fit`. It runs the real module, unchanged, with
numpy, scipy and lmfit in [Pyodide](https://pyodide.org/) (CPython compiled to
WebAssembly). Nothing is installed, and no data leaves the browser.

## Running locally

Browsers will not start a Web Worker from a `file://` page, so serve the page
over HTTP **from the repository root**. The page loads `../deuteron_fit.py`
and `../example_data/example_data.json`:

```bash
python -m http.server 8000
```

Then open <http://localhost:8000/web/>.

The first load downloads Pyodide, numpy and scipy from jsDelivr and installs
lmfit from PyPI through micropip, which takes several seconds. After that the
browser caches them.

## What it does

1. **Data**: loads the example Run Group C signal, or a file you open:
   - JSON: a single object, a list of objects, or one object per line (as
     written by the NMR DAQ). You pick the event and which arrays hold the
     frequency and the signal. `freq_list` / `fitsub` are chosen by default.
   - CSV, TSV or whitespace-separated columns, with an optional header row and
     `#` comments.
2. **Model**: `fit`, `fit_complex` or `fit_complex_cubic`.
3. **Initial parameters**: a value, a vary flag and optional bounds for each
   parameter. The page redraws the model at these values on every edit, shown
   as the dashed "initial guess" curve.
4. **Run fit**: plots the fit and residuals and reports P and P<sub>zz</sub>
   with their uncertainties, the fitted parameters and the full lmfit report.
   You can save the curves as CSV.
5. **Equivalent Python**: the same fit written as a script that uses the module
   directly. It updates as you change the settings.

## Files

| File | Purpose |
|------|---------|
| `index.html` | Page layout |
| `style.css` | Styles, with light and dark themes |
| `app.js` | UI logic: data parsing, parameter table, Plotly plots, code generation |
| `worker.js` | Web Worker that loads Pyodide and runs fits off the main thread |
| `fit_runner.py` | Python bridge between the page and `deuteron_fit`, using JSON in and out |

## Deployment (GitHub Pages)

[`.github/workflows/pages.yml`](../.github/workflows/pages.yml) publishes the
demo at `https://<user>.github.io/DeuteronPeakFit/`. It runs on every push to
`master` that touches `web/`, `deuteron_fit.py` or the example data. You can
also start it by hand from the Actions tab.

The workflow:

1. Smoke-tests `fit_runner.py` against the current `deuteron_fit.py`. All three
   fits must converge on the example signal, otherwise nothing is deployed.
2. Assembles a self-contained site in which the page, `deuteron_fit.py` and
   `example_data/example_data.json` sit side by side.
3. Uploads that site and deploys it.

**One-time setup:** in the repository, go to *Settings → Pages → Build and
deployment → Source* and choose **GitHub Actions**.

The page looks for `deuteron_fit.py` and `example_data/` next to itself first
(the deployed layout), then in `../` (a local checkout). Any other static host
works with either layout.

To change the Pyodide version, edit `PYODIDE_VERSION` in `worker.js`.
