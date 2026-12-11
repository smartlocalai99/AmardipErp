import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { boqRowValues, sheetCell, rowMatchesQuotation } from "../lib/boqSheetRows.js";

// The BOQ sheet prices G+1..G+7 (Sheet4 columns F..L; 'boq automation' has a
// branch for each). The app must offer exactly those, in the form and on the server.
const EXPECTED = ["G+1", "G+2", "G+3", "G+4", "G+5", "G+6", "G+7"];
const listIn = (file, pattern) => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8").match(pattern)[1]);

test("server and form offer the same floors, G+1 to G+7", () => {
  assert.deepEqual(listIn("../lib/quotations.js", /export const FLOOR_OPTIONS = (\[[^\]]*\]);/), EXPECTED);
  assert.deepEqual(listIn("../pages/admin/quotations.jsx", /noOfFloors: (\[[^\]]*\]),/), EXPECTED);
});

test("G+6 / G+7 go to the sheet as the exact text its price formulas look for", () => {
  const quote = {
    customerName: "Test", address: "Kadapa", mobileNo: "9000000000", wellWidth: 1500, wellDepth: 1500,
    noOfPassenger: 8, doorType: "SS CLAD AUTO DOOR", cabinType: "SS CABIN AUTO DOOR", headRoom: "MACHINE ROOM",
    motorType: "GEAR LESS MOTOR", doorOpening: "800MM",
  };
  for (const floors of ["G+6", "G+7"]) {
    const values = boqRowValues({ ...quote, noOfFloors: floors }, "2026-12-11T05:00:00.000Z");
    assert.equal(values[7], floors); // column H
    assert.deepEqual(sheetCell(values[7]), { userEnteredValue: { stringValue: floors } });
  }
});

test("a G+6 quotation is never matched to a G+5 or G+7 sheet row", () => {
  const quote = { customerName: "Test", mobileNo: "9000000000", wellWidth: 1500, wellDepth: 1500, noOfFloors: "G+6" };
  const row = (floors) => ["k", "", "Test", "Kadapa", 9000000000, 1500, 1500, floors];
  assert.ok(rowMatchesQuotation(row("G+6"), quote));
  assert.equal(rowMatchesQuotation(row("G+5"), quote), false);
  assert.equal(rowMatchesQuotation(row("G+7"), quote), false);
});
