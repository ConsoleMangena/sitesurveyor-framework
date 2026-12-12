/**
 * Minimal Python syntax highlighter for the console editor overlay.
 *
 * Tokenises first, escapes per segment, and wraps tokens in coloured spans
 * -- user code can never inject markup, so the result is safe to render
 * into the overlay <pre> behind the transparent textarea.
 */

const TOKEN_COLORS: Record<string, string> = {
  comment: "#7d8590",
  string: "#7ee787",
  keyword: "#ff7b72",
  builtin: "#ffa657",
  number: "#79c0ff",
  decorator: "#d2a8ff",
  class: "#ffa657",
};

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const PY_TOKEN_RE =
  /(#.*$)|((?:f|F|r|b|br|rb|u|fr|rf)?(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'))|(@[\w.]+)|(\b\d[\w._]*\b)|(\b(?:import|from|as|def|return|if|elif|else|for|while|in|is|not|and|or|with|class|try|except|finally|raise|lambda|pass|break|continue|yield|global|None|True|False)\b)|(\b(?:print|len|range|sorted|str|int|float|list|dict|set|enumerate|zip|isinstance|hasattr|getattr|setattr|super|type|abs|min|max|sum|open)\b)|(\b[A-Z][A-Za-z0-9_]*\b)/gm;

/** Words the Tab completion knows: engine config surface + engine entry points. */
export const PYTHON_COMPLETIONS: string[] = [
  "cfg.OUT", "cfg.RAW", "cfg.EXTERNAL", "cfg.TARGET_LAT", "cfg.TARGET_LON",
  "cfg.AOI_SLUG", "cfg.WIDTH", "cfg.HEIGHT", "cfg.CELL", "cfg.EPSG",
  "cfg.BBOX_WGS84", "cfg.TRANSFORM", "cfg.LOCAL_CRS", "cfg.CLIENT",
  "cfg.set_target_site(", "cfg.set_weights(", "cfg.set_constraints(",
  "cfg.set_data_sources(", "cfg.set_composite(", "cfg.SiteContext",
  "cfg.WATER_WEIGHTS", "cfg.MINERAL_WEIGHTS", "cfg.SOIL_WEIGHTS", "cfg.HAZARD_WEIGHTS",
  "run_water_survey(", "run_minerals_survey(", "run_soil_survey(", "run_hazard_survey(",
  "record_outcome(", "validation_summary(", "run_ndvi_timeseries(", "check_coverage(",
  "robust_norm(", "weighted_overlay(", "warp(", "print(", "range(", "len(", "sorted(",
  "import", "from",
];

/**
 * Complete the dotted word ending at `caret`. Returns the replacement word
 * and where it starts, or null when nothing unambiguous matches (the Tab
 * key then keeps its usual indent behaviour).
 */
export function completePythonToken(
  value: string,
  caret: number,
): { start: number; word: string } | null {
  const before = value.slice(0, caret);
  const match = /[A-Za-z_][\w.]*$/.exec(before);
  if (!match) return null;
  const prefix = match[0];
  const start = caret - prefix.length;
  const candidates = PYTHON_COMPLETIONS.filter(
    (candidate) => candidate.startsWith(prefix) && candidate !== prefix,
  );
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return { start, word: candidates[0] };
  // Complete to the longest common prefix when it extends what was typed.
  let common = candidates[0];
  for (const candidate of candidates.slice(1)) {
    let i = 0;
    while (i < common.length && i < candidate.length && common[i] === candidate[i]) i += 1;
    common = common.slice(0, i);
  }
  return common.length > prefix.length ? { start, word: common } : null;
}

/**
 * Indentation for the new line after Enter: keep the current line's indent,
 * and add one level when the line ends with a colon (block opener).
 */
export function indentForNextLine(currentLine: string): string {
  const base = /^[ \t]*/.exec(currentLine)?.[0] ?? "";
  return currentLine.trimEnd().endsWith(":") ? `${base}    ` : base;
}

/**
 * Backspace inside indentation deletes back to the previous tab stop
 * (4 spaces), instead of one space at a time. Returns null when the caret
 * is not inside leading whitespace (native backspace should run).
 */
export function backspaceIndent(
  value: string,
  caret: number,
): { text: string; caret: number } | null {
  if (caret <= 0) return null;
  const lineStart = value.lastIndexOf("\n", caret - 1) + 1;
  const before = value.slice(lineStart, caret);
  if (!/^[ ]+$/.test(before)) return null;
  const step = before.length % 4 === 0 ? 4 : before.length % 4;
  const del = Math.min(step, before.length);
  return {
    text: value.slice(0, caret - del) + value.slice(caret),
    caret: caret - del,
  };
}

export function highlightPython(code: string): string {
  let html = "";
  let last = 0;
  PY_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PY_TOKEN_RE.exec(code)) !== null) {
    html += escapeHtml(code.slice(last, match.index));
    const kind = match[1]
      ? "comment"
      : match[2]
        ? "string"
        : match[3]
          ? "decorator"
          : match[4]
            ? "number"
            : match[5]
              ? "keyword"
              : match[6]
                ? "builtin"
                : "class";
    html += `<span style="color:${TOKEN_COLORS[kind]}${kind === "comment" ? ";font-style:italic" : ""}">${escapeHtml(match[0])}</span>`;
    last = match.index + match[0].length;
    if (match[0].length === 0) PY_TOKEN_RE.lastIndex += 1;
  }
  html += escapeHtml(code.slice(last));
  return html;
}
