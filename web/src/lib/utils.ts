export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(" ");
}

export function isPythonFile(file: File): boolean {
  return /\.py$/i.test(file.name);
}

export function isJsonFile(file: File): boolean {
  return /\.json$/i.test(file.name) || file.type === "application/json";
}
