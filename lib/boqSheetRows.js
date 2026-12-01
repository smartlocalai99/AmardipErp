// Rules for the ERP's rows in the BOQ sheet's 'Form Responses 1' tab. Pure
// functions (no Google or DB calls) so they can be unit-tested.
//
// Why rows are found by a key, not by row number: the tab is linked to the
// client's Google Form, and the form inserts each new response directly
// under its own last response, pushing every row below it down by one. So
// an ERP row's number changes over time. Each ERP row is identified instead
// by the exact text the ERP wrote in its Timestamp cell (column A): an ISO
// time to the millisecond, e.g. "2026-11-30T06:32:25.082Z" — the "row key".
// Form responses never look like that (the form writes real date-times).

const ERP_KEY = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

// Column positions in 'Form Responses 1' (A..N), as the ERP writes them.
export const FORM_COLUMNS = {
  key: 0, // A Timestamp
  name: 2, // C
  mobile: 4, // E
  wellWidth: 5, // F
  wellDepth: 6, // G
  floors: 7, // H
  passengers: 8, // I
  doorType: 9, // J
  cabinType: 10, // K
  motorType: 12, // M
};

export function isErpRowKey(value) {
  return typeof value === "string" && ERP_KEY.test(value.trim());
}

export function newRowKey(date = new Date()) {
  return new Date(date).toISOString();
}

// The client's pricing sheet only matches "SS Cabin + Auto Door" written
// with TWO spaces between "SS" and "CABIN" (a long-standing quirk of their
// lookup table); the ERP's own value stays the clean single-space form.
export function cabinTypeForSheet(cabinType) {
  if (cabinType === "SS CABIN AUTO DOOR") return "SS  CABIN AUTO DOOR";
  return cabinType;
}

// The pricing sheet has separate, higher prices for clad auto doors with a
// 900/1000MM opening, under the names the client's Google Form uses
// ("MS CLAD AUTO DOOR 900/1000", "SS CLAD AUTO DOOR 900/1000"). The app has
// one clad door type plus a door-opening field, so the opening picks the
// price: 900MM and wider use the 900/1000 price (the sheet has no separate
// 1200MM price). The ERP's own stored door type is unchanged.
const CLAD_900_1000 = {
  "MS CLAD AUTO DOOR": "MS CLAD AUTO DOOR 900/1000",
  "SS CLAD AUTO DOOR": "SS CLAD AUTO DOOR 900/1000",
};
export function doorTypeForSheet(doorType, doorOpening) {
  const wide = CLAD_900_1000[doorType];
  const openingMm = Number(String(doorOpening ?? "").replace(/\D/g, ""));
  return wide && openingMm >= 900 ? wide : doorType;
}

// The row the ERP writes for a quotation, columns A..N.
export function boqRowValues(quotation, key) {
  return [
    key, // A: Timestamp (the row key)
    "", // B: S.NO
    quotation.customerName, // C
    quotation.address || "", // D
    quotation.mobileNo, // E
    quotation.wellWidth, // F: Wall Width
    quotation.wellDepth, // G: Wall Depth
    quotation.noOfFloors, // H
    quotation.noOfPassenger, // I
    doorTypeForSheet(quotation.doorType, quotation.doorOpening), // J
    cabinTypeForSheet(quotation.cabinType), // K
    quotation.headRoom, // L
    quotation.motorType, // M
    quotation.doorOpening, // N
  ];
}

// One cell for a Sheets appendCells request, typed the way the ERP's old
// USER_ENTERED writes were: digit-only text (mobile numbers, sizes) becomes a
// number, everything else stays text, blanks stay empty.
export function sheetCell(value) {
  if (value === null || value === undefined || value === "") return {};
  if (typeof value === "number") {
    return Number.isFinite(value) ? { userEnteredValue: { numberValue: value } } : {};
  }
  const text = String(value);
  if (/^\d{1,15}(\.\d+)?$/.test(text)) return { userEnteredValue: { numberValue: Number(text) } };
  return { userEnteredValue: { stringValue: text } };
}

function cellText(value) {
  return value === null || value === undefined ? "" : String(value).trim();
}

function sameName(a, b) {
  return cellText(a).toLowerCase().replace(/\s+/g, " ") === cellText(b).toLowerCase().replace(/\s+/g, " ");
}

function digits(value) {
  return cellText(value).replace(/\D/g, "");
}

function sameNumber(a, b) {
  const x = Number(cellText(a));
  const y = Number(cellText(b));
  return Number.isFinite(x) && Number.isFinite(y) && x === y;
}

function sameText(a, b) {
  return cellText(a).toUpperCase().replace(/\s+/g, "") === cellText(b).toUpperCase().replace(/\s+/g, "");
}

// Does this sheet row (array of cells A..N) hold this quotation?
export function rowMatchesQuotation(row, quotation) {
  if (!Array.isArray(row)) return false;
  return (
    sameName(row[FORM_COLUMNS.name], quotation.customerName) &&
    digits(row[FORM_COLUMNS.mobile]) === digits(quotation.mobileNo) &&
    digits(quotation.mobileNo) !== "" &&
    sameNumber(row[FORM_COLUMNS.wellWidth], quotation.wellWidth) &&
    sameNumber(row[FORM_COLUMNS.wellDepth], quotation.wellDepth) &&
    sameText(row[FORM_COLUMNS.floors], quotation.noOfFloors)
  );
}

// Light check used when reading a computed row: same customer and mobile.
export function rowIsSameCustomer(row, quotation) {
  if (!Array.isArray(row)) return false;
  return sameName(row[FORM_COLUMNS.name], quotation.customerName) && digits(row[FORM_COLUMNS.mobile]) === digits(quotation.mobileNo);
}

// Same quote as one of the client's own form responses: same mobile, well
// size, floors, passengers, door, cabin and motor. The name isn't compared —
// quotations imported from the form often had the name tidied up in the ERP
// afterwards (e.g. "NAJAR AHMADH" became "Nazeer Ahamad S").
export function rowIsSameQuote(row, quotation) {
  if (!Array.isArray(row)) return false;
  return (
    digits(quotation.mobileNo) !== "" &&
    digits(row[FORM_COLUMNS.mobile]) === digits(quotation.mobileNo) &&
    sameNumber(row[FORM_COLUMNS.wellWidth], quotation.wellWidth) &&
    sameNumber(row[FORM_COLUMNS.wellDepth], quotation.wellDepth) &&
    sameText(row[FORM_COLUMNS.floors], quotation.noOfFloors) &&
    sameNumber(row[FORM_COLUMNS.passengers], quotation.noOfPassenger) &&
    sameText(row[FORM_COLUMNS.doorType], quotation.doorType) &&
    sameText(row[FORM_COLUMNS.cabinType], quotation.cabinType) &&
    sameText(row[FORM_COLUMNS.motorType], quotation.motorType)
  );
}

// Would the sheet price this form response exactly like the row the ERP
// would write for this quotation? Same quote, and the same door as the ERP
// sends it (a 900MM+ clad door goes as the 900/1000 door).
export function formRowPricesQuotation(row, quotation) {
  return rowIsSameQuote(row, quotation) && sameText(row?.[FORM_COLUMNS.doorType], doorTypeForSheet(quotation.doorType, quotation.doorOpening));
}

const DAY_MS = 86400000;
// The BOQ sheet's time zone is Asia/Calcutta: form timestamps are sheet date
// serials in that local time.
const SHEET_UTC_OFFSET_MS = 5.5 * 60 * 60 * 1000;

// A column-A cell as epoch ms: an ERP row key (ISO text) or a form timestamp.
function cellTimeMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) return Math.round((value - 25569) * DAY_MS) - SHEET_UTC_OFFSET_MS;
  const ms = new Date(cellText(value)).getTime();
  return Number.isFinite(ms) ? ms : NaN;
}

function timeMs(value) {
  const ms = value ? new Date(value).getTime() : NaN;
  return Number.isFinite(ms) ? ms : NaN;
}

// The client's own form response (not an ERP row) holding the same quote as
// this quotation — how quotations imported from the form are found. If
// several match, the one timestamped closest to the quotation's creation.
// Returns the 1-based row number, or null.
export function findFormResponseRow(quotation, formRows) {
  const created = timeMs(quotation.createdAt);
  let best = null;
  let bestGap = Infinity;
  (formRows || []).forEach((row, i) => {
    if (i === 0 || !Array.isArray(row)) return;
    const stamp = row[FORM_COLUMNS.key];
    if (cellText(stamp) === "" || isErpRowKey(stamp) || !rowIsSameQuote(row, quotation)) return;
    const written = cellTimeMs(stamp);
    const gap = Number.isFinite(created) && Number.isFinite(written) ? Math.abs(written - created) : Number.MAX_SAFE_INTEGER;
    if (best === null || gap < bestGap) {
      best = i + 1;
      bestGap = gap;
    }
  });
  return best;
}

// The ERP writes a new quotation's row moments after creating it: an ERP row
// keyed within this window of a quotation's creation, for the same mobile,
// is that quotation's first row — even if its name was edited afterwards.
const FIRST_WRITE_WINDOW_MS = 2 * 60 * 1000;
function isFirstWriteOf(row, quotation) {
  const created = timeMs(quotation.createdAt);
  const written = cellTimeMs(row?.[FORM_COLUMNS.key]);
  const mobile = digits(quotation.mobileNo);
  return (
    Number.isFinite(created) && Number.isFinite(written) && Math.abs(written - created) <= FIRST_WRITE_WINDOW_MS &&
    mobile !== "" && digits(row[FORM_COLUMNS.mobile]) === mobile
  );
}

// The day the ERP started writing quotations into 'Form Responses 1'
// (8 Aug 2026). Older quotations in its database were imported from the
// client's form responses.
const ERP_SHEET_WRITES_SINCE_MS = Date.parse("2026-08-08T00:00:00Z");

// Is this one of the ERP's own quotations (as opposed to one imported from
// the client's form responses)? It has a row key; or an ERP row (row key in
// column A) in 'Form Responses 1' is its row; or it was created since the
// ERP started writing to the sheet and isn't one of the form's responses.
export function erpWroteQuotation(quotation, formRows) {
  if (quotation.key) return true;
  const rows = formRows || [];
  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i];
    if (!Array.isArray(row) || !isErpRowKey(row[FORM_COLUMNS.key])) continue;
    if (rowMatchesQuotation(row, quotation) || isFirstWriteOf(row, quotation)) return true;
  }
  const created = timeMs(quotation.createdAt);
  return Number.isFinite(created) && created >= ERP_SHEET_WRITES_SINCE_MS && !findFormResponseRow(quotation, rows);
}

// Map of row key -> 1-based row number, from the tab's column A values
// (index 0 = row 1). First occurrence wins.
export function indexRowKeys(columnA) {
  const index = new Map();
  (columnA || []).forEach((value, i) => {
    const text = cellText(value);
    if (text && !index.has(text)) index.set(text, i + 1);
  });
  return index;
}

// Where each ERP quotation is in the current 'Form Responses 1' rows
// (array of rows A..N; index 0 = header row 1). Each quotation is
//   { id, key, storedRow, customerName, mobileNo, wellWidth, wellDepth, noOfFloors, createdAt }
// and lands in exactly one list:
//   present — its row key is in the tab (row = where it is now)
//   linked  — its key isn't in the tab (or it has none: written before row
//             keys existed), but its row was found by its details (the
//             ERP-written row it adopts; key = that row's column A;
//             previousKey = the key it had before, if any)
//   missing — not in the tab: overwritten, or left behind in an old tab
// A sheet row is never given to two quotations.
export function planSheetPresence(quotations, formRows) {
  const rows = formRows || [];
  const keyIndex = indexRowKeys(rows.map((row) => (Array.isArray(row) ? row[FORM_COLUMNS.key] : "")));
  const used = new Set();
  const present = [];
  const linked = [];
  const missing = [];
  const pending = [];

  for (const quotation of quotations) {
    const row = quotation.key ? keyIndex.get(quotation.key) : undefined;
    if (row && !used.has(row)) {
      used.add(row);
      present.push({ id: quotation.id, key: quotation.key, row });
    } else {
      pending.push(quotation);
    }
  }

  const erpRows = [];
  rows.forEach((row, i) => {
    if (i > 0 && Array.isArray(row) && isErpRowKey(row[FORM_COLUMNS.key])) erpRows.push(i + 1);
  });

  for (const quotation of pending) {
    let found = null;
    const stored = Number(quotation.storedRow);
    if (Number.isInteger(stored) && stored > 1 && !used.has(stored)) {
      const row = rows[stored - 1];
      if (Array.isArray(row) && isErpRowKey(row[FORM_COLUMNS.key]) && rowMatchesQuotation(row, quotation)) found = stored;
    }
    if (!found) {
      const created = quotation.createdAt ? new Date(quotation.createdAt).getTime() : NaN;
      let bestGap = Infinity;
      for (const rowNumber of erpRows) {
        if (used.has(rowNumber)) continue;
        const row = rows[rowNumber - 1];
        if (!rowMatchesQuotation(row, quotation)) continue;
        const written = new Date(cellText(row[FORM_COLUMNS.key])).getTime();
        const gap = Number.isFinite(created) && Number.isFinite(written) ? Math.abs(written - created) : 0;
        if (gap < bestGap) {
          bestGap = gap;
          found = rowNumber;
        }
      }
    }
    if (!found) {
      // Its first row, written moments after it was created, when that row is
      // still the same quote (only the name may have been edited since).
      found = erpRows.find((rowNumber) => !used.has(rowNumber) && isFirstWriteOf(rows[rowNumber - 1], quotation) && rowIsSameQuote(rows[rowNumber - 1], quotation)) || null;
    }
    if (found) {
      used.add(found);
      linked.push({ id: quotation.id, key: cellText(rows[found - 1][FORM_COLUMNS.key]), row: found, previousKey: quotation.key || null });
    } else {
      missing.push(quotation);
    }
  }

  return { present, linked, missing };
}

// The full picture for the "add back to sheet" check. Only quotations the
// ERP itself wrote take part (see erpWroteQuotation); the ERP's database also
// holds quotations imported from the client's form responses, which were
// never ERP rows and must never be "added back" as duplicates.
//   present / linked — as planSheetPresence
//   missing    — written by the ERP and not in 'Form Responses 1'
//   inForm     — written by the ERP, but the same quote is in the sheet as one
//                of the client's own form responses: left alone
//   notFromApp — not one of the ERP's own (e.g. imported from the form)
export function planErpSheetRows(quotations, formRows) {
  const fromApp = [];
  const notFromApp = [];
  for (const quotation of quotations) {
    (erpWroteQuotation(quotation, formRows) ? fromApp : notFromApp).push(quotation);
  }
  const plan = planSheetPresence(fromApp, formRows);
  const missing = [];
  const inForm = [];
  for (const quotation of plan.missing) {
    (findFormResponseRow(quotation, formRows) ? inForm : missing).push(quotation);
  }
  return { present: plan.present, linked: plan.linked, missing, inForm, notFromApp };
}

// Row keys for quotations being added back: their original creation time,
// nudged by a millisecond if that text is already taken.
export function restoreKeys(quotations, takenKeys = []) {
  const taken = new Set(takenKeys);
  return quotations.map((quotation) => {
    let time = quotation.createdAt ? new Date(quotation.createdAt).getTime() : Date.now();
    if (!Number.isFinite(time)) time = Date.now();
    let key = newRowKey(time);
    while (taken.has(key)) {
      time += 1;
      key = newRowKey(time);
    }
    taken.add(key);
    return key;
  });
}

// The live sheet spells this header "COUSTMER PRICE"; the correct spelling
// is accepted too in case someone fixes it.
const PRICE_HEADERS = new Set(["customerprice", "coustmerprice"]);

// "Customer Price" column in the 'boq automation' header row (0-based), or
// Z (25) — where it has always been — if the header isn't found.
export function priceColumnIndex(headers) {
  const index = (headers || []).findIndex((h) => PRICE_HEADERS.has(cellText(h).toLowerCase().replace(/[^a-z]/g, "")));
  return index >= 0 ? index : 25;
}

export function columnLetter(index) {
  let n = index + 1;
  let letters = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

export function parsePrice(raw) {
  const candidate = Number(String(raw ?? "").replace(/[^0-9.]/g, ""));
  return Number.isFinite(candidate) && candidate > 0 ? candidate : null;
}
