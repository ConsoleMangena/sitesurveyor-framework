/**
 * What the file manager can show without downloading: which names are text, how
 * much of them is worth previewing, and the first rows of a table.
 *
 * The CSV reader here is deliberately a preview reader — quoted fields are
 * handled for the common case, and anything stranger reports as a single column
 * rather than pretending to be a parser. Real table work belongs in the console.
 */

const TEXT_EXTENSIONS = new Set([
  "py",
  "txt",
  "md",
  "json",
  "geojson",
  "kml",
  "csv",
  "tsv",
  "yml",
  "yaml",
  "toml",
  "ini",
  "cfg",
  "log",
  "html",
  "css",
  "js",
  "ts",
  "sh",
]);

/** Characters of a text file the preview pane shows before cutting it short. */
export const PREVIEW_TEXT_CHARS = 4000;

function extension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
}

/** True for the extensions the editor and the preview can open as text. */
export function isTextFileName(name: string): boolean {
  return TEXT_EXTENSIONS.has(extension(name));
}

/** The extensions a browser can draw directly in an `<img>`. */
export function isImageFileName(name: string): boolean {
  return ["png", "jpg", "jpeg", "webp", "gif", "svg"].includes(extension(name));
}

/**
 * One line of a delimited text, split into cells.
 *
 * A quoted cell may hold the delimiter — `"Gweru, north"` is one cell, not two —
 * so the split walks the line instead of splitting it. Doubled quotes inside a
 * quoted cell are the escape the format uses.
 */
function splitRow(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"') {
      if (quoted && line[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
      continue;
    }
    if (char === delimiter && !quoted) {
      cells.push(cell.trim());
      cell = "";
      continue;
    }
    cell += char;
  }
  cells.push(cell.trim());
  return cells;
}

/** The first rows of a delimited text, for the preview table. */
export function tablePreview(
  text: string,
  maxRows = 12,
): { header: string[]; rows: string[][] } | null {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (lines.length === 0) return null;
  const delimiter = lines[0].includes("\t") && !lines[0].includes(",") ? "\t" : ",";
  const header = splitRow(lines[0], delimiter);
  const rows = lines.slice(1, maxRows + 1).map((line) => splitRow(line, delimiter));
  return { header, rows };
}

/** A text cut to what the preview shows, and whether anything was left out. */
export function previewText(text: string): { shown: string; truncated: boolean } {
  if (text.length <= PREVIEW_TEXT_CHARS) return { shown: text, truncated: false };
  return { shown: text.slice(0, PREVIEW_TEXT_CHARS), truncated: true };
}
