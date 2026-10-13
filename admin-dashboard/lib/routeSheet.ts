// Parse a pasted route sheet: one stop per line, in travel order (home area -> college), with an optional time.
//   "Redhills Bus Stand, 6:45" · "Puzhal 6:52 AM" · "Madhavaram - 7.05" · "Moolakadai 0712"
// Or CSV / spreadsheet paste with a header: stop_name,time[,latitude,longitude].
import { normHeader, parseCsv } from "./csv";

export interface SheetLine {
  /** 1-based line in the pasted text (for messages). */
  line: number;
  name: string;
  /** "HH:MM" (24 h) or "" when the line has no time. */
  time: string;
  latitude?: number;
  longitude?: number;
  /** Set when the time could not be read (the line is still kept). */
  warning?: string;
}

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Read a time like "6:45", "6.45", "6:45 AM", "6.45pm", "0645", "7 AM" -> "HH:MM" (24 h).
 * Times without AM/PM are taken as written (so before 12 = morning). Returns null if it is not a time.
 */
export function parseTime(raw: string): string | null {
  const t = raw.trim().toLowerCase().replace(/\s+/g, " ");
  const m = /^(\d{1,2})(?:[:.](\d{2})|(\d{2}))?(?:\s*(?:hrs?|h))?\s*(?:([ap])\.?\s*m\.?)?$/.exec(t);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? m[3] ?? 0);
  const ap = m[4];
  // "7" alone is not a time; "7 am" is. "645" needs AM/PM too; "0645" does not.
  if (m[2] == null && m[3] == null && !ap) return null;
  if (m[3] != null && m[1].length + m[3].length < 4 && !ap) return null;
  if (min > 59) return null;
  if (ap) {
    if (h < 1 || h > 12) return null;
    if (ap === "p" && h < 12) h += 12;
    if (ap === "a" && h === 12) h = 0;
  } else if (h > 23) return null;
  return `${pad(h)}:${pad(min)}`;
}

// A time at the end of a line, after a separator (comma, tab, dash, pipe, semicolon or space).
const TRAILING_TIME = /(?:^|[\s,;|\t–—-])(\d{1,2}(?:[:.]\d{2}|\d{2})?(?:\s*(?:hrs?|h))?\s*(?:[ap]\.?\s*m\.?)?)\s*$/i;

function splitLine(text: string): { name: string; time: string; warning?: string } {
  // Drop leading numbering: "1.", "1)", "1 -", "#1".
  let s = text.replace(/^\s*#?\d{1,3}\s*[.)\]:-]\s+/, "").trim();
  // Tab-separated (pasted from a spreadsheet): first cell name, second time.
  if (s.includes("\t")) {
    const cells = s.split("\t").map((c) => c.trim()).filter(Boolean);
    if (cells.length >= 2) {
      const t = parseTime(cells[1]);
      return t ? { name: cells[0], time: t } : { name: cells[0], time: "", warning: `Could not read the time "${cells[1]}"` };
    }
    s = cells[0] ?? "";
  }
  const m = TRAILING_TIME.exec(s);
  if (m) {
    const t = parseTime(m[1]);
    if (t) {
      const name = s.slice(0, m.index).replace(/[\s,;|\t–—-]+$/, "").trim();
      if (name) return { name, time: t };
    }
  }
  return { name: s.replace(/[\s,;|–—-]+$/, "").trim(), time: "" };
}

const NAME_KEYS = ["stopname", "stop", "name", "place", "location", "stoppoint", "pickuppoint", "boardingpoint"];
const TIME_KEYS = ["time", "morningtime", "reachtime", "pickuptime", "arrival", "arrivaltime", "estimatedtime", "eta", "timing"];
const LAT_KEYS = ["latitude", "lat"];
const LNG_KEYS = ["longitude", "lng", "lon", "long"];

/** Parse a route sheet. Returns the stops in order, plus any lines that were skipped. */
export function parseRouteSheet(text: string): { stops: SheetLine[]; skipped: { line: number; text: string; reason: string }[]; csv: boolean } {
  const skipped: { line: number; text: string; reason: string }[] = [];
  const firstLine = text.split(/\r?\n/).find((l) => l.trim()) ?? "";
  const headerCells = /[,\t;]/.test(firstLine) ? parseCsv(firstLine)[0]?.map(normHeader) ?? [] : [];
  const nameCol = headerCells.findIndex((h) => NAME_KEYS.includes(h));

  if (nameCol >= 0) {
    // CSV with a header row.
    const rows = parseCsv(text);
    const head = rows[0].map(normHeader);
    const timeCol = head.findIndex((h) => TIME_KEYS.includes(h));
    const latCol = head.findIndex((h) => LAT_KEYS.includes(h));
    const lngCol = head.findIndex((h) => LNG_KEYS.includes(h));
    const stops: SheetLine[] = [];
    rows.slice(1).forEach((r, i) => {
      const line = i + 2;
      const name = (r[nameCol] ?? "").trim();
      if (!name) { skipped.push({ line, text: r.join(", "), reason: "No stop name" }); return; }
      const rawTime = timeCol >= 0 ? (r[timeCol] ?? "").trim() : "";
      const time = rawTime ? parseTime(rawTime) : "";
      const lat = latCol >= 0 ? parseFloat(r[latCol] ?? "") : NaN;
      const lng = lngCol >= 0 ? parseFloat(r[lngCol] ?? "") : NaN;
      const okPos = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
      stops.push({
        line, name, time: time ?? "",
        ...(okPos ? { latitude: lat, longitude: lng } : {}),
        ...(rawTime && !time ? { warning: `Could not read the time "${rawTime}"` } : {}),
      });
    });
    return { stops, skipped, csv: true };
  }

  const stops: SheetLine[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    const t = raw.trim();
    if (!t || t.startsWith("//")) return;
    const { name, time, warning } = splitLine(raw);
    if (!name) { skipped.push({ line, text: t, reason: "No stop name" }); return; }
    stops.push({ line, name, time, ...(warning ? { warning } : {}) });
  });
  return { stops, skipped, csv: false };
}
