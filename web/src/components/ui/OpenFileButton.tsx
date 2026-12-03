import { useRef, type ReactNode } from "react";
import { Upload } from "lucide-react";
import { cn, isJsonFile, isPythonFile } from "../../lib/utils";
import { useModelStore } from "../../store/useModelStore";
import { useScriptStore } from "../../store/useScriptStore";

interface OpenFileButtonProps {
  className?: string;
  children?: ReactNode;
}

export default function OpenFileButton({
  className,
  children,
}: OpenFileButtonProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const loadFromFile = useModelStore((state) => state.loadFromFile);

  return (
    <>
      <button
        type="button"
        className={cn("btn", className)}
        onClick={() => inputRef.current?.click()}
        title="Abrir un JSON exportado por pymas o un script .py"
        aria-label="Abrir un JSON exportado por pymas o un script .py"
      >
        {children ?? (
          <>
            <Upload size={13} />
            <span className="hidden sm:inline">Abrir</span>
          </>
        )}
      </button>
      <input
        ref={inputRef}
        type="file"
        accept=".json,application/json,.py"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file && isPythonFile(file)) void useScriptStore.getState().loadFile(file);
          else if (file && isJsonFile(file)) void loadFromFile(file);
          event.target.value = "";
        }}
      />
    </>
  );
}
