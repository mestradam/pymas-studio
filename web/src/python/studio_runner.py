"""Ejecuta un script de pymas y devuelve el modelo exportado como JSON.

Este módulo se carga dentro de Pyodide (ver `pyodide.worker.ts`), pero no
depende de él: `python/tests/test_studio_runner.py` lo prueba con CPython.
"""
import contextlib
import io
import json
import os
import tempfile
import traceback

from pymas import Structure

USER_FILENAME = '<script>'


class ModelNotFound(LookupError):
    """El script no dejó un único `Structure` que mostrar."""


class NonFiniteResults(ArithmeticError):
    """Los resultados tienen NaN o infinitos (matriz de rigidez singular)."""


def _check_finite(text):
    """Rechaza un JSON exportado con NaN o infinitos.

    Con una matriz de rigidez singular, NumPy en Pyodide puede devolver NaN
    en vez de lanzar `LinAlgError` como en CPython.
    """
    def reject(constant):
        raise NonFiniteResults(
            f'El análisis produjo valores no finitos ({constant}). La matriz '
            'de rigidez probablemente es singular: revisa que las barras '
            'tengan los flags axial/torsional/bending_y/bending_z que pide '
            'el tipo de estructura y que los apoyos impidan los movimientos '
            'de cuerpo rígido.')

    json.loads(text, parse_constant=reject)


def _pick_model(namespace):
    """Devuelve `(nombre, modelo)`: `model`, o el único `Structure` creado."""
    model = namespace.get('model')
    if isinstance(model, Structure):
        return 'model', model

    found = [(name, value) for name, value in namespace.items()
             if isinstance(value, Structure) and not name.startswith('_')]
    if len(found) == 1:
        return found[0]
    if not found:
        raise ModelNotFound(
            'El script no creó ningún Structure. Asigna el modelo a una '
            'variable, por ejemplo: model = Structure("plane_frame").')
    names = ', '.join(name for name, _ in found)
    raise ModelNotFound(
        f'Hay varios Structure ({names}). Llama "model" al que quieres ver.')


def _user_line(exc):
    """Línea del script del usuario donde ocurrió el error, si se conoce."""
    if isinstance(exc, SyntaxError) and exc.filename == USER_FILENAME:
        return exc.lineno
    line = None
    for frame in traceback.extract_tb(exc.__traceback__):
        if frame.filename == USER_FILENAME:
            line = frame.lineno
    return line


def _describe(exc):
    """Error serializable: tipo, mensaje, línea y traceback sin este módulo."""
    # el traceback empieza en el script del usuario; los errores que lanza
    # este módulo (sin marcos del usuario) se muestran solo con su mensaje
    tb = exc.__traceback__
    while tb is not None and tb.tb_frame.f_code.co_filename != USER_FILENAME:
        tb = tb.tb_next
    return {
        'type': type(exc).__name__,
        'message': str(exc),
        'line': _user_line(exc),
        'traceback': ''.join(
            traceback.format_exception(type(exc), exc, tb)).rstrip(),
    }


def run_user_script(code):
    """Ejecuta `code` y exporta el `Structure` que deja.

    Args:
        code (str): Script de pymas.

    Returns:
        dict: `ok`, `stdout`, `stderr` y `notes`; si `ok` es verdadero,
            además `json` (texto del modelo exportado) y `model_name`; si no,
            `error` con `type`, `message`, `line` y `traceback`.
    """
    stdout, stderr = io.StringIO(), io.StringIO()
    notes = []
    result = {'ok': False}
    namespace = {'__name__': '__main__'}

    with contextlib.redirect_stdout(stdout), \
            contextlib.redirect_stderr(stderr):
        try:
            exec(compile(code, USER_FILENAME, 'exec'), namespace)
            name, model = _pick_model(namespace)
            if model.load_patterns and not model.results:
                model.run_analysis()
                notes.append('El script no llamó a run_analysis(); '
                             'el visor lo ejecutó.')
            with tempfile.TemporaryDirectory() as tmp:
                path = os.path.join(tmp, 'model.json')
                model.export(path)
                with open(path, encoding='utf-8') as file:
                    text = file.read()
            _check_finite(text)
            result.update(ok=True, json=text, model_name=name)
        except Exception as exc:  # noqa: BLE001 - se informa al usuario
            result['error'] = _describe(exc)

    result.update(stdout=stdout.getvalue(), stderr=stderr.getvalue(),
                  notes=notes)
    return result
