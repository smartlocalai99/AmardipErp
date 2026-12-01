import test from "node:test";
import assert from "node:assert/strict";
import {
  isErpRowKey, boqRowValues, sheetCell, rowMatchesQuotation, indexRowKeys,
  planSheetPresence, restoreKeys, priceColumnIndex, columnLetter, parsePrice, cabinTypeForSheet, doorTypeForSheet,
  rowIsSameQuote, findFormResponseRow, erpWroteQuotation, planErpSheetRows, formRowPricesQuotation,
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

// A form timestamp as the sheet stores it: a date serial of the India wall-clock time.
const istSerial = (y, mo, d, h, mi, s) => Date.UTC(y, mo - 1, d, h, mi, s) / 86400000 + 25569;
const full = (stamp, name, mobile, w, d, floors, pax, door, cabin, motor) => [stamp, "", name, "Kadapa", mobile, w, d, floors, pax, door, cabin, "MACHINE ROOM", motor, "600MM"];
const imported = (over) => quote({ key: null, storedRow: 3, wellWidth: 0, wellDepth: 0, noOfFloors: "G+4", noOfPassenger: 6, cabinType: "SS CABIN", motorType: "GEARED MOTOR", mobileNo: "8074969758", ...over });

test("a form response is the same quote by its specs, whatever the ERP renamed the customer to", () => {
  const najar = full(istSerial(2021, 6, 18, 11, 1, 4), "NAJAR AHMADH", 8074969758, 0, 0, "G+4", 6, "SS FULL VISION GLASS AUTO DOOR", "SS CABIN", "GEARED MOTOR");
  const nazeer = imported({ customerName: "Nazeer Ahamad S", doorType: "SS FULL VISION GLASS AUTO DOOR" });
  assert.ok(rowIsSameQuote(najar, nazeer));
  assert.equal(rowIsSameQuote(najar, { ...nazeer, doorType: "SS FRAME COLLAPSIBLE GATE" }), false);
  assert.equal(rowIsSameQuote(najar, { ...nazeer, mobileNo: "8074969759" }), false);
});

test("a form response only stands in for pricing when the sheet would price it the same way", () => {
  const row = full(istSerial(2026, 9, 22, 13, 12, 41), "HASEENA", 8008210276, 1500, 1500, "G+3", 6, "SS CLAD AUTO DOOR", "SS CABIN", "GEAR LESS MOTOR");
  const q = quote({ customerName: "Haseena Begum", mobileNo: "8008210276", noOfFloors: "G+3", doorType: "SS CLAD AUTO DOOR", cabinType: "SS CABIN", doorOpening: "800MM" });
  assert.ok(formRowPricesQuotation(row, q));
  assert.equal(formRowPricesQuotation(row, { ...q, doorOpening: "900MM" }), false); // the ERP would send the 900/1000 door
  assert.equal(formRowPricesQuotation(row, { ...q, cabinType: "SS CABIN AUTO DOOR" }), false);
});

test("of several identical form responses, the one closest to the quotation's creation is its row", () => {
  const same = (stamp) => full(stamp, "REDDY", 8897722114, 0, 0, "G+3", 6, "SS FRAME COLLAPSIBLE GATE", "SS CABIN", "GEAR LESS MOTOR");
  const rows = [header, same(istSerial(2021, 6, 18, 11, 23, 32)), same(istSerial(2021, 6, 18, 11, 26, 31)), ["2026-11-30T07:43:58.326Z", "", "REDDY"]];
  const q = imported({ customerName: "Reddy", mobileNo: "8897722114", noOfFloors: "G+3", doorType: "SS FRAME COLLAPSIBLE GATE", motorType: "GEAR LESS MOTOR" });
  assert.equal(findFormResponseRow({ ...q, createdAt: "2021-06-18T05:56:31Z" }, rows), 3); // 11:26:31 IST
  assert.equal(findFormResponseRow({ ...q, createdAt: "2021-06-18T05:53:32Z" }, rows), 2); // 11:23:32 IST
  assert.equal(findFormResponseRow({ ...q, mobileNo: "9000000000" }, rows), null);
});

test("only the ERP's own quotations can be missing — never ones imported from the form", () => {
  // 'Form Responses 1' as it is now: the form's responses, then the ERP's rows, in one table.
  const formRows = [
    header,
    full(istSerial(2021, 6, 13, 7, 26, 25), "Amar", 9000875857, 1500, 1590, "G+2", 6, "MS FRAME COLLAPSIBLE GATE", "MS CABIN", "GEARED MOTOR"), // 2
    full(istSerial(2021, 6, 18, 10, 51, 33), "hari", 8074969758, 0, 0, "G+4", 6, "SS HALF VISION GLASS AUTO DOOR", "SS CABIN", "GEARED MOTOR"), // 3
    full(istSerial(2021, 6, 18, 11, 1, 4), "NAJAR AHMADH", 8074969758, 0, 0, "G+4", 6, "SS FULL VISION GLASS AUTO DOOR", "SS CABIN", "GEARED MOTOR"), // 4
    full(istSerial(2021, 6, 18, 11, 4, 16), "NAJAR AHMADH", 8074969758, 0, 0, "G+4", 6, "SS FRAME COLLAPSIBLE GATE", "SS CABIN", "GEARED MOTOR"), // 5
    full(istSerial(2026, 11, 30, 11, 51, 47), "kapi", 47103, 1500, 1500, "G+3", 10, "MANUAL MS TELISCOPIC DOOR", "MS CABIN", "GEAR LESS MOTOR"), // 6
    full(istSerial(2026, 9, 22, 13, 12, 41), "HASEENA", 8008210276, 1500, 1500, "G+3", 6, "SS FRAME COLLAPSIBLE GATE", "SS CABIN", "GEAR LESS MOTOR"), // 7
    full("2026-10-12T11:04:57.669Z", "Haseena madam", 8008210276, 1500, 1500, "G+2", 6, "SS FRAME COLLAPSIBLE GATE", "SS CABIN", "GEAR LESS MOTOR"), // 8
    full("2026-11-23T05:25:59.324Z", "Ameer Basha", 8919933085, 2438, 1370, "G+2", 8, "MS FULL VISION GLASS AUTO DOOR", "MS CABIN AUTO DOOR", "GEAR LESS MOTOR"), // 9
    full("2026-11-30T07:43:58.326Z", "Swarup eye hospital", 8309969274, 1500, 1500, "G+2", 8, "SS HALF VISION GLASS AUTO DOOR", "SS  CABIN AUTO DOOR", "GEAR LESS MOTOR"), // 10
  ];
  const app = (id, over) => quote({ id, key: null, storedRow: 560, ...over });
  const quotations = [
    imported({ id: "nazeer-1", customerName: "Nazeer Ahamad S", doorType: "SS HALF VISION GLASS AUTO DOOR", createdAt: "2021-06-18T05:21:33Z" }),
    imported({ id: "nazeer-2", customerName: "Nazeer Ahamad S", doorType: "SS FULL VISION GLASS AUTO DOOR", createdAt: "2021-06-18T05:31:04Z" }),
    imported({ id: "old-duplicate", customerName: "Nazeer Ahamad S", doorType: "MS FRAME COLLAPSIBLE GATE", cabinType: "MS CABIN", createdAt: "2021-06-18T05:21:33Z" }),
    app("haseena", { customerName: "Haseena madam", mobileNo: "8008210276", wellWidth: 1500, wellDepth: 1500, noOfFloors: "G+2", doorType: "SS FRAME COLLAPSIBLE GATE", cabinType: "SS CABIN", createdAt: "2026-10-12T11:04:50Z" }),
    // renamed in the ERP after its row was written 9s after creation
    app("ameer", { customerName: "Ameer Basha Shaik", mobileNo: "8919933085", wellWidth: 2438, wellDepth: 1370, noOfFloors: "G+2", noOfPassenger: 8, doorType: "MS FULL VISION GLASS AUTO DOOR", cabinType: "MS CABIN AUTO DOOR", createdAt: "2026-11-23T05:25:50Z" }),
    app("chiranjeevi", { storedRow: 552, createdAt: "2026-11-30T06:18:50Z" }), // overwritten after the re-link
    app("swarup", { customerName: "Swarup eye hospital", mobileNo: "8309969274", wellWidth: 1500, wellDepth: 1500, noOfFloors: "G+2", storedRow: 552, createdAt: "2026-11-30T07:43:50Z" }),
    imported({ id: "kapi", customerName: "kapi", mobileNo: "47103", wellWidth: 1500, wellDepth: 1500, noOfFloors: "G+3", noOfPassenger: 10, doorType: "MANUAL MS TELISCOPIC DOOR", cabinType: "MS CABIN", motorType: "GEAR LESS MOTOR", createdAt: "2026-11-30T06:21:47Z" }),
    imported({ id: "haseena-import", customerName: "Haseena Begum", mobileNo: "8008210276", wellWidth: 1500, wellDepth: 1500, noOfFloors: "G+3", doorType: "SS FRAME COLLAPSIBLE GATE", motorType: "GEAR LESS MOTOR", createdAt: "2026-09-22T07:42:41Z" }),
    app("early", { createdAt: "2026-07-01T00:00:00Z" }), // before the ERP wrote to the sheet: imported era
  ];
  assert.equal(erpWroteQuotation(quotations[1], formRows), false);
  assert.equal(erpWroteQuotation({ ...quotations[1], key: "2026-12-01T00:00:00.000Z" }, formRows), true);

  const plan = planErpSheetRows(quotations, formRows);
  assert.deepEqual(plan.missing.map((q) => q.id), ["chiranjeevi"]);
  assert.deepEqual(plan.linked.map((l) => [l.id, l.row]), [["haseena", 8], ["ameer", 9], ["swarup", 10]]);
  assert.deepEqual(plan.inForm, []);
  assert.deepEqual(plan.notFromApp.map((q) => q.id), ["nazeer-1", "nazeer-2", "old-duplicate", "kapi", "haseena-import", "early"]);
  // ...and the imported ones still have their own form rows for Open BOQ.
  assert.equal(findFormResponseRow(quotations[0], formRows), 3);
  assert.equal(findFormResponseRow(quotations[1], formRows), 4);
  assert.equal(findFormResponseRow(quotations[2], formRows), null);
});

test("a quotation is matched to its first row only while that row is still the same quote", () => {
  const rows = [header, full("2026-11-23T05:25:59.324Z", "Ameer Basha", 8919933085, 2438, 1370, "G+2", 8, "MS FULL VISION GLASS AUTO DOOR", "MS CABIN AUTO DOOR", "GEAR LESS MOTOR")];
  const base = quote({ id: "ameer", key: null, storedRow: null, customerName: "Ameer Basha Shaik", mobileNo: "8919933085", wellWidth: 2438, wellDepth: 1370, noOfFloors: "G+2", noOfPassenger: 8, doorType: "MS FULL VISION GLASS AUTO DOOR", cabinType: "MS CABIN AUTO DOOR", createdAt: "2026-11-23T05:25:50Z" });
  assert.deepEqual(planSheetPresence([base], rows).linked.map((l) => l.row), [2]);
  assert.deepEqual(planSheetPresence([{ ...base, doorType: "SS CLAD AUTO DOOR" }], rows).linked, []); // edited since: that row is stale
  assert.deepEqual(planSheetPresence([{ ...base, createdAt: "2026-11-23T05:20:00Z" }], rows).linked, []); // not written right after creation
});

test("row key index is 1-based and keeps the first occurrence", () => {
  const index = indexRowKeys(["Timestamp", "a", "b", "a", ""]);
  assert.equal(index.get("a"), 2);
  assert.equal(index.get("b"), 3);
  assert.equal(index.has(""), false);
});
