"""Pruebas de `web/src/python/studio_runner.py` con CPython.

Necesitan pymas instalado (`pip install pymas` o un checkout editable); sin
él se omiten.
"""

from __future__ import annotations

import importlib.util
import json
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
RUNNER = REPO_ROOT / "web" / "src" / "python" / "studio_runner.py"
TEMPLATES = REPO_ROOT / "fixtures" / "scripts"

HAS_PYMAS = importlib.util.find_spec("pymas") is not None


def _load_runner():
    spec = importlib.util.spec_from_file_location("studio_runner", RUNNER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


BEAM = """\
from pymas import Structure
{name} = Structure('beam')
{name}.add_material('m', E=1.0)
{name}.add_section('s', Iz=1.0)
{name}.add_joint('A', x=0.0)
{name}.add_joint('B', x=2.0)
{name}.add_support('A', r_uy=True)
{name}.add_support('B', r_uy=True)
{name}.add_frame('AB', 'A', 'B', 'm', 's', bending_z=True)
{name}.add_distributed_load('AB', fy=-1.0)
"""


@unittest.skipUnless(HAS_PYMAS, "pymas no está instalado")
class RunUserScriptTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.runner = _load_runner()

    def run_script(self, code: str) -> dict:
        return self.runner.run_user_script(code)

    def test_exports_model_variable(self) -> None:
        result = self.run_script(BEAM.format(name="model") +
                                 "model.run_analysis()\nprint('hola')\n")
        self.assertTrue(result["ok"], result.get("error"))
        self.assertEqual(result["model_name"], "model")
        self.assertEqual(result["stdout"], "hola\n")
        self.assertEqual(result["notes"], [])
        data = json.loads(result["json"])
        self.assertEqual(data["type"], "beam")
        self.assertIn("default", data["results"])

    def test_runs_analysis_when_missing(self) -> None:
        result = self.run_script(BEAM.format(name="viga"))
        self.assertTrue(result["ok"], result.get("error"))
        self.assertEqual(result["model_name"], "viga")
        self.assertEqual(len(result["notes"]), 1)
        self.assertIn("results", json.loads(result["json"]))

    def test_no_structure(self) -> None:
        result = self.run_script("x = 1\n")
        self.assertFalse(result["ok"])
        self.assertEqual(result["error"]["type"], "ModelNotFound")
        self.assertTrue(result["error"]["traceback"].startswith("studio_runner.ModelNotFound")
                        or result["error"]["traceback"].startswith("ModelNotFound"))

    def test_several_structures_without_model(self) -> None:
        code = BEAM.format(name="a") + BEAM.format(name="b")
        result = self.run_script(code)
        self.assertFalse(result["ok"])
        self.assertIn("a, b", result["error"]["message"])

    def test_syntax_error_line(self) -> None:
        result = self.run_script("x = 1\ny = (\n")
        self.assertFalse(result["ok"])
        self.assertEqual(result["error"]["type"], "SyntaxError")
        self.assertEqual(result["error"]["line"], 2)

    def test_runtime_error_line_and_traceback(self) -> None:
        # sin bending_z la viga no tiene rigidez: matriz singular
        code = BEAM.format(name="model").replace(", bending_z=True", "")
        code += "model.run_analysis()\n"
        result = self.run_script(code)
        self.assertFalse(result["ok"])
        self.assertEqual(result["error"]["type"], "LinAlgError")
        self.assertEqual(result["error"]["line"], 11)
        self.assertIn('File "<script>", line 11', result["error"]["traceback"])
        self.assertNotIn("studio_runner", result["error"]["traceback"])

    def test_non_finite_results(self) -> None:
        # simula lo que NumPy devuelve en Pyodide con una matriz singular
        code = BEAM.format(name="model") + (
            "model.run_analysis()\n"
            "model.results['default'].displacements['A'].rz = float('nan')\n")
        result = self.run_script(code)
        self.assertFalse(result["ok"])
        self.assertEqual(result["error"]["type"], "NonFiniteResults")
        self.assertIn("singular", result["error"]["message"])

    def test_stdout_kept_on_error(self) -> None:
        result = self.run_script("print('antes')\nraise ValueError('mal')\n")
        self.assertFalse(result["ok"])
        self.assertEqual(result["stdout"], "antes\n")
        self.assertEqual(result["error"]["line"], 2)

    def test_templates_run(self) -> None:
        templates = sorted(TEMPLATES.glob("*.py"))
        self.assertTrue(templates, "no hay plantillas en fixtures/scripts")
        for template in templates:
            with self.subTest(template=template.name):
                result = self.run_script(template.read_text(encoding="utf-8"))
                self.assertTrue(result["ok"], result.get("error"))


if __name__ == "__main__":
    unittest.main()
