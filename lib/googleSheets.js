import { google } from "googleapis";
import {
  boqRowValues, sheetCell, indexRowKeys, rowIsSameCustomer, rowIsSameQuote, isErpRowKey, priceColumnIndex, columnLetter, parsePrice,
} from "./boqSheetRows.js";

// "boq automation" is a computed/mirrored tab, not real data — its columns
// A-N are a single ARRAYFORMULA spilling down from 'Form Responses 1', and
// O-Z are array formulas calculating cost off that mirrored data. Writing
// directly into "boq automation" breaks the array formula's spill (#REF!).
// The real data table — the one the client's own Google Form submits into —
// is "Form Responses 1". We must only ever append there, and only ever read
// the calculated price back from "boq automation".
const DATA_ENTRY_TAB = "Form Responses 1";
const PRICE_OUTPUT_TAB = "boq automation";

// The real header row of "boq automation", columns A-Z, as confirmed against
// the live sheet — used to label the full BOQ row for display.
export const BOQ_ROW_HEADINGS = [
  "Timestamp",
  "S.NO",
  "Name",
  "Address",
  "Mobile No",
  "Wall Width",
  "Wall Depth",
  "No. of Floors",
  "No. of Passenger",
  "Door Type",
  "Cabin Type",
  "Head Room",
  "Motor Type",
  "Door Opening",
  "Common Material",
  "Door Material",
  "Cabin Material",
  "Motor Material",
  "Rope Cost",
  "Rail Cost",
  "Additional LF Cost",
  "Total Cost",
  "Labour & Transport",
  "Tax",
  "Project Cost",
  "Customer Price",
];

let sheetsClient = null;
let ongoingProjectsTabTitle = null;
const DEFAULT_ONGOING_PROJECT_SHEET_ID = "1kuPjN3QsWd6-ruqo25zr9xaFoOWViaQH_yusbI73FJ0";
const DEFAULT_ONGOING_PROJECT_TAB = "ONGOING";
const ONGOING_PROJECT_CACHE_MS = 60 * 1000;
let ongoingProjectsCache = null;

function getSheetsClient() {
  if (sheetsClient) return sheetsClient;

  const clientEmail = process.env.GOOGLE_CLIENT_EMAIL;
  const privateKey = (process.env.GOOGLE_PRIVATE_KEY || "").replace(/\\n/g, "\n");

  if (!clientEmail || !privateKey || !process.env.GOOGLE_SHEET_ID) {
    throw new Error("Google Sheets is not configured. Set GOOGLE_CLIENT_EMAIL, GOOGLE_PRIVATE_KEY, and GOOGLE_SHEET_ID.");
  }

  const auth = new google.auth.JWT({
    email: clientEmail,
    key: privateKey,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });

  sheetsClient = google.sheets({ version: "v4", auth });
  return sheetsClient;
}

async function getOngoingProjectsTabTitle() {
  if (ongoingProjectsTabTitle) return ongoingProjectsTabTitle;
  const configuredTitle = process.env.GOOGLE_ONGOING_PROJECT_TAB || DEFAULT_ONGOING_PROJECT_TAB;
  if (configuredTitle) {
    ongoingProjectsTabTitle = configuredTitle;
    return ongoingProjectsTabTitle;
  }

  const gid = Number(process.env.GOOGLE_ONGOING_PROJECT_GID || 47509655);
  if (!Number.isInteger(gid)) throw new Error("GOOGLE_ONGOING_PROJECT_GID must be a valid sheet tab id.");
  const sheets = getSheetsClient();
  const metadata = await sheets.spreadsheets.get({
    spreadsheetId: process.env.GOOGLE_ONGOING_PROJECT_SHEET_ID || DEFAULT_ONGOING_PROJECT_SHEET_ID,
    fields: "sheets.properties(sheetId,title)",
  });
  const tab = metadata.data.sheets?.find((sheet) => sheet.properties?.sheetId === gid);
  if (!tab?.properties?.title) throw new Error(`Google Sheet tab ${gid} was not found.`);
  ongoingProjectsTabTitle = tab.properties.title;
  return ongoingProjectsTabTitle;
}

// ─── BOQ rows ────────────────────────────────────────────────────────────────
// Each quotation is written as one row of 'Form Responses 1' (A-N, the same
// table the client's Google Form fills), and its price is read back from
// that row's copy in 'boq automation'. Two facts about the live sheet shape
// everything here (both seen on 30 Nov 2026):
//   1. 'Form Responses 1' is a Google Sheets table linked to the form, and
//      values.append aims at the row right after that table — ignoring ERP
//      rows already sitting below it — so each new quotation overwrote the
//      previous one. Rows are now added with appendCells, after the last row
//      that has any data.
//   2. The form inserts each new response directly under its own last
//      response, pushing rows below it down, so a saved row number goes
//      stale. Rows are found by their row key (the ISO timestamp the ERP
//      writes in column A — see lib/boqSheetRows.js) every time.

function sheetsAndId() {
  return { sheets: getSheetsClient(), spreadsheetId: process.env.GOOGLE_SHEET_ID };
}

async function sheetIdForTab(sheets, spreadsheetId, title) {
  const meta = await sheets.spreadsheets.get({ spreadsheetId, fields: "sheets.properties(sheetId,title)" });
  const tab = meta.data.sheets?.find((sheet) => sheet.properties?.title === title);
  if (!tab) throw new Error(`The BOQ sheet has no tab named "${title}". Rename the form responses tab back to "${title}".`);
  return tab.properties.sheetId;
}

async function readColumnA(sheets, spreadsheetId, tab) {
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `'${tab}'!A:A`,
    valueRenderOption: "UNFORMATTED_VALUE",
  });
  return (res.data.values || []).map((row) => (row?.[0] === undefined || row?.[0] === null ? "" : row[0]));
}

// Where each row key is now in 'Form Responses 1' (Map key -> row number).
export async function findFormRowsByKeys(keys) {
  const { sheets, spreadsheetId } = sheetsAndId();
  const index = indexRowKeys(await readColumnA(sheets, spreadsheetId, DATA_ENTRY_TAB));
  return new Map(keys.filter((key) => index.has(key)).map((key) => [key, index.get(key)]));
}

// Every row of 'Form Responses 1', A-N, raw values (index 0 = row 1).
export async function readFormResponseRows() {
  const { sheets, spreadsheetId } = sheetsAndId();
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `'${DATA_ENTRY_TAB}'!A:N`,
    valueRenderOption: "UNFORMATTED_VALUE",
  });
  return res.data.values || [];
}

// The ERP's rows (row key in column A) in the spreadsheet's other responses
// tabs — e.g. 'Old Form Responses 1', left behind when the client re-linked
// the form. Read-only: proof of which quotations the ERP itself wrote.
export async function readOtherTabsErpRows() {
  const { sheets, spreadsheetId } = sheetsAndId();
  const meta = await sheets.spreadsheets.get({ spreadsheetId, fields: "sheets.properties(sheetId,title)" });
  const titles = (meta.data.sheets || [])
    .map((sheet) => sheet.properties?.title)
    .filter((title) => title && title !== DATA_ENTRY_TAB && /form responses/i.test(title));
  if (!titles.length) return [];
  const res = await sheets.spreadsheets.values.batchGet({
    spreadsheetId,
    ranges: titles.map((title) => `'${title.replace(/'/g, "''")}'!A:N`),
    valueRenderOption: "UNFORMATTED_VALUE",
  });
  return (res.data.valueRanges || []).flatMap((range) => (range.values || []).filter((row) => Array.isArray(row) && isErpRowKey(row[0])));
}

// Adds quotations as new rows after the last row with data in 'Form
// Responses 1' — never over an existing row. One request, so quotations
// saved at the same moment still get separate rows. entries: [{ quotation,
// key }]. Returns where each key landed (Map key -> row number).
export async function appendBoqRows(entries) {
  if (!entries.length) return new Map();
  const { sheets, spreadsheetId } = sheetsAndId();
  const sheetId = await sheetIdForTab(sheets, spreadsheetId, DATA_ENTRY_TAB);
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: [{
        appendCells: {
          sheetId,
          fields: "userEnteredValue",
          rows: entries.map(({ quotation, key }) => ({ values: boqRowValues(quotation, key).map(sheetCell) })),
        },
      }],
    },
  });
  return findFormRowsByKeys(entries.map((entry) => entry.key));
}

export async function appendBoqRow(quotation, key) {
  const rows = await appendBoqRows([{ quotation, key }]);
  const row = rows.get(key);
  if (!row) throw new Error("Added the quotation to the sheet, but couldn't find its row afterwards. Try again in a moment.");
  return row;
}

// 'boq automation' header row, and which column holds the customer price.
async function readBoqLayout(sheets, spreadsheetId) {
  const res = await sheets.spreadsheets.values.get({ spreadsheetId, range: `'${PRICE_OUTPUT_TAB}'!1:1` });
  const headers = res.data.values?.[0] || [];
  return { headers, priceIndex: priceColumnIndex(headers) };
}

// The 'boq automation' row for a row key: found by the key in its column A
// (a copy of 'Form Responses 1' A-N). If its column A doesn't carry the key,
// falls back to the same row number as in 'Form Responses 1' — but only when
// that row is the same customer, so a shifted row is never mistaken for
// this quotation. formResponse: the row is one of the client's own form
// responses (a quotation imported from the form), checked as the same quote
// rather than by name, since the ERP's copy of the name may have been edited.
async function locateBoqRow(sheets, spreadsheetId, { key, quotation, formRow, formResponse = false }) {
  if (key) {
    const index = indexRowKeys(await readColumnA(sheets, spreadsheetId, PRICE_OUTPUT_TAB));
    if (index.has(key)) return { row: index.get(key), byKey: true };
  }
  if (formRow) {
    const res = await sheets.spreadsheets.values.get({ spreadsheetId, range: `'${PRICE_OUTPUT_TAB}'!A${formRow}:N${formRow}` });
    const located = { row: formRow, byKey: false, formResponse };
    if (stillSameRow(res.data.values?.[0] || [], located, key, quotation)) return located;
  }
  return null;
}

// Is this 'boq automation' row (A..) still the one that was located?
function stillSameRow(values, located, key, quotation) {
  if (located.byKey) return String(values[0] ?? "") === key;
  return located.formResponse ? rowIsSameQuote(values, quotation) : rowIsSameCustomer(values, quotation);
}

// Polls the price 'boq automation' calculates for a quotation's row. The
// array formulas need a moment to recalculate, so it retries until the
// deadline (callers keep it under the 15s function limit in vercel.json).
export async function pollBoqPrice({ key, quotation, formRow, formResponse = false, deadline = Date.now() + 11000 }) {
  const { sheets, spreadsheetId } = sheetsAndId();
  const { priceIndex } = await readBoqLayout(sheets, spreadsheetId);
  const priceColumn = columnLetter(priceIndex);
  const attempts = [1000, 1500, 1500, 2000, 2000, 2000];
  let located = null;

  for (const delayMs of attempts) {
    if (Date.now() + delayMs > deadline) break;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    if (!located) located = await locateBoqRow(sheets, spreadsheetId, { key, quotation, formRow, formResponse });
    if (!located) continue;
    const { row } = located;
    const res = await sheets.spreadsheets.values.get({ spreadsheetId, range: `'${PRICE_OUTPUT_TAB}'!A${row}:${priceColumn}${row}` });
    const values = res.data.values?.[0] || [];
    // The form may have pushed the row down since it was found: if this row
    // is no longer this quotation, find it again on the next try.
    if (!stillSameRow(values, located, key, quotation)) {
      located = null;
      continue;
    }
    const price = parsePrice(values[priceIndex]);
    if (price) return { price, row };
  }

  throw new Error(`The quotation was added to "${DATA_ENTRY_TAB}", but "${PRICE_OUTPUT_TAB}" hasn't calculated a customer price for it yet. Try again in a moment.`);
}

// The quotation's whole computed row from 'boq automation', labelled with
// the sheet's own header row (so added columns show with their real names).
export async function getFullBoqRow({ key, quotation, formRow, formResponse = false }) {
  const { sheets, spreadsheetId } = sheetsAndId();
  const { headers } = await readBoqLayout(sheets, spreadsheetId);
  const located = await locateBoqRow(sheets, spreadsheetId, { key, quotation, formRow, formResponse });
  if (!located) return null;
  const { row } = located;

  const lastColumn = columnLetter(Math.max(headers.length, BOQ_ROW_HEADINGS.length) - 1);
  const res = await sheets.spreadsheets.values.get({ spreadsheetId, range: `'${PRICE_OUTPUT_TAB}'!A${row}:${lastColumn}${row}` });
  const values = res.data.values?.[0] || [];
  if (values.length === 0 || !stillSameRow(values, located, key, quotation)) return null;

  const width = Math.max(headers.length, BOQ_ROW_HEADINGS.length);
  const rows = [];
  for (let index = 0; index < width; index += 1) {
    const heading = String(headers[index] ?? "").trim() || BOQ_ROW_HEADINGS[index] || "";
    if (!heading && (values[index] === undefined || values[index] === "")) continue;
    rows.push({ heading: heading || `Column ${columnLetter(index)}`, value: values[index] ?? "" });
  }
  return { row, rows };
}

// Writes one converted project (or, via appendOnboardedCustomerRow below,
// one directly-onboarded AMC customer) to the existing ongoing-projects tab.
// The tab is resolved by its stable gid, while the row number is persisted by
// the caller so a retry cannot append the same project twice.
export async function appendOngoingProjectRow(project, quotation) {
  const sheets = getSheetsClient();
  const spreadsheetId = process.env.GOOGLE_ONGOING_PROJECT_SHEET_ID || DEFAULT_ONGOING_PROJECT_SHEET_ID;
  const tabTitle = await getOngoingProjectsTabTitle();

  // values.append's own "find the table, then append below it" heuristic
  // has silently misaligned rows on this sheet before — it detected a
  // table starting at column E instead of A (probably thrown off by a
  // stray value further right somewhere below), so every field landed one
  // column group to the right of where it should. Finding the real next
  // empty row ourselves off column A (always populated with the SNO) and
  // writing with an explicit, anchored A:F range sidesteps that heuristic
  // entirely instead of trusting append() to guess correctly.
  const colA = await sheets.spreadsheets.values.get({ spreadsheetId, range: `'${tabTitle}'!A:A` });
  const nextRow = (colA.data.values?.length || 0) + 1;

  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `'${tabTitle}'!A${nextRow}:F${nextRow}`,
    valueInputOption: "USER_ENTERED",
    requestBody: {
      values: [[
        quotation.serialNo || quotation.quotationNo, // SNO
        quotation.customerName, // CUSTOMER NAME
        quotation.address || "", // ADDRESS
        "", // CITY
        quotation.mobileNo, // MOBILE NO
        project.status === "ONGOING" ? "ON GOING" : project.status, // CUSTOMER STATUS
      ]],
    },
  });
  return nextRow;
}

// Mirrors an edited project's customer details back onto its own row in the
// ONGOING tab (B:E — name/address/city/mobile; column A's SNO and column
// F's status are left alone) so the sheet doesn't drift from what admin
// just corrected in the app. Best-effort by design — callers already treat
// a Sheets failure as non-fatal, same as every other sheet sync here.
export async function updateOngoingSheetRow(rowNumber, { customerName, address, city, mobileNo }) {
  if (!rowNumber) return;
  const sheets = getSheetsClient();
  const spreadsheetId = process.env.GOOGLE_ONGOING_PROJECT_SHEET_ID || DEFAULT_ONGOING_PROJECT_SHEET_ID;
  const tabTitle = await getOngoingProjectsTabTitle();
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `'${tabTitle}'!B${rowNumber}:E${rowNumber}`,
    valueInputOption: "USER_ENTERED",
    requestBody: {
      values: [[customerName || "", address || "", city || "", mobileNo || ""]],
    },
  });
}

function amountFromPayment(payment, label) {
  const match = String(payment || "").match(new RegExp(`${label}\\s*:\\s*([0-9,.]+)`, "i"));
  return match ? Number(match[1].replace(/,/g, "")) : 0;
}

function columnIndex(headers, names, fallback = -1) {
  const normalized = headers.map((header) => String(header || "").toLowerCase().replace(/[^a-z0-9]/g, ""));
  const index = normalized.findIndex((header) => names.includes(header));
  return index >= 0 ? index : fallback;
}

// Reads the existing ONGOING tab once per minute and presents its legacy
// customer rows in the same shape as database-backed projects.
export async function listOngoingProjectsFromSheet({ search = "" } = {}) {
  const now = Date.now();
  if (!ongoingProjectsCache || now - ongoingProjectsCache.loadedAt > ONGOING_PROJECT_CACHE_MS) {
    const sheets = getSheetsClient();
    const spreadsheetId = process.env.GOOGLE_ONGOING_PROJECT_SHEET_ID || DEFAULT_ONGOING_PROJECT_SHEET_ID;
    const tabTitle = await getOngoingProjectsTabTitle();
    const result = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `'${tabTitle}'!A:Z`,
      majorDimension: "ROWS",
    });
    const values = result.data.values || [];
    const headers = values[0] || [];
    const customerNameIndex = columnIndex(headers, ["customername", "coustmername"], 1);
    const addressIndex = columnIndex(headers, ["address"], 2);
    const cityIndex = columnIndex(headers, ["city"], 3);
    const mobileIndex = columnIndex(headers, ["mobileno", "mobile"], 4);
    const statusIndex = columnIndex(headers, ["customerstatus", "status"], 5);
    const paymentIndex = columnIndex(headers, ["payment"], 23);
    const idIndex = columnIndex(headers, ["sno", "customerid", "coustmerid"], 0);
    ongoingProjectsCache = {
      loadedAt: now,
      rows: values.slice(1).map((row, index) => {
        const payment = row[paymentIndex] || "";
        return {
          id: `sheet-ongoing-${index + 2}`,
          quotationId: null,
          customerId: row[idIndex] || null,
          quotationNo: row[idIndex] || "",
          customerName: row[customerNameIndex] || "Unnamed customer",
          mobileNo: row[mobileIndex] || "",
          address: row[addressIndex] || "",
          city: row[cityIndex] || "",
          agreedAmount: amountFromPayment(payment, "Agreed"),
          advanceAmount: amountFromPayment(payment, "Advance"),
          balanceAmount: amountFromPayment(payment, "Balance"),
          status: row[statusIndex] || "ONGOING",
          // The ONGOING tab has no date/timestamp column at all — column A
          // is the customer's SNO/ID, not a date. It was previously read
          // as onboardedAt directly, so every legacy row showed its ID
          // number rendered as a bogus date (e.g. customer "161" showing
          // as some date in 1970). None of these legacy rows have a real
          // onboarding date to show, so this stays null — the UI already
          // renders that as "—" rather than a wrong date.
          onboardedAt: null,
          googleSheetRow: index + 2,
          source: "google_sheet",
        };
      }).filter((row) => row.customerName !== "Unnamed customer" || row.customerId),
    };
  }

  const term = String(search).trim().toLowerCase();
  if (!term) return ongoingProjectsCache.rows;
  return ongoingProjectsCache.rows.filter((row) => [row.customerName, row.mobileNo, row.quotationNo, row.address].some((value) => String(value || "").toLowerCase().includes(term)));
}
