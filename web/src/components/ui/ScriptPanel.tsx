import { useEffect, useRef } from "react";
import { Code2, FileCode2, Loader2, Play, Square, Trash2, X } from "lucide-react";
import { basicSetup } from "codemirror";
import { python } from "@codemirror/lang-python";
import { oneDark } from "@codemirror/theme-one-dark";
import { Compartment, EditorState, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, keymap, type DecorationSet } from "@codemirror/view";
import { useScriptStore, type ConsoleEntry } from "../../store/useScriptStore";
import { useThemeStore } from "../../store/useThemeStore";
import { cn } from "../../lib/utils";

/** Resalta la línea del último error. */
const setErrorLine = StateEffect.define<number | null>();
const errorLineField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, transaction) {
    let next = decorations.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(setErrorLine)) continue;
      const line = effect.value;
      if (line === null || line < 1 || line > transaction.state.doc.lines) {
        next = Decoration.none;
      } else {
        const from = transaction.state.doc.line(line).from;
        next = Decoration.set([Decoration.line({ class: "cm-error-line" }).range(from)]);
      }
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const baseTheme = EditorView.theme({
  "&": { height: "100%", fontSize: "12px", backgroundColor: "transparent" },
  ".cm-scroller": { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" },
  ".cm-gutters": { backgroundColor: "transparent", borderRight: "1px solid rgb(var(--c-white) / 0.08)" },
  ".cm-error-line": { backgroundColor: "rgba(244, 63, 94, 0.18)" },
});

const CONSOLE_COLORS: Record<ConsoleEntry["kind"], string> = {
  info: "text-sky-300",
  stdout: "text-slate-200",
  stderr: "text-amber-300",
  error: "text-rose-300",
};

function Editor() {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const themeCompartment = useRef(new Compartment());
  const theme = useThemeStore((state) => state.theme);
  const errorLine = useScriptStore((state) => state.errorLine);

  useEffect(() => {
    if (!host.current) return;
    const store = useScriptStore.getState();
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: store.code,
        extensions: [
          keymap.of([
            {
              key: "Mod-Enter",
              preventDefault: true,
              run: () => {
                void useScriptStore.getState().run();
                return true;
              },
            },
          ]),
          basicSetup,
          python(),
          baseTheme,
          errorLineField,
          themeCompartment.current.of(useThemeStore.getState().theme === "dark" ? oneDark : []),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) useScriptStore.getState().setCode(update.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = editor;

    // Plantillas y archivos cambian el código desde fuera del editor.
    const unsubscribe = useScriptStore.subscribe((state) => {
      const current = editor.state.doc.toString();
      if (state.code !== current) {
        editor.dispatch({ changes: { from: 0, to: current.length, insert: state.code } });
      }
    });
    return () => {
      unsubscribe();
      editor.destroy();
      view.current = null;
    };
  }, []);

  useEffect(() => {
    view.current?.dispatch({
      effects: themeCompartment.current.reconfigure(theme === "dark" ? oneDark : []),
    });
  }, [theme]);

  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const effects: StateEffect<unknown>[] = [setErrorLine.of(errorLine)];
    if (errorLine !== null && errorLine <= editor.state.doc.lines) {
      effects.push(EditorView.scrollIntoView(editor.state.doc.line(errorLine).from, { y: "center" }));
    }
    editor.dispatch({ effects });
  }, [errorLine]);

  return <div ref={host} className="h-full min-h-0 overflow-hidden" />;
}

function PhaseBadge() {
  const phase = useScriptStore((state) => state.phase);
  const detail = useScriptStore((state) => state.phaseDetail);
  const running = useScriptStore((state) => state.running);

  if (phase === "loading") {
    return (
      <span className="inline-flex items-center gap-1 text-[10px] text-slate-400">
        <Loader2 size={11} className="animate-spin" />
        {detail ?? "Preparando Python…"}
      </span>
    );
  }
  if (running) {
    return (
      <span className="inline-flex items-center gap-1 text-[10px] text-slate-400">
        <Loader2 size={11} className="animate-spin" />
        Ejecutando…
      </span>
    );
  }
  if (phase === "error") {
    return <span className="text-[10px] text-rose-300">Python no disponible</span>;
  }
  if (phase === "ready") {
    return <span className="text-[10px] text-emerald-300">Python listo</span>;
  }
  return null;
}

export default function ScriptPanel() {
  const open = useScriptStore((state) => state.open);
  const setOpen = useScriptStore((state) => state.setOpen);
  const running = useScriptStore((state) => state.running);
  const phase = useScriptStore((state) => state.phase);
  const output = useScriptStore((state) => state.output);
  const templates = useScriptStore((state) => state.templates);
  const fileName = useScriptStore((state) => state.fileName);
  const run = useScriptStore((state) => state.run);
  const stop = useScriptStore((state) => state.stop);
  const clearOutput = useScriptStore((state) => state.clearOutput);
  const loadTemplates = useScriptStore((state) => state.loadTemplates);
  const loadTemplate = useScriptStore((state) => state.loadTemplate);
  const consoleEnd = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open && templates.length === 0) void loadTemplates();
  }, [open, templates.length, loadTemplates]);

  useEffect(() => {
    consoleEnd.current?.scrollIntoView({ block: "end" });
  }, [output]);

  if (!open) return null;
  const busy = running || phase === "loading";

  return (
    <aside className="absolute inset-y-0 left-0 z-30 flex w-[460px] max-w-full flex-col border-r border-white/10 bg-slate-950/95 backdrop-blur-xl lg:relative lg:z-auto">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-white/10 px-3">
        <Code2 size={14} className="shrink-0 text-sky-300" />
        <span className="truncate text-xs font-semibold text-slate-100" title={fileName}>
          {fileName}
        </span>
        <div className="ml-auto flex items-center gap-1.5">
          <PhaseBadge />
          <button
            type="button"
            className="btn h-7 w-7 px-0"
            onClick={() => setOpen(false)}
            title="Cerrar el editor"
            aria-label="Cerrar el editor"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5 border-b border-white/10 px-3 py-2">
        {running ? (
          <button type="button" className="btn h-8" onClick={stop} title="Detener la ejecución">
            <Square size={13} />
            Detener
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-active h-8"
            onClick={() => void run()}
            disabled={busy}
            title="Ejecutar el script · Ctrl+Enter"
          >
            <Play size={13} />
            Ejecutar
          </button>
        )}
        <div className="relative min-w-0 flex-1">
          <select
            className="h-8 w-full appearance-none rounded-lg border border-white/10 bg-white/[0.04] pl-7 pr-2 text-[11px] text-slate-200 outline-none hover:border-white/20 focus:border-sky-400/60"
            value=""
            onChange={(event) => {
              const template = templates.find((t) => t.file === event.target.value);
              if (template) void loadTemplate(template);
            }}
            disabled={running || templates.length === 0}
            title="Reemplazar el script por una plantilla"
          >
            <option value="" disabled>
              Plantillas…
            </option>
            {templates.map((template) => (
              <option key={template.file} value={template.file}>
                {template.label}
              </option>
            ))}
          </select>
          <FileCode2
            size={13}
            aria-hidden
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-slate-400"
          />
        </div>
      </div>

      <div className="min-h-0 flex-[3]">
        <Editor />
      </div>

      <div className="flex min-h-0 flex-[2] flex-col border-t border-white/10">
        <div className="flex h-8 shrink-0 items-center justify-between px-3">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            Consola
          </span>
          <button
            type="button"
            className="btn h-6 px-1.5"
            onClick={clearOutput}
            title="Limpiar la consola"
            aria-label="Limpiar la consola"
            disabled={output.length === 0}
          >
            <Trash2 size={12} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-3 pb-3 font-mono text-[11px] leading-relaxed">
          {output.length === 0 ? (
            <div className="text-slate-600">
              La salida de print() y los errores aparecen aquí. Python se ejecuta en tu
              navegador; el script no sale de tu equipo.
            </div>
          ) : (
            output.map((entry, index) => (
              <pre key={index} className={cn("whitespace-pre-wrap break-words", CONSOLE_COLORS[entry.kind])}>
                {entry.text}
              </pre>
            ))
          )}
          <div ref={consoleEnd} />
        </div>
      </div>
    </aside>
  );
}
