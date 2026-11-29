"""Bridge between the web page and deuteron_fit, run inside Pyodide.

All functions take and return JSON strings so nothing depends on
Pyodide's JS<->Python proxy conversion rules.
"""

import json
import math

import numpy as np

import deuteron_fit as dfit

# fit function, model function, ordered parameter names
FITTERS = {
    'fit': (dfit.fit, dfit._fit_func,
            ['A', 'G', 'r', 'wQ', 'wL', 'eta', 'xi']),
    'fit_complex': (dfit.fit_complex, dfit._fit_func_complex,
                    ['A', 'G', 'r', 'wQ', 'wL', 'eta', 'xi', 'phase']),
    'fit_complex_cubic': (dfit.fit_complex_cubic, dfit._fit_func_complex_cubic,
                          ['A', 'G', 'r', 'wQ', 'wL', 'eta', 'xi', 'phase',
                           'c3', 'c2', 'c1', 'c0']),
}


def _clean(x):
    """Make a value JSON-safe (NaN/inf -> None, numpy -> python)."""
    if x is None:
        return None
    if isinstance(x, (np.ndarray, list, tuple)):
        return [_clean(v) for v in x]
    if isinstance(x, (np.bool_, bool)):
        return bool(x)
    if isinstance(x, (np.integer, int)):
        return int(x)
    x = float(x)
    return x if math.isfinite(x) else None


def _lmfit_params(kind, params):
    """Convert the page's {name: {value, vary, min, max}} to lmfit's dict format."""
    names = FITTERS[kind][2]
    out = {}
    for name in names:
        p = params[name]
        d = {'value': float(p['value']), 'vary': bool(p.get('vary', True))}
        if p.get('min') is not None:
            d['min'] = float(p['min'])
        if p.get('max') is not None:
            d['max'] = float(p['max'])
        out[name] = d
    return out


def polarization(r, r_err=None):
    """Vector and tensor polarization from the population ratio r (see README)."""
    denom = r**2 + r + 1
    out = {'P': (r**2 - 1) / denom, 'Pzz': (r - 1)**2 / denom,
           'P_err': None, 'Pzz_err': None}
    if r_err is not None:
        out['P_err'] = (r**2 + 4 * r + 1) / denom**2 * r_err
        out['Pzz_err'] = 3 * abs(r**2 - 1) / denom**2 * r_err
    return {k: _clean(v) for k, v in out.items()}


def evaluate(payload_json):
    """Evaluate a model at the given frequencies with the given parameter values."""
    payload = json.loads(payload_json)
    kind = payload['kind']
    _, func, names = FITTERS[kind]
    w = np.asarray(payload['freqs'], dtype=float)
    values = {n: float(payload['params'][n]['value']) for n in names}
    with np.errstate(all='ignore'):
        y = func(w, **values)
    return json.dumps({'curve': _clean(np.asarray(y, dtype=float))})


def run_fit(payload_json):
    """Run one of the deuteron_fit fitting functions and summarize the result."""
    payload = json.loads(payload_json)
    kind = payload['kind']
    fitter, _, names = FITTERS[kind]
    freqs = np.asarray(payload['freqs'], dtype=float)
    signal = np.asarray(payload['signal'], dtype=float)

    with np.errstate(all='ignore'):
        result = fitter(freqs, signal, _lmfit_params(kind, payload['params']))

    params = {}
    for n in names:
        p = result.params[n]
        params[n] = {'value': _clean(p.value), 'stderr': _clean(p.stderr),
                     'init': _clean(p.init_value), 'vary': bool(p.vary)}

    r = result.params['r']
    best = np.asarray(result.best_fit, dtype=float)
    return json.dumps({
        'kind': kind,
        'params': params,
        'best_fit': _clean(best),
        'residual': _clean(signal - best),
        'polarization': polarization(r.value, r.stderr),
        'stats': {
            'success': bool(result.success),
            'message': str(result.message),
            'nfev': _clean(result.nfev),
            'ndata': _clean(result.ndata),
            'nvarys': _clean(result.nvarys),
            'chisqr': _clean(result.chisqr),
            'redchi': _clean(result.redchi),
            'aic': _clean(result.aic),
            'bic': _clean(result.bic),
            'errorbars': bool(result.errorbars),
        },
        'report': result.fit_report(),
    })
