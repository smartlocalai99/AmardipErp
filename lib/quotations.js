import { query, withTransaction } from "./db.js";
import { canViewQuotation, isBoqAdmin } from "./quotationPermissions.js";
import { appendBoqRow, appendBoqRows, pollBoqPrice, findFormRowsByKeys, readFormResponseRows, readOtherTabsErpRows } from "./googleSheets.js";
import { newRowKey, planSheetPresence, planErpSheetRows, findFormResponseRow, formRowPricesQuotation, restoreKeys } from "./boqSheetRows.js";
import { ensureAssigneeTables, setProjectAssignees, getProjectAssignees, getProjectAssigneesForMany } from "./assignees.js";
import { getProjectChecklistCompletions, getProjectChecklistCompletionsForMany, getProjectWorkSummary, getProjectWorkSummaryForMany } from "./projectChecklistStore.js";
import { formatCustomerDateDDMMYYYY } from "./customerDates.js";
import { buildCustomerCode, highestLiftNumber, istYearDigits } from "./customerCode.js";

export const QUOTATION_STATUSES = ["DRAFT", "BOQ_GENERATED", "CALCULATED", "SENT", "ACCEPTED", "REJECTED", "CONVERTED_TO_CUSTOMER", "CONVERTED_TO_PROJECT"];
export const FLOOR_OPTIONS = ["G+1", "G+2", "G+3", "G+4", "G+5"];
export const PASSENGER_OPTIONS = [6, 8, 10, 13, 18];
export const DOOR_TYPE_OPTIONS = [
  "MS FRAME COLLAPSIBLE GATE",
  "SS FRAME COLLAPSIBLE GATE",
  "MS SWING DOOR SMALL VISION",
  "SS SWING DOOR SMALL VISION",
  "MANUAL MS TELISCOPIC DOOR",
  "MANUAL SS TELISCOPIC DOOR",
  "MS CLAD AUTO DOOR",
  "SS CLAD AUTO DOOR",
  "SS HALF VISION GLASS AUTO DOOR",
  "SS FULL VISION GLASS AUTO DOOR",
  "MS HALF VISION GLASS AUTO DOOR",
  "MS FULL VISION GLASS AUTO DOOR",
];
export const CABIN_TYPE_OPTIONS = ["MS CABIN", "SS CABIN", "SS CABIN AUTO DOOR", "MS CABIN AUTO DOOR"];
export const MOTOR_TYPE_OPTIONS = ["GEARED MOTOR", "GEAR LESS MOTOR"];
export const HEAD_ROOM_OPTIONS = ["MACHINE ROOM", "MACHINE ROOM LESS"];
export const DOOR_OPENING_OPTIONS = ["600MM", "700MM", "800MM", "900MM", "1000MM", "1200MM"];

let quotationTablesReady = false;

function textOrNull(value) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text || null;
}

function requiredText(value, label) {
  const text = textOrNull(value);
  if (!text) throw new Error(`${label} is required.`);
  return text;
}

function requiredNumber(value, label) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new Error(`${label} is required.`);
  return number;
}

function pickOption(value, options, label) {
  const text = requiredText(value, label).toUpperCase();
  if (!options.includes(text)) throw new Error(`Invalid ${label}.`);
  return text;
}

function money(value, fallback = 0) {
  const number = Number(value ?? fallback);
  if (!Number.isFinite(number)) return fallback;
  return Math.round(number * 100) / 100;
}

function numberOrNull(value) {
  return value === null || value === undefined ? null : Number(value);
}

export function buildQuotationNo({ yearMonth, sequence }) {
  return `QTN-${yearMonth}-${String(sequence).padStart(4, "0")}`;
}

export function normalizeQuotationInput(input = {}) {
  return {
    serialNo: textOrNull(input.serialNo ?? input.serial_no),
    customerName: requiredText(input.customerName ?? input.customer_name ?? input.name, "Name"),
    address: textOrNull(input.address),
    mobileNo: requiredText(input.mobileNo ?? input.mobile_no, "Mobile No"),
    wellWidth: requiredNumber(input.wallWidth ?? input.wall_width ?? input.wellWidth ?? input.well_width, "Wall Width"),
    wellDepth: requiredNumber(input.wallDepth ?? input.wall_depth ?? input.wellDepth ?? input.well_depth, "Wall Depth"),
    noOfFloors: pickOption(input.noOfFloors ?? input.no_of_floors, FLOOR_OPTIONS, "No. of Floors"),
    noOfPassenger: Number(pickOption(input.noOfPassenger ?? input.no_of_passenger, PASSENGER_OPTIONS.map(String), "No. of Passenger")),
    doorType: pickOption(input.doorType ?? input.door_type, DOOR_TYPE_OPTIONS, "Door Type"),
    cabinType: pickOption(input.cabinType ?? input.cabin_type, CABIN_TYPE_OPTIONS, "Cabin Type"),
    motorType: pickOption(input.motorType ?? input.motor_type, MOTOR_TYPE_OPTIONS, "Motor Type"),
    headRoom: pickOption(input.headRoom ?? input.head_room, HEAD_ROOM_OPTIONS, "Head Room"),
    doorOpening: pickOption(input.doorOpening ?? input.door_opening, DOOR_OPENING_OPTIONS, "Door Opening"),
  };
}

export function validateQuotationInput(input) {
  return normalizeQuotationInput(input);
}

export function validateProjectAmounts(input = {}) {
  const agreedAmount = requiredNumber(input.agreedAmount ?? input.agreed_amount, "Agreed amount");
  // Advance is optional — a project can be onboarded with nothing paid up
  // front yet, unlike agreed amount which always has to be a real figure.
  const rawAdvance = input.advanceAmount ?? input.advance_amount;
  const advanceAmount = rawAdvance === undefined || rawAdvance === null || rawAdvance === "" ? 0 : Number(rawAdvance);
  if (!Number.isFinite(advanceAmount) || advanceAmount < 0) throw new Error("Advance amount must be zero or greater.");
  if (advanceAmount > agreedAmount) throw new Error("Advance amount cannot be greater than agreed amount.");
  return { agreedAmount: money(agreedAmount), advanceAmount: money(advanceAmount), balanceAmount: money(agreedAmount - advanceAmount) };
}

export function calculateQuotationCost(input = {}) {
  // TODO: Replace these v1 editable defaults with exact BOQ Excel rate mapping after client confirms formulas.
  const commonMaterial = money(input.commonMaterial ?? input.common_material);
  const doorMaterial = money(input.doorMaterial ?? input.door_material);
  const cabinMaterial = money(input.cabinMaterial ?? input.cabin_material);
  const motorMaterial = money(input.motorMaterial ?? input.motor_material);
  const ropeCost = money(input.ropeCost ?? input.rope_cost);
  const railCost = money(input.railCost ?? input.rail_cost);
  const additionalLfCost = money(input.additionalLfCost ?? input.additional_lf_cost);
  const labourTransport = money(input.labourTransport ?? input.labour_transport, 75000);
  const taxPercent = money(input.taxPercent ?? input.tax_percent, 18);
  const marginPercent = money(input.marginPercent ?? input.margin_percent, 15);
  const discountAmount = money(input.discountAmount ?? input.discount_amount, 0);
  const totalMaterialCost = money(commonMaterial + doorMaterial + cabinMaterial + motorMaterial + ropeCost + railCost + additionalLfCost);
  const taxAmount = money((totalMaterialCost * taxPercent) / 100);
  const projectCost = money(totalMaterialCost + labourTransport + taxAmount);
  const marginAmount = money((projectCost * marginPercent) / 100);
  const customerPrice = money(projectCost + marginAmount);
  const finalPrice = money(customerPrice - discountAmount);

  return {
    commonMaterial,
    doorMaterial,
    cabinMaterial,
    motorMaterial,
    ropeCost,
    railCost,
    additionalLfCost,
    totalMaterialCost,
    labourTransport,
    taxPercent,
    taxAmount,
    projectCost,
    marginPercent,
    marginAmount,
    discountAmount,
    customerPrice,
    finalPrice,
  };
}

export async function ensureQuotationTables() {
  if (quotationTablesReady) return;
  await query(`
    CREATE EXTENSION IF NOT EXISTS pgcrypto;

    CREATE TABLE IF NOT EXISTS quotation_requests (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      quotation_no TEXT UNIQUE NOT NULL,
      serial_no TEXT,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      customer_name TEXT NOT NULL,
      address TEXT,
      mobile_no TEXT NOT NULL,
      well_width NUMERIC NOT NULL,
      well_depth NUMERIC NOT NULL,
      no_of_floors TEXT NOT NULL,
      no_of_passenger INTEGER NOT NULL,
      door_type TEXT NOT NULL,
      cabin_type TEXT NOT NULL,
      motor_type TEXT NOT NULL,
      head_room TEXT NOT NULL,
      door_opening TEXT NOT NULL,
      created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_by_username TEXT,
      generated_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      generated_by_username TEXT,
      generated_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS quotation_cost_breakdowns (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      quotation_id UUID NOT NULL REFERENCES quotation_requests(id) ON DELETE CASCADE,
      common_material NUMERIC DEFAULT 0,
      door_material NUMERIC DEFAULT 0,
      cabin_material NUMERIC DEFAULT 0,
      motor_material NUMERIC DEFAULT 0,
      rope_cost NUMERIC DEFAULT 0,
      rail_cost NUMERIC DEFAULT 0,
      additional_lf_cost NUMERIC DEFAULT 0,
      total_material_cost NUMERIC DEFAULT 0,
      labour_transport NUMERIC DEFAULT 0,
      tax_percent NUMERIC DEFAULT 18,
      tax_amount NUMERIC DEFAULT 0,
      project_cost NUMERIC DEFAULT 0,
      margin_percent NUMERIC DEFAULT 15,
      margin_amount NUMERIC DEFAULT 0,
      discount_amount NUMERIC DEFAULT 0,
      customer_price NUMERIC DEFAULT 0,
      final_price NUMERIC DEFAULT 0,
      calculation_snapshot JSONB,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(quotation_id)
    );

    CREATE INDEX IF NOT EXISTS idx_quotation_requests_status ON quotation_requests(status);
    CREATE INDEX IF NOT EXISTS idx_quotation_requests_created_at ON quotation_requests(created_at);
    -- UNIQUE(quotation_id) already provides its lookup index.

    ALTER TABLE quotation_requests ADD COLUMN IF NOT EXISTS converted_customer_id UUID;
    ALTER TABLE quotation_requests ADD COLUMN IF NOT EXISTS pending_sheet_row INTEGER;
    -- The exact text the ERP wrote in the quotation's 'Form Responses 1'
    -- Timestamp cell — how its row is found, since the linked Google Form
    -- pushes rows down and row numbers change (see lib/boqSheetRows.js).
    ALTER TABLE quotation_requests ADD COLUMN IF NOT EXISTS sheet_row_key TEXT;
    ALTER TABLE quotation_requests ADD COLUMN IF NOT EXISTS converted_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
    ALTER TABLE quotation_requests ADD COLUMN IF NOT EXISTS converted_by_username TEXT;

    CREATE TABLE IF NOT EXISTS quotation_projects (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      quotation_id UUID NOT NULL UNIQUE REFERENCES quotation_requests(id) ON DELETE CASCADE,
      customer_id UUID NOT NULL REFERENCES elevator_service_customers(id) ON DELETE RESTRICT,
      agreed_amount NUMERIC(12,2) NOT NULL CHECK (agreed_amount > 0),
      advance_amount NUMERIC(12,2) NOT NULL CHECK (advance_amount >= 0 AND advance_amount <= agreed_amount),
      balance_amount NUMERIC(12,2) NOT NULL CHECK (balance_amount >= 0),
      status TEXT NOT NULL DEFAULT 'ONGOING',
      google_sheet_row INTEGER,
      onboarded_at TIMESTAMPTZ DEFAULT NOW(),
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_quotation_projects_status ON quotation_projects(status);
    ALTER TABLE quotation_projects ADD COLUMN IF NOT EXISTS google_sheet_row INTEGER;
    ALTER TABLE quotation_projects ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;
    ALTER TABLE quotation_projects ADD COLUMN IF NOT EXISTS started_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
    ALTER TABLE quotation_projects ADD COLUMN IF NOT EXISTS started_by_username TEXT;
    -- Legacy "ONGOING" sheet rows predate the quotation-onboarding flow —
    -- adopting one into a real, manageable project record has no
    -- originating quotation to point at.
    ALTER TABLE quotation_projects ALTER COLUMN quotation_id DROP NOT NULL;
  `);
  quotationTablesReady = true;
}

export async function getQuotationStatus(id) {
  await ensureQuotationTables();
  const result = await query("SELECT status FROM quotation_requests WHERE id = $1 LIMIT 1", [id]);
  return result.rows[0]?.status || null;
}

export async function generateQuotationNo(now = new Date()) {
  await ensureQuotationTables();
  const yearMonth = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}`;
  const result = await query(
    "SELECT quotation_no FROM quotation_requests WHERE quotation_no LIKE $1 ORDER BY quotation_no DESC LIMIT 1",
    [`QTN-${yearMonth}-%`]
  );
  const last = result.rows[0]?.quotation_no;
  return buildQuotationNo({ yearMonth, sequence: last ? Number(last.split("-").pop()) + 1 : 1 });
}

function normalizeQuotationRow(row = {}) {
  if (!row) return null;
  return {
    id: row.id,
    quotationNo: row.quotation_no,
    serialNo: row.serial_no,
    status: row.status,
    customerName: row.customer_name,
    address: row.address,
    mobileNo: row.mobile_no,
    wellWidth: Number(row.well_width),
    wellDepth: Number(row.well_depth),
    noOfFloors: row.no_of_floors,
    noOfPassenger: row.no_of_passenger,
    doorType: row.door_type,
    cabinType: row.cabin_type,
    motorType: row.motor_type,
    headRoom: row.head_room,
    doorOpening: row.door_opening,
    commonMaterial: numberOrNull(row.common_material),
    doorMaterial: numberOrNull(row.door_material),
    cabinMaterial: numberOrNull(row.cabin_material),
    motorMaterial: numberOrNull(row.motor_material),
    ropeCost: numberOrNull(row.rope_cost),
    railCost: numberOrNull(row.rail_cost),
    additionalLfCost: numberOrNull(row.additional_lf_cost),
    labourTransport: numberOrNull(row.labour_transport),
    taxPercent: numberOrNull(row.tax_percent),
    marginPercent: numberOrNull(row.margin_percent),
    discountAmount: numberOrNull(row.discount_amount),
    finalPrice: numberOrNull(row.final_price),
    customerPrice: numberOrNull(row.customer_price),
    sheetRow: row.calculation_snapshot?.sheetRow ?? null,
    convertedCustomerId: row.converted_customer_id ?? null,
    projectId: row.project_id ?? null,
    agreedAmount: numberOrNull(row.agreed_amount),
    advanceAmount: numberOrNull(row.advance_amount),
    balanceAmount: numberOrNull(row.balance_amount),
    projectStatus: row.project_status ?? null,
    onboardedAt: row.onboarded_at ?? null,
    createdByUsername: row.created_by_username,
    generatedByUsername: row.generated_by_username,
    convertedByUsername: row.converted_by_username,
    generatedAt: row.generated_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function saveQuotation({ actor, input }) {
  await ensureQuotationTables();
  const q = normalizeQuotationInput(input);
  const quotationNo = await generateQuotationNo();
  const result = await query(
    `
    INSERT INTO quotation_requests (
      quotation_no, serial_no, customer_name, address, mobile_no, well_width, well_depth,
      no_of_floors, no_of_passenger, door_type, cabin_type, motor_type, head_room, door_opening,
      created_by_user_id, created_by_username
    )
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
    RETURNING *
    `,
    [quotationNo, q.serialNo, q.customerName, q.address, q.mobileNo, q.wellWidth, q.wellDepth, q.noOfFloors, q.noOfPassenger, q.doorType, q.cabinType, q.motorType, q.headRoom, q.doorOpening, actor?.id || null, actor?.username || actor?.name || null]
  );
  return normalizeQuotationRow(result.rows[0]);
}

// A quotation row from the database in the shape lib/boqSheetRows.js uses.
function sheetQuotation(row) {
  const quotation = normalizeQuotationRow(row);
  const snapshotRow = row.snapshot_row === undefined || row.snapshot_row === null ? null : Number(row.snapshot_row);
  return {
    ...quotation,
    key: row.sheet_row_key || null,
    storedRow: row.pending_sheet_row ?? snapshotRow,
    createdAt: row.created_at,
  };
}

// The quotation's row in 'Form Responses 1': the one it already has (found
// by its row key, or — for a row written before row keys existed — by its
// details; or, for a quotation imported from the client's form, that form
// response itself), or else a new row. The new row's key is claimed in the
// database before anything is written, so two requests for the same
// quotation can't both add a row.
async function ensureQuotationSheetRow(quotationRow, quotation) {
  const oldKey = quotationRow.sheet_row_key || null;
  if (oldKey) {
    const found = (await findFormRowsByKeys([oldKey])).get(oldKey);
    if (found) return { key: oldKey, formRow: found };
    // Claimed moments ago but not in the sheet yet: another request is still
    // writing this row. Adding a second one would duplicate it.
    if (Date.now() - new Date(quotationRow.updated_at).getTime() < 20000) {
      throw new Error("This quotation is already being added to the sheet. Try again in a moment.");
    }
  } else {
    const legacy = sheetQuotation(quotationRow);
    if (legacy.storedRow) {
      const formRows = await readFormResponseRows();
      // pending_sheet_row: a row written before row keys existed. A spec edit
      // clears it (that row is stale then), so only then look for it.
      if (quotationRow.pending_sheet_row) {
        const linked = planSheetPresence([legacy], formRows).linked[0];
        if (linked) {
          await saveSheetRows([linked], { claimedKeysOnly: false });
          return { key: linked.key, formRow: linked.row };
        }
      }
      // The same quote, priced the same way, is one of the client's own form
      // responses (where an imported quotation lives): price it from that
      // row rather than adding a copy.
      const formRow = findFormResponseRow(legacy, formRows);
      if (formRow && formRowPricesQuotation(formRows[formRow - 1], legacy)) return { key: null, formRow, formResponse: true };
    }
  }

  const key = newRowKey();
  const claimed = await query(
    `UPDATE quotation_requests SET sheet_row_key = $1, pending_sheet_row = NULL, updated_at = NOW()
      WHERE id = $2 AND sheet_row_key IS NOT DISTINCT FROM $3::text
      RETURNING id`,
    [key, quotationRow.id, oldKey]
  );
  if (!claimed.rowCount) throw new Error("This quotation is already being added to the sheet. Try again in a moment.");
  const formRow = await appendBoqRow(quotation, key);
  await query("UPDATE quotation_requests SET pending_sheet_row = $1 WHERE id = $2 AND sheet_row_key = $3", [formRow, quotationRow.id, key]);
  return { key, formRow };
}

// Prices a quotation using the client's real "boq automation" Google Sheet
// (its formulas are the actual business pricing logic) instead of the old
// in-app v1 placeholder cost-category formula.
export async function generateBoqForQuotation({ quotationId, actor }) {
  await ensureQuotationTables();
  // Sheet writes + price polling must finish inside the 15s function limit.
  const deadline = Date.now() + 12500;

  const existing = await query(
    `SELECT q.*, (c.calculation_snapshot->>'sheetRow') AS snapshot_row
       FROM quotation_requests q
       LEFT JOIN quotation_cost_breakdowns c ON c.quotation_id = q.id
      WHERE q.id = $1
      LIMIT 1`,
    [quotationId]
  );
  const quotationRow = existing.rows[0];
  if (!quotationRow) throw new Error("Quotation not found.");
  const quotation = normalizeQuotationRow(quotationRow);

  // A retry after a timed-out price poll finds the row already written (by
  // its key) and polls it again instead of adding a duplicate row.
  const { key, formRow, formResponse } = await ensureQuotationSheetRow(quotationRow, quotation);
  const { price, row } = await pollBoqPrice({ key, quotation, formRow, formResponse, deadline });
  const snapshot = { source: "google_sheets", sheetTab: "boq automation", sheetRow: row, sheetRowKey: key, price };

  await query(
    `
    INSERT INTO quotation_cost_breakdowns (
      quotation_id, customer_price, final_price, calculation_snapshot
    )
    VALUES ($1,$2,$3,$4::jsonb)
    ON CONFLICT (quotation_id) DO UPDATE SET
      customer_price=EXCLUDED.customer_price,
      final_price=EXCLUDED.final_price,
      calculation_snapshot=EXCLUDED.calculation_snapshot,
      updated_at=NOW()
    `,
    [quotationId, price, price, JSON.stringify(snapshot)]
  );
  const result = await query(
    `
    UPDATE quotation_requests
    SET status='BOQ_GENERATED', generated_by_user_id=$1, generated_by_username=$2, generated_at=NOW(), updated_at=NOW()
    WHERE id=$3
    RETURNING *
    `,
    [actor?.id || null, actor?.username || actor?.name || null, quotationId]
  );
  if (!result.rows[0]) throw new Error("Quotation not found.");
  return {
    quotation: normalizeQuotationRow({ ...result.rows[0], final_price: price, customer_price: price }),
    costBreakdown: { finalPrice: price, customerPrice: price, sheetRow: row },
  };
}

// Where a quotation's row is now, for "Open BOQ":
//   { key, formRow, quotation }  — found
//   { key: null, formRow, formResponse: true, quotation } — imported from the
//                                  form: its row is the client's form response
//   { missing: true, quotation } — it was written before but isn't in the tab
//   { notWritten: true, quotation } — it never got a price from the sheet
// A row written before row keys existed is adopted (its key saved) when found.
export async function locateQuotationSheetRow(quotationId) {
  await ensureQuotationTables();
  const result = await query(
    `SELECT q.*, (c.calculation_snapshot->>'sheetRow') AS snapshot_row
       FROM quotation_requests q
       LEFT JOIN quotation_cost_breakdowns c ON c.quotation_id = q.id
      WHERE q.id = $1
      LIMIT 1`,
    [quotationId]
  );
  const row = result.rows[0];
  if (!row) return null;
  const quotation = sheetQuotation(row);
  if (row.sheet_row_key) {
    const found = (await findFormRowsByKeys([row.sheet_row_key])).get(row.sheet_row_key);
    if (found) return { key: row.sheet_row_key, formRow: found, quotation };
  } else if (!quotation.storedRow) {
    return { notWritten: true, quotation };
  }
  const formRows = await readFormResponseRows();
  const plan = planSheetPresence([quotation], formRows);
  const linked = plan.linked[0];
  if (linked) {
    await saveSheetRows([linked], { claimedKeysOnly: false });
    return { key: linked.key, formRow: linked.row, quotation };
  }
  // A quotation imported from the client's form responses was never an ERP
  // row: its row is the matching form response itself (nothing is saved).
  const formRow = findFormResponseRow(quotation, formRows);
  if (formRow) return { key: null, formRow, formResponse: true, quotation };
  return { missing: true, quotation };
}

// The ERP's quotation feature went live in June 2026; older quotations in
// the database were imported from the client's form responses and were
// never written to the sheet by the ERP.
const ERP_QUOTATIONS_SINCE = "2026-06-01T00:00:00Z";

// Quotations the ERP may have written to the sheet at some point.
async function loadSheetQuotations() {
  const result = await query(
    `SELECT q.id, q.quotation_no, q.status, q.customer_name, q.address, q.mobile_no, q.well_width, q.well_depth,
            q.no_of_floors, q.no_of_passenger, q.door_type, q.cabin_type, q.motor_type, q.head_room, q.door_opening,
            q.created_at, q.sheet_row_key, q.pending_sheet_row, (c.calculation_snapshot->>'sheetRow') AS snapshot_row
       FROM quotation_requests q
       LEFT JOIN quotation_cost_breakdowns c ON c.quotation_id = q.id
      WHERE (q.sheet_row_key IS NOT NULL OR q.pending_sheet_row IS NOT NULL OR c.calculation_snapshot ? 'sheetRow')
        AND (q.sheet_row_key IS NOT NULL OR q.created_at >= $1::timestamptz)
      ORDER BY q.created_at, q.id`,
    [ERP_QUOTATIONS_SINCE]
  );
  return result.rows.map(sheetQuotation);
}

// Which ERP quotations are in 'Form Responses 1' and which aren't (e.g. a
// later quotation overwrote them, or they stayed in an old responses tab
// when the form was re-linked). Only quotations the ERP itself wrote count —
// never ones imported from the form. Read-only.
export async function planBoqSheetRestore() {
  await ensureQuotationTables();
  const quotations = await loadSheetQuotations();
  if (!quotations.length) return { present: [], linked: [], missing: [], inForm: [], notFromApp: [] };
  const [formRows, otherErpRows] = await Promise.all([readFormResponseRows(), readOtherTabsErpRows()]);
  return planErpSheetRows(quotations, formRows, otherErpRows);
}

// Records where quotations' rows are. claimedKeysOnly: rows this request
// just wrote under a key it claimed; otherwise rows found in the sheet,
// saved only if the quotation's key hasn't changed meanwhile.
async function saveSheetRows(rows, { claimedKeysOnly }) {
  if (!rows.length) return;
  await query(
    `UPDATE quotation_requests q
        SET sheet_row_key = m.row_key, pending_sheet_row = m.row_number, updated_at = NOW()
       FROM unnest($1::uuid[], $2::text[], $3::int[], $4::text[]) AS m(id, row_key, row_number, previous_key)
      WHERE q.id = m.id AND ${claimedKeysOnly ? "q.sheet_row_key = m.row_key" : "q.sheet_row_key IS NOT DISTINCT FROM m.previous_key"}`,
    [rows.map((r) => r.id), rows.map((r) => r.key), rows.map((r) => r.row), rows.map((r) => r.previousKey ?? null)]
  );
}

// Puts missing ERP quotations back into 'Form Responses 1' — new rows at the
// end, with their original details and creation time — so the sheet's BOQ
// tabs show them again. Saved prices are not changed. Rows found by their
// details are only linked (nothing written to the sheet).
// onlyIds: restore just these (the ones the admin left ticked); default all.
export async function restoreMissingBoqRows({ onlyIds = null } = {}) {
  const plan = await planBoqSheetRestore();
  await saveSheetRows(plan.linked, { claimedKeysOnly: false });
  if (Array.isArray(onlyIds)) {
    const wanted = new Set(onlyIds.map(String));
    plan.missing = plan.missing.filter((quotation) => wanted.has(String(quotation.id)));
  }
  if (!plan.missing.length) return { restored: [], linked: plan.linked.length };

  // Claim keys first; a quotation another request is already handling is skipped.
  const keys = restoreKeys(plan.missing, [...plan.present.map((p) => p.key), ...plan.linked.map((l) => l.key)]);
  const claimed = await query(
    `UPDATE quotation_requests q
        SET sheet_row_key = m.new_key, pending_sheet_row = NULL, updated_at = NOW()
       FROM unnest($1::uuid[], $2::text[], $3::text[]) AS m(id, new_key, old_key)
      WHERE q.id = m.id AND q.sheet_row_key IS NOT DISTINCT FROM m.old_key
      RETURNING q.id`,
    [plan.missing.map((q) => q.id), keys, plan.missing.map((q) => q.key)]
  );
  const claimedIds = new Set(claimed.rows.map((r) => r.id));
  const entries = plan.missing
    .map((quotation, i) => ({ quotation, key: keys[i] }))
    .filter((entry) => claimedIds.has(entry.quotation.id));

  const landed = await appendBoqRows(entries);
  await saveSheetRows(
    entries.filter((e) => landed.has(e.key)).map((e) => ({ id: e.quotation.id, key: e.key, row: landed.get(e.key) })),
    { claimedKeysOnly: true }
  );
  return {
    restored: entries.map((e) => ({ id: e.quotation.id, quotationNo: e.quotation.quotationNo, customerName: e.quotation.customerName, row: landed.get(e.key) || null })),
    linked: plan.linked.length,
  };
}

const CONVERTED_QUOTATION_STATUSES = new Set(["CONVERTED_TO_CUSTOMER", "CONVERTED_TO_PROJECT"]);

// Lets an existing quotation's own intake fields be corrected after the
// fact — there was previously no way to fix a typo or a wrong spec once a
// quotation moved past DRAFT. Blocked once it's been converted into a real
// customer/project record, since that record already copied these fields
// at conversion time and editing here wouldn't retroactively update it —
// edit the customer/project directly instead at that point.
export async function updateQuotationFields({ quotationId, input, actor }) {
  await ensureQuotationTables();
  const normalized = normalizeQuotationInput(input);

  const existing = await query("SELECT * FROM quotation_requests WHERE id = $1 LIMIT 1", [quotationId]);
  const before = existing.rows[0];
  if (!before) throw new Error("Quotation not found.");
  if (CONVERTED_QUOTATION_STATUSES.has(before.status)) {
    throw new Error("This quotation has already been converted to a customer/project — edit that record directly instead.");
  }

  // Anything that feeds the sheet's price formula needs a fresh price;
  // plain contact-detail fixes (name/address/mobile) don't.
  const specChanged =
    Number(normalized.wellWidth) !== Number(before.well_width) ||
    Number(normalized.wellDepth) !== Number(before.well_depth) ||
    normalized.noOfFloors !== before.no_of_floors ||
    Number(normalized.noOfPassenger) !== Number(before.no_of_passenger) ||
    normalized.doorType !== before.door_type ||
    normalized.cabinType !== before.cabin_type ||
    normalized.motorType !== before.motor_type ||
    normalized.headRoom !== before.head_room ||
    normalized.doorOpening !== before.door_opening;

  const result = await query(
    `
    UPDATE quotation_requests
    SET serial_no=$1, customer_name=$2, address=$3, mobile_no=$4,
        well_width=$5, well_depth=$6, no_of_floors=$7, no_of_passenger=$8,
        door_type=$9, cabin_type=$10, motor_type=$11, head_room=$12, door_opening=$13,
        -- generateBoqForQuotation reuses the quotation's existing sheet row
        -- (found by sheet_row_key) to avoid adding a duplicate on retry —
        -- but that row still has the OLD specs in "Form Responses 1". After
        -- a spec edit that would just re-read the stale row's price, so the
        -- row key is cleared here and the next generateBoqForQuotation adds
        -- a brand-new row for the new specs.
        pending_sheet_row = CASE WHEN $15::boolean THEN NULL ELSE pending_sheet_row END,
        sheet_row_key = CASE WHEN $15::boolean THEN NULL ELSE sheet_row_key END,
        updated_at=NOW()
    WHERE id=$14
    RETURNING *
    `,
    [
      normalized.serialNo, normalized.customerName, normalized.address, normalized.mobileNo,
      normalized.wellWidth, normalized.wellDepth, normalized.noOfFloors, normalized.noOfPassenger,
      normalized.doorType, normalized.cabinType, normalized.motorType, normalized.headRoom, normalized.doorOpening,
      quotationId, specChanged,
    ]
  );
  return { quotation: normalizeQuotationRow(result.rows[0]), specChanged };
}

export async function getQuotationById({ id, actor }) {
  await ensureQuotationTables();
  const hasPermission = await isBoqAdmin(actor);
  const result = await query(
    `
    SELECT q.*, c.common_material, c.door_material, c.cabin_material, c.motor_material,
           c.rope_cost, c.rail_cost, c.additional_lf_cost, c.labour_transport,
              c.tax_percent, c.margin_percent, c.discount_amount, c.final_price, c.customer_price,
              p.id AS project_id, p.agreed_amount, p.advance_amount, p.balance_amount,
              p.status AS project_status, p.onboarded_at,
           c.calculation_snapshot
    FROM quotation_requests q
    LEFT JOIN quotation_cost_breakdowns c ON c.quotation_id = q.id
            LEFT JOIN quotation_projects p ON p.quotation_id = q.id
    WHERE q.id = $1
    LIMIT 1
    `,
    [id]
  );
  const quotation = normalizeQuotationRow(result.rows[0]);
  if (!quotation) return null;
  if (!canViewQuotation(actor, quotation.status, hasPermission)) throw new Error("Unauthorized.");
  return quotation;
}

export async function listQuotations({ actor, page = 1, pageSize = 25, search = "", status = "" }) {
  await ensureQuotationTables();
  const hasPermission = await isBoqAdmin(actor);
  const clauses = [];
  const params = [];
  const add = (value) => {
    params.push(value);
    return `$${params.length}`;
  };
  if (actor.role === "front_office") clauses.push("q.status <> 'DRAFT'");
  if (status) clauses.push(`q.status = ${add(status)}`);
  if (search) {
    const term = `%${search}%`;
    clauses.push(`(q.quotation_no ILIKE ${add(term)} OR q.customer_name ILIKE ${add(term)} OR q.mobile_no ILIKE ${add(term)})`);
  }
  if (!["superadmin", "front_office"].includes(actor.role) && !hasPermission) throw new Error("Unauthorized.");
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const safePage = Math.max(1, Number(page) || 1);
  const safePageSize = Math.min(100, Math.max(1, Number(pageSize) || 25));
  const count = await query(`SELECT COUNT(*)::int AS total FROM quotation_requests q ${where}`, params);
  const rows = await query(
    `
    SELECT q.*, c.common_material, c.door_material, c.cabin_material, c.motor_material,
           c.rope_cost, c.rail_cost, c.additional_lf_cost, c.labour_transport,
              c.tax_percent, c.margin_percent, c.discount_amount, c.final_price, c.customer_price,
              p.id AS project_id, p.agreed_amount, p.advance_amount, p.balance_amount,
              p.status AS project_status, p.onboarded_at,
           c.calculation_snapshot
    FROM quotation_requests q
    LEFT JOIN quotation_cost_breakdowns c ON c.quotation_id = q.id
            LEFT JOIN quotation_projects p ON p.quotation_id = q.id
    ${where}
    ORDER BY q.created_at DESC
    LIMIT $${params.length + 1} OFFSET $${params.length + 2}
    `,
    [...params, safePageSize, (safePage - 1) * safePageSize]
  );
  return { rows: rows.rows.map(normalizeQuotationRow), total: count.rows[0]?.total || 0, page: safePage, pageSize: safePageSize, canGenerate: canGenerateBoqLocal(actor, hasPermission) };
}

function canGenerateBoqLocal(actor, hasPermission) {
  return actor?.role === "superadmin" || (["admin", "manager"].includes(actor?.role) && hasPermission);
}

export async function updateQuotationStatus({ id, status }) {
  await ensureQuotationTables();
  if (!QUOTATION_STATUSES.includes(status)) throw new Error("Invalid quotation status.");
  const result = await query("UPDATE quotation_requests SET status=$1, updated_at=NOW() WHERE id=$2 RETURNING *", [status, id]);
  if (!result.rows[0]) throw new Error("Quotation not found.");
  return normalizeQuotationRow(result.rows[0]);
}

// Formats using local calendar getters, not toISOString(), which would shift
// the date backward for timezones ahead of UTC (e.g. IST) when local midnight
// converts to the previous UTC day.
function isoDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// Converts an accepted quotation into a real onboarded customer record with a
// default 1-year AMC starting today, and marks the quotation CONVERTED_TO_CUSTOMER.
// Customer IDs follow the client's sheet format (lib/customerCode.js), e.g.
// 2620AG2. The lift number continues after the highest one used that year
// in either the database or CUSTOMER_LIST (sheetCodes, read by the caller
// before the transaction). Must run inside withTransaction: the advisory
// lock makes two onboardings at once take consecutive numbers.
async function nextCustomerCode(quotation, sheetCodes = [], at = new Date()) {
  await query("SELECT pg_advisory_xact_lock(hashtext('amardip_customer_code'))");
  const year = istYearDigits(at);
  const existing = await query("SELECT customer_code FROM elevator_service_customers WHERE customer_code LIKE $1", [`${year}%`]);
  const liftNo = Math.max(
    highestLiftNumber(existing.rows.map((row) => row.customer_code), year),
    highestLiftNumber(sheetCodes, year)
  ) + 1;
  return buildCustomerCode({ year, liftNo, doorType: quotation.door_type, motorType: quotation.motor_type, noOfFloors: quotation.no_of_floors });
}

// Customers onboarded before the ID format was applied got the quotation
// number as their ID (QTN-YYYYMM-NNNN). Plans their proper IDs: the year
// comes from the quotation number (when the project started), and lift
// numbers continue after the highest used that year in the database or
// sheet, in onboarding order. Read-only.
export async function planLegacyCustomerCodeRenames(sheetCodes = []) {
  await ensureQuotationTables();
  const legacy = await query(
    `SELECT c.id, c.customer_code, c.customer_name, q.door_type, q.motor_type, q.no_of_floors,
            COALESCE(p.onboarded_at, q.updated_at) AS onboarded_at
       FROM elevator_service_customers c
       JOIN quotation_requests q ON q.quotation_no = c.customer_code
       LEFT JOIN quotation_projects p ON p.customer_id = c.id
      WHERE c.customer_code LIKE 'QTN-%'
      ORDER BY substring(c.customer_code FROM 5 FOR 6), onboarded_at NULLS LAST, c.customer_code`
  );
  if (!legacy.rows.length) return [];
  const existing = await query("SELECT customer_code FROM elevator_service_customers WHERE customer_code ~ '^[0-9]{3}'");
  const known = [...existing.rows.map((row) => row.customer_code), ...sheetCodes];
  const nextByYear = new Map();
  return legacy.rows.map((row) => {
    const year = row.customer_code.slice(6, 8); // QTN-2026MM-…  -> "26"
    const liftNo = (nextByYear.get(year) ?? highestLiftNumber(known, year)) + 1;
    nextByYear.set(year, liftNo);
    return {
      customerId: row.id,
      customerName: row.customer_name,
      oldCode: row.customer_code,
      newCode: buildCustomerCode({ year, liftNo, doorType: row.door_type, motorType: row.motor_type, noOfFloors: row.no_of_floors }),
    };
  });
}

// Applies that plan in one transaction: the customer record plus the code
// copies on its breakdown tickets and service visits. The caller renames
// the CUSTOMER_LIST cells afterwards (outside the transaction).
export async function applyLegacyCustomerCodeRenames(sheetCodes = []) {
  return withTransaction(async () => {
    await query("SELECT pg_advisory_xact_lock(hashtext('amardip_customer_code'))");
    const plan = await planLegacyCustomerCodeRenames(sheetCodes);
    if (!plan.length) return plan;
    const oldCodes = plan.map((r) => r.oldCode);
    const newCodes = plan.map((r) => r.newCode);
    for (const table of ["elevator_service_customers", "complaints", "elevator_service_visits"]) {
      await query(
        `UPDATE ${table} t SET customer_code = m.new_code
           FROM unnest($1::text[], $2::text[]) AS m(old_code, new_code)
          WHERE t.customer_code = m.old_code`,
        [oldCodes, newCodes]
      );
    }
    return plan;
  });
}

export async function onboardQuotationAsCustomer({ quotationId, actor, sheetCodes = [] }) {
  await ensureQuotationTables();

  const existing = await query("SELECT * FROM quotation_requests WHERE id = $1 LIMIT 1", [quotationId]);
  const quotation = existing.rows[0];
  if (!quotation) throw new Error("Quotation not found.");
  if (quotation.status === "CONVERTED_TO_CUSTOMER") {
    throw new Error("This quotation has already been onboarded as a customer.");
  }

  const today = new Date();
  const startDate = isoDate(today);
  const endDate = isoDate(new Date(today.getFullYear() + 1, today.getMonth(), today.getDate() - 1));

  return withTransaction(async () => {
    const customerCode = await nextCustomerCode(quotation, sheetCodes, today);
    const customerResult = await query(
      `
      INSERT INTO elevator_service_customers (
        customer_code, customer_name, address, city, mobile_no,
        no_of_floors, no_of_passenger, door_type, cabin,
        customer_status, amc_starting_date, amc_ending_date, amc_warranty_due,
        remarks
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'AMC',$10,$11,$12,$13)
      RETURNING *
      `,
      [
        customerCode,
        quotation.customer_name,
        quotation.address,
        // Quotations only ever collect one free-text location field, and
        // staff use it to mean the city ("Kadapa") in practice — so it's
        // stored in both columns rather than leaving city permanently blank
        // for every onboarded customer.
        quotation.address,
        quotation.mobile_no,
        quotation.no_of_floors,
        String(quotation.no_of_passenger),
        quotation.door_type,
        quotation.cabin_type,
        startDate,
        endDate,
        endDate,
        `Onboarded from quotation ${quotation.quotation_no}. Default 1-year AMC applied on onboarding.`,
      ]
    );
    const customer = customerResult.rows[0];

    const updated = await query(
      `UPDATE quotation_requests SET status='CONVERTED_TO_CUSTOMER', converted_customer_id=$1, converted_by_user_id=$2, converted_by_username=$3, updated_at=NOW() WHERE id=$4 RETURNING *`,
      [customer.id, actor?.id || null, actor?.username || actor?.name || null, quotationId]
    );

    return { customer, quotation: normalizeQuotationRow(updated.rows[0]) };
  });
}

export async function onboardQuotationAsProject({ quotationId, agreedAmount, advanceAmount, actor, sheetCodes = [] }) {
  await ensureQuotationTables();
  const amounts = validateProjectAmounts({ agreedAmount, advanceAmount });

  return withTransaction(async () => {
    const existing = await query("SELECT * FROM quotation_requests WHERE id = $1 FOR UPDATE", [quotationId]);
    const quotation = existing.rows[0];
    if (!quotation) throw new Error("Quotation not found.");
    if (quotation.status === "CONVERTED_TO_PROJECT") {
      const existingProject = await query("SELECT * FROM quotation_projects WHERE quotation_id=$1 LIMIT 1", [quotationId]);
      if (!existingProject.rows[0]) throw new Error("This quotation is marked as a project but has no project record.");
      return { project: normalizeProjectRow(existingProject.rows[0]), quotation: normalizeQuotationRow(quotation) };
    }

    let customerId = quotation.converted_customer_id;
    if (!customerId) {
      const customerCode = await nextCustomerCode(quotation, sheetCodes);
      // Unlike the plain customer-onboarding path (an existing working lift
      // going straight onto a contract), a project hasn't been installed
      // yet — there's no real AMC to start. Matches every other
      // in-progress installation in the master sheet: ON GOING status, no
      // AMC dates. The real handover (WARRANTY) happens once the
      // installation checklist actually reaches 100% (see
      // markProjectHandedOver), not fabricated up front.
      const customerResult = await query(
        `
        INSERT INTO elevator_service_customers (
          customer_code, customer_name, address, city, mobile_no,
          no_of_floors, no_of_passenger, door_type, cabin,
          customer_status, remarks
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'ON GOING',$10)
        RETURNING id
        `,
        [customerCode, quotation.customer_name, quotation.address, quotation.address, quotation.mobile_no, quotation.no_of_floors, String(quotation.no_of_passenger), quotation.door_type, quotation.cabin_type, `Onboarded from project ${quotation.quotation_no}. AMC starts once installation is complete.`]
      );
      customerId = customerResult.rows[0].id;
    }

    const projectResult = await query(
      `
      INSERT INTO quotation_projects (quotation_id, customer_id, agreed_amount, advance_amount, balance_amount)
      VALUES ($1,$2,$3,$4,$5)
      RETURNING *
      `,
      [quotationId, customerId, amounts.agreedAmount, amounts.advanceAmount, amounts.balanceAmount]
    );
    const updated = await query(
      `UPDATE quotation_requests SET status='CONVERTED_TO_PROJECT', converted_customer_id=$1, converted_by_user_id=$2, converted_by_username=$3, updated_at=NOW() WHERE id=$4 RETURNING *`,
      [customerId, actor?.id || null, actor?.username || actor?.name || null, quotationId]
    );
    return { project: normalizeProjectRow(projectResult.rows[0]), quotation: normalizeQuotationRow(updated.rows[0]) };
  });
}

// Legacy "ONGOING" sheet rows predate the quotation-onboarding flow — no
// quotation, no BOQ, just a name/address/mobile the office already tracks
// by hand in the sheet. Adopting one creates a real quotation_projects row
// (quotation_id left NULL — there was never a quotation) so it gets the
// same Start/checklist/edit support as a quotation-onboarded project.
// Most of these customers already exist in elevator_service_customers with
// customer_status='ON GOING' from an earlier bulk import (often missing a
// mobile number), so matching by name within that status is far more
// reliable here than matching by mobile or a customer_code — the sheet's
// own SNO was never written into either column for these older rows.
export async function adoptLegacySheetProject({ customerName, mobileNo, address, city, agreedAmount, advanceAmount, googleSheetRow, actor }) {
  await ensureQuotationTables();
  const name = requiredText(customerName, "Customer name");
  const amounts = validateProjectAmounts({ agreedAmount, advanceAmount });
  const cleanMobile = textOrNull(mobileNo);
  const cleanAddress = textOrNull(address);
  const cleanCity = textOrNull(city);

  return withTransaction(async () => {
    const matched = await query(
      `SELECT id FROM elevator_service_customers
       WHERE customer_status = 'ON GOING' AND LOWER(TRIM(customer_name)) = LOWER(TRIM($1))
       LIMIT 1`,
      [name]
    );
    let customerId = matched.rows[0]?.id || null;

    if (customerId) {
      // Backfill whatever the sheet has that the DB record is missing
      // (commonly the mobile number) without clobbering real data already
      // on file with blanks.
      await query(
        `UPDATE elevator_service_customers
         SET mobile_no = COALESCE(NULLIF(mobile_no, ''), $1),
             address = COALESCE(NULLIF(address, ''), $2),
             city = COALESCE(NULLIF(city, ''), $3),
             updated_at = NOW()
         WHERE id = $4`,
        [cleanMobile, cleanAddress, cleanCity, customerId]
      );
    } else {
      const inserted = await query(
        `INSERT INTO elevator_service_customers (customer_name, address, city, mobile_no, customer_status, remarks)
         VALUES ($1, $2, $3, $4, 'ON GOING', 'Adopted from ONGOING sheet.')
         RETURNING id`,
        [name, cleanAddress, cleanCity, cleanMobile]
      );
      customerId = inserted.rows[0].id;
    }

    const existingProject = await query("SELECT id FROM quotation_projects WHERE customer_id = $1 LIMIT 1", [customerId]);
    if (existingProject.rows[0]) throw new Error("This project has already been adopted.");

    const projectResult = await query(
      `INSERT INTO quotation_projects (quotation_id, customer_id, agreed_amount, advance_amount, balance_amount, google_sheet_row)
       VALUES (NULL, $1, $2, $3, $4, $5)
       RETURNING *`,
      [customerId, amounts.agreedAmount, amounts.advanceAmount, amounts.balanceAmount, googleSheetRow || null]
    );
    const customerRow = await query("SELECT customer_name, mobile_no, address, city FROM elevator_service_customers WHERE id = $1", [customerId]);
    return normalizeProjectRow({ ...projectResult.rows[0], ...customerRow.rows[0] });
  });
}

// Edits an already-real project's customer details and/or contract amounts
// — used both for quotation-onboarded projects and for ones just adopted
// from the legacy sheet, since both are plain quotation_projects rows by
// this point. Best-effort sync back to the ONGOING sheet is the caller's
// job (this only touches Postgres) since a Sheets hiccup shouldn't fail an
// edit already committed to the database.
export async function updateProjectDetails({ projectId, customerName, mobileNo, address, city, agreedAmount, advanceAmount, actor }) {
  await ensureQuotationTables();
  const amounts = validateProjectAmounts({ agreedAmount, advanceAmount });
  const name = requiredText(customerName, "Customer name");

  return withTransaction(async () => {
    const existing = await query("SELECT * FROM quotation_projects WHERE id = $1 FOR UPDATE", [projectId]);
    const project = existing.rows[0];
    if (!project) throw new Error("Project not found.");

    await query(
      `UPDATE elevator_service_customers
       SET customer_name = $1, mobile_no = $2, address = $3, city = $4, updated_at = NOW()
       WHERE id = $5`,
      [name, textOrNull(mobileNo), textOrNull(address), textOrNull(city), project.customer_id]
    );
    const updatedProject = await query(
      `UPDATE quotation_projects
       SET agreed_amount = $1, advance_amount = $2, balance_amount = $3, updated_at = NOW()
       WHERE id = $4
       RETURNING *`,
      [amounts.agreedAmount, amounts.advanceAmount, amounts.balanceAmount, projectId]
    );
    return normalizeProjectRow({ ...updatedProject.rows[0], customer_name: name, mobile_no: textOrNull(mobileNo), address: textOrNull(address), city: textOrNull(city) });
  });
}

// Called once a project's installation checklist reaches 100% — this is
// the actual handover (HOC) moment. Every real customer in this system
// gets one free year of WARRANTY starting from handover before any paid
// AMC begins (see lib/customerDates.js's IN_WARRANTY_SQL, which computes
// "still under warranty" live from hoc_date) — a completed installation
// does NOT jump straight to a paid AMC contract. Idempotent: re-running
// this once hoc_date is already set is a no-op, so a technician
// re-checking an already-complete step can't reset the handover date.
export async function markProjectHandedOver(customerId) {
  const existing = await query("SELECT hoc_date FROM elevator_service_customers WHERE id = $1 LIMIT 1", [customerId]);
  if (!existing.rows[0] || existing.rows[0].hoc_date) return null;

  const today = new Date();
  const hocDate = formatCustomerDateDDMMYYYY(today);
  const warrantyDue = formatCustomerDateDDMMYYYY(new Date(today.getFullYear() + 1, today.getMonth(), today.getDate()));

  const result = await query(
    `UPDATE elevator_service_customers
     SET customer_status = 'WARRANTY', hoc_date = $1, amc_warranty_due = $2,
         amc_starting_date = NULL, amc_ending_date = NULL, updated_at = NOW()
     WHERE id = $3
     RETURNING *`,
    [hocDate, warrantyDue, customerId]
  );
  return result.rows[0] || null;
}

function normalizeProjectRow(row = {}) {
  return {
    id: row.id,
    quotationId: row.quotation_id,
    customerId: row.customer_id,
    agreedAmount: Number(row.agreed_amount),
    advanceAmount: Number(row.advance_amount),
    balanceAmount: Number(row.balance_amount),
    status: row.status,
    googleSheetRow: row.google_sheet_row ?? null,
    onboardedAt: row.onboarded_at,
    customerName: row.customer_name,
    mobileNo: row.mobile_no,
    city: row.city || "",
    address: row.address || "",
    quotationNo: row.quotation_no,
    startedAt: row.started_at ?? null,
    startedByUsername: row.started_by_username ?? null,
    // Populated by the caller (listOngoingProjects/startProject) via the
    // project_assignees join table — absent here means "not loaded", not
    // "no crew assigned", matching the same convention as complaints/schedules.
    assignees: row.assignees || undefined,
    checklistCompletions: row.checklistCompletions || undefined,
    // Erection time and slider progress (lib/projectChecklistStore.js
    // getProjectWorkSummaryForMany): { steps, crew }.
    work: row.work || undefined,
  };
}

export async function listOngoingProjects({ actor, page = 1, pageSize = 25, search = "" }) {
  await ensureQuotationTables();
  const hasPermission = await isBoqAdmin(actor);
  if (!["superadmin", "front_office"].includes(actor.role) && !hasPermission) throw new Error("Unauthorized.");
  const params = [];
  const clauses = ["p.status = 'ONGOING'"];
  const add = (value) => { params.push(value); return `$${params.length}`; };
  if (search) {
    const term = `%${search}%`;
    clauses.push(`(q.quotation_no ILIKE ${add(term)} OR c.customer_name ILIKE ${add(term)} OR c.mobile_no ILIKE ${add(term)})`);
  }
  const where = `WHERE ${clauses.join(" AND ")}`;
  const count = await query(`SELECT COUNT(*)::int AS total FROM quotation_projects p LEFT JOIN quotation_requests q ON q.id = p.quotation_id JOIN elevator_service_customers c ON c.id = p.customer_id ${where}`, params);
  const safePage = Math.max(1, Number(page) || 1);
  const safePageSize = Math.min(100, Math.max(1, Number(pageSize) || 25));
  const rows = await query(
    `SELECT p.*, q.quotation_no, c.customer_name, c.mobile_no, c.address, c.city
     FROM quotation_projects p
     LEFT JOIN quotation_requests q ON q.id = p.quotation_id
     JOIN elevator_service_customers c ON c.id = p.customer_id
     ${where} ORDER BY p.onboarded_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, safePageSize, (safePage - 1) * safePageSize]
  );
  const projects = rows.rows.map(normalizeProjectRow);
  const projectIds = projects.map((project) => project.id);
  const [assigneesByProject, checklistByProject, workByProject] = await Promise.all([
    getProjectAssigneesForMany(projectIds),
    getProjectChecklistCompletionsForMany(projectIds),
    getProjectWorkSummaryForMany(projectIds),
  ]);
  for (const project of projects) {
    project.assignees = assigneesByProject.get(project.id) || [];
    project.checklistCompletions = checklistByProject.get(project.id) || [];
    project.work = workByProject.get(project.id) || { steps: [], crew: [] };
  }
  return { rows: projects, total: count.rows[0]?.total || 0, page: safePage, pageSize: safePageSize };
}

export async function getProjectById({ id }) {
  await ensureQuotationTables();
  const result = await query(
    `SELECT p.*, q.quotation_no, c.customer_name, c.mobile_no, c.address, c.city
     FROM quotation_projects p
     LEFT JOIN quotation_requests q ON q.id = p.quotation_id
     JOIN elevator_service_customers c ON c.id = p.customer_id
     WHERE p.id = $1
     LIMIT 1`,
    [id]
  );
  const project = normalizeProjectRow(result.rows[0]);
  if (!project) return null;
  project.assignees = await getProjectAssignees(project.id);
  project.checklistCompletions = await getProjectChecklistCompletions(project.id);
  project.work = await getProjectWorkSummary(project.id);
  return project;
}

export async function isProjectAssignee(projectId, userId) {
  await ensureAssigneeTables();
  const result = await query("SELECT 1 FROM project_assignees WHERE project_id = $1 AND user_id = $2 LIMIT 1", [projectId, userId]);
  return result.rowCount > 0;
}

// Just enough to log one Erection Sheet row (customer, city, crew names) —
// one query with the crew pulled in via a correlated subquery instead of a
// second round trip, since this only runs when a step is actually marked
// done, not on every checklist read.
export async function getProjectSheetLogSummary(projectId) {
  const result = await query(
    `SELECT c.id AS customer_id, c.customer_name, c.city,
       (SELECT array_agg(u.name ORDER BY u.name)
        FROM project_assignees pa
        JOIN users u ON u.id = pa.user_id
        WHERE pa.project_id = p.id) AS crew_names
     FROM quotation_projects p
     JOIN elevator_service_customers c ON c.id = p.customer_id
     WHERE p.id = $1
     LIMIT 1`,
    [projectId]
  );
  const row = result.rows[0];
  if (!row) return null;
  return { customerId: row.customer_id, customerName: row.customer_name, city: row.city, crewNames: row.crew_names || [] };
}

// A technician's own started, still-active installations — the worker-app
// equivalent of the admin Ongoing Projects list, scoped to crews they're
// actually on.
export async function listProjectsForTechnician(userId) {
  await ensureQuotationTables();
  const result = await query(
    `SELECT p.*, q.quotation_no, c.customer_name, c.mobile_no, c.address, c.city
     FROM quotation_projects p
     LEFT JOIN quotation_requests q ON q.id = p.quotation_id
     JOIN elevator_service_customers c ON c.id = p.customer_id
     JOIN project_assignees pa ON pa.project_id = p.id
     WHERE pa.user_id = $1 AND p.started_at IS NOT NULL
     ORDER BY p.started_at DESC`,
    [userId]
  );
  const projects = result.rows.map(normalizeProjectRow);
  const projectIds = projects.map((project) => project.id);
  const [assigneesByProject, checklistByProject, workByProject] = await Promise.all([
    getProjectAssigneesForMany(projectIds),
    getProjectChecklistCompletionsForMany(projectIds),
    getProjectWorkSummaryForMany(projectIds),
  ]);
  for (const project of projects) {
    project.assignees = assigneesByProject.get(project.id) || [];
    project.checklistCompletions = checklistByProject.get(project.id) || [];
    project.work = workByProject.get(project.id) || { steps: [], crew: [] };
  }
  return projects;
}

// Records who's actually on site for a project. Callable again after the
// first start to reassign the crew — only the very first call sets
// startedAt, so re-running this to swap technicians doesn't reset the
// project's real start date.
export async function startProject({ projectId, technicianUserIds, actor }) {
  await ensureQuotationTables();
  await ensureAssigneeTables();

  const existing = await query("SELECT * FROM quotation_projects WHERE id = $1 LIMIT 1", [projectId]);
  if (!existing.rows[0]) throw new Error("Project not found.");

  const cleanIds = [...new Set((technicianUserIds || []).map((id) => Number.parseInt(id, 10)).filter((id) => !Number.isNaN(id) && id > 0))];
  if (cleanIds.length === 0) throw new Error("Assign at least one technician to start the project.");

  const alreadyStarted = Boolean(existing.rows[0].started_at);
  if (!alreadyStarted) {
    await query(
      `UPDATE quotation_projects SET started_at = NOW(), started_by_user_id = $1, started_by_username = $2, updated_at = NOW() WHERE id = $3`,
      [actor?.id || null, actor?.username || actor?.name || null, projectId]
    );
  }
  await setProjectAssignees(projectId, cleanIds);
  return { project: await getProjectById({ id: projectId }), alreadyStarted };
}

export async function markProjectSheetRow({ projectId, rowNumber }) {
  await ensureQuotationTables();
  const result = await query(
    "UPDATE quotation_projects SET google_sheet_row=$1, updated_at=NOW() WHERE id=$2 RETURNING *",
    [rowNumber, projectId]
  );
  return result.rows[0] ? normalizeProjectRow(result.rows[0]) : null;
}
