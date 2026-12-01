import test from "node:test";
import assert from "node:assert/strict";
import {
  isErpRowKey, boqRowValues, sheetCell, rowMatchesQuotation, indexRowKeys,
  planSheetPresence, restoreKeys, priceColumnIndex, columnLetter, parsePrice, cabinTypeForSheet, doorTypeForSheet,
} from "../lib/boqSheetRows.js";

const quote = (over = {}) => ({
  id: "q1", key: null, storedRow: null, customerName: "Chiranjeevi", mobileNo: "9346397265",
  wellWidth: 1500, wellDepth: 1500, noOfFloors: "G+5", noOfPassenger: 6, address: "Kadapa",
  doorType: "SS CLAD AUTO DOOR", cabinType: "SS CABIN AUTO DOOR", headRoom: "MACHINE ROOM",
  motorType: "GEAR LESS MOTOR", doorOpening: "800MM", createdAt: "2026-11-30T06:19:00.000Z", ...over,
});
const row = (key, name, mobile, w, d, floors) => [key, "", name, "Kadapa", mobile, w, d, floors, 6, "SS CLAD AUTO DOOR", "SS CABIN", "MACHINE ROOM", "GEAR LESS MOTOR", "800MM"];
const header = ["Timestamp", "S.NO", "NAME", "ADDRESS", "MOBILE NO", "WELL WIDTH", "WELL DEPTH", "NO_OF_FLOORS"];

test("ERP row keys are ISO times; form timestamps are not", () => {
  assert.ok(isErpRowKey("2026-11-30T06:32:25.082Z"));
  assert.ok(isErpRowKey("2026-11-30T06:32:25Z"));
  assert.equal(isErpRowKey("11/30/2026 11:51:47"), false);
  assert.equal(isErpRowKey(46356.49), false);
  assert.equal(isErpRowKey(""), false);
});

test("row values and cell types match what the ERP always wrote (A..N)", () => {
  const values = boqRowValues(quote(), "2026-11-30T06:19:01.176Z");
  assert.equal(values.length, 14);
  assert.equal(values[0], "2026-11-30T06:19:01.176Z");
  assert.equal(values[10], "SS  CABIN AUTO DOOR"); // the sheet's double-space lookup quirk
  assert.deepEqual(sheetCell("2026-11-30T06:19:01.176Z"), { userEnteredValue: { stringValue: "2026-11-30T06:19:01.176Z" } });
  assert.deepEqual(sheetCell("9346397265"), { userEnteredValue: { numberValue: 9346397265 } });
  assert.deepEqual(sheetCell(1500), { userEnteredValue: { numberValue: 1500 } });
  assert.deepEqual(sheetCell("G+5"), { userEnteredValue: { stringValue: "G+5" } });
  assert.deepEqual(sheetCell(""), {});
  assert.deepEqual(sheetCell(null), {});
  assert.equal(cabinTypeForSheet("MS CABIN"), "MS CABIN");
});

test("clad doors with a 900MM+ opening use the sheet's 900/1000 door price", () => {
  assert.equal(doorTypeForSheet("MS CLAD AUTO DOOR", "900MM"), "MS CLAD AUTO DOOR 900/1000");
  assert.equal(doorTypeForSheet("SS CLAD AUTO DOOR", "1000MM"), "SS CLAD AUTO DOOR 900/1000");
  assert.equal(doorTypeForSheet("SS CLAD AUTO DOOR", "1200MM"), "SS CLAD AUTO DOOR 900/1000");
  assert.equal(doorTypeForSheet("SS CLAD AUTO DOOR", "800MM"), "SS CLAD AUTO DOOR");
  assert.equal(doorTypeForSheet("MS CLAD AUTO DOOR", "600MM"), "MS CLAD AUTO DOOR");
  assert.equal(doorTypeForSheet("SS HALF VISION GLASS AUTO DOOR", "900MM"), "SS HALF VISION GLASS AUTO DOOR");
  assert.equal(doorTypeForSheet("MS CLAD AUTO DOOR", ""), "MS CLAD AUTO DOOR");
  assert.equal(boqRowValues(quote({ doorType: "SS CLAD AUTO DOOR", doorOpening: "900MM" }), "k")[9], "SS CLAD AUTO DOOR 900/1000");
  assert.equal(boqRowValues(quote(), "k")[9], "SS CLAD AUTO DOOR"); // 800MM: unchanged
});

test("a row matches its quotation by name, mobile, size and floors", () => {
  assert.ok(rowMatchesQuotation(row("k", " CHIRANJEEVI ", 9346397265, "1500", 1500, "G+5"), quote()));
  assert.equal(rowMatchesQuotation(row("k", "Kethan", 9346031946, 1700, 1700, "G+2"), quote()), false);
  assert.equal(rowMatchesQuotation(row("k", "Chiranjeevi", 9346397265, 1500, 1500, "G+3"), quote()), false);
  assert.equal(rowMatchesQuotation(null, quote()), false);
});

test("presence plan for the real situation in the screenshots", () => {
  const rows = [
    header,
    row("9/22/2026 13:12:41", "HASEENA", 8008210276, 1500, 1500, "G+3"), // 2: form
    row("11/30/2026 11:51:47", "kapi", 47103, 1500, 1500, "G+3"), // 3: form
    row("2026-11-30T06:32:25.082Z", "Kethan", 9346031946, 1700, 1700, "G+2"), // 4: ERP (overwrote Chiranjeevi)
    row("2026-11-30T07:40:00.000Z", "New Keyed", 9000000009, 1500, 1500, "G+4"), // 5: ERP, written with a key
  ];
  const plan = planSheetPresence([
    quote({ id: "chiranjeevi", storedRow: 4 }), // stored row now holds Kethan
    quote({ id: "kethan", customerName: "Kethan", mobileNo: "9346031946", wellWidth: 1700, wellDepth: 1700, noOfFloors: "G+2", storedRow: 4 }),
    quote({ id: "old", customerName: "MANDEEP", mobileNo: "9494940888", storedRow: 3 }), // left in the old tab
    quote({ id: "keyed", key: "2026-11-30T07:40:00.000Z", customerName: "New Keyed", mobileNo: "9000000009", noOfFloors: "G+4", storedRow: 2 }),
    quote({ id: "keyed-gone", key: "2026-11-01T00:00:00.000Z", customerName: "Gone", mobileNo: "9111111111" }),
  ], rows);
  assert.deepEqual(plan.present, [{ id: "keyed", key: "2026-11-30T07:40:00.000Z", row: 5 }]);
  assert.deepEqual(plan.linked, [{ id: "kethan", key: "2026-11-30T06:32:25.082Z", row: 4, previousKey: null }]);
  assert.deepEqual(plan.missing.map((q) => q.id), ["chiranjeevi", "old", "keyed-gone"]);
});

test("a moved ERP row is still linked by its details, and never to a form row", () => {
  const rows = [
    header,
    row("9/1/2026 10:00:00", "Chiranjeevi", 9346397265, 1500, 1500, "G+5"), // form row, same person — not taken
    row("2026-11-30T06:19:01.176Z", "Chiranjeevi", 9346397265, 1500, 1500, "G+5"), // ERP row pushed down by the form
  ];
  const plan = planSheetPresence([quote({ storedRow: 2 })], rows);
  assert.deepEqual(plan.linked, [{ id: "q1", key: "2026-11-30T06:19:01.176Z", row: 3, previousKey: null }]);
  assert.equal(plan.missing.length, 0);
});

test("a keyed quotation whose row was re-entered by hand is linked to the new row", () => {
  const rows = [header, row("2026-11-30T09:00:00.000Z", "Chiranjeevi", 9346397265, 1500, 1500, "G+5")];
  const plan = planSheetPresence([quote({ key: "2026-11-30T06:19:01.176Z" })], rows);
  assert.deepEqual(plan.linked, [{ id: "q1", key: "2026-11-30T09:00:00.000Z", row: 2, previousKey: "2026-11-30T06:19:01.176Z" }]);
});

test("two identical re-quotes get two different rows, or one is missing", () => {
  const rows = [header, row("2026-11-01T05:00:00.000Z", "Ravi", 9000000001, 1500, 1500, "G+3")];
  const a = quote({ id: "a", customerName: "Ravi", mobileNo: "9000000001", noOfFloors: "G+3", createdAt: "2026-11-01T05:00:00.000Z" });
  const b = { ...a, id: "b", createdAt: "2026-11-02T05:00:00.000Z" };
  const plan = planSheetPresence([a, b], rows);
  assert.deepEqual(plan.linked.map((l) => l.id), ["a"]);
  assert.deepEqual(plan.missing.map((q) => q.id), ["b"]);
});

test("restore keys use the creation time and never repeat", () => {
  const keys = restoreKeys(
    [{ createdAt: "2026-10-01T10:00:00.000Z" }, { createdAt: "2026-10-01T10:00:00.000Z" }, { createdAt: null }],
    ["2026-10-01T10:00:00.000Z"]
  );
  assert.equal(keys[0], "2026-10-01T10:00:00.001Z");
  assert.equal(keys[1], "2026-10-01T10:00:00.002Z");
  assert.ok(isErpRowKey(keys[2]));
  assert.equal(new Set(keys).size, 3);
});

test("price column is found by its header, falling back to Z", () => {
  const headers = ["Timestamp", "S.NO", "Name"];
  assert.equal(priceColumnIndex(headers), 25);
  const moved = [...Array(27).fill("x")];
  moved[26] = "Customer Price ";
  assert.equal(priceColumnIndex(moved), 26);
  // The live 'boq automation' header row (read 2026-12-01) spells it "COUSTMER PRICE".
  const live = ["Timestamp", "S.NO", "NAME", "ADDRESS ", "MOBILE NO", "WELL WIDTH", "WELL DEPTH", "NO_OF_FLOORS", "NO_OF_PASSENGER",
    "DOOR TYPE", "CABIN TYPE", "HEAD ROOM", "MOTOR TYPE", "DOOR OPENING", "COMMON MATERIAL", "DOOR MATERIAL", "CABIN MATERIAL",
    "MOTOR  MATERIAL", "ROPE COST", "RAIL COST", "ADD AD LF", "TOTAL COST", "LABOUR TRA", "TAX", "PROJECT COST", "COUSTMER PRICE"];
  assert.equal(priceColumnIndex(live), 25);
  assert.equal(priceColumnIndex([...live.slice(0, 20), "NEW COLUMN", ...live.slice(20)]), 26); // a column inserted before it
  assert.equal(columnLetter(25), "Z");
  assert.equal(columnLetter(26), "AA");
  assert.equal(columnLetter(0), "A");
  assert.equal(parsePrice("₹ 9,45,000"), 945000);
  assert.equal(parsePrice(""), null);
  assert.equal(parsePrice("0"), null);
});

test("row key index is 1-based and keeps the first occurrence", () => {
  const index = indexRowKeys(["Timestamp", "a", "b", "a", ""]);
  assert.equal(index.get("a"), 2);
  assert.equal(index.get("b"), 3);
  assert.equal(index.has(""), false);
});
