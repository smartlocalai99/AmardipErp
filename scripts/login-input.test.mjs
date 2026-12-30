import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cleanMobileInput, cleanPinInput, isValidMobile, isValidPin } from "../lib/loginInput.js";

test("mobile box keeps digits only, at most 10", () => {
  assert.equal(cleanMobileInput("98852abc80819"), "9885280819");
  assert.equal(cleanMobileInput("98852-80819"), "9885280819");
  assert.equal(cleanMobileInput("988528081999"), "9885280819");
  assert.equal(cleanMobileInput(""), "");
  assert.equal(cleanMobileInput(undefined), "");
});

test("pasted +91 / leading 0 numbers keep the 10-digit mobile", () => {
  assert.equal(cleanMobileInput("+91 98852 80819"), "9885280819");
  assert.equal(cleanMobileInput("919885280819"), "9885280819");
  assert.equal(cleanMobileInput("09885280819"), "9885280819");
  // a number that itself starts with 91 is left alone
  assert.equal(cleanMobileInput("9100012345"), "9100012345");
});

test("PIN box keeps digits only, at most 4", () => {
  assert.equal(cleanPinInput("08a1b9"), "0819");
  assert.equal(cleanPinInput("123456"), "1234");
  assert.equal(cleanPinInput("abcd"), "");
});

test("validity checks", () => {
  assert.equal(isValidMobile("9885280819"), true);
  assert.equal(isValidMobile("988506969"), false);
  assert.equal(isValidPin("0819"), true);
  assert.equal(isValidPin("819"), false);
  assert.equal(isValidPin("customer123"), false);
});

test("customer login screen uses the digit-only boxes", () => {
  const page = readFileSync(new URL("../pages/Customerlogin.jsx", import.meta.url), "utf8");
  assert.match(page, /cleanMobileInput\(event\.target\.value\)/);
  assert.match(page, /cleanPinInput\(event\.target\.value\)/);
  assert.doesNotMatch(page, /maxLength=\{15\}/);
  assert.match(page, /maxLength=\{4\}/);
});

test("admins set customers a 4-digit PIN too", () => {
  const api = readFileSync(new URL("../pages/api/users/update-password.js", import.meta.url), "utf8");
  assert.match(api, /\/\^\\d\{4\}\$\/\.test\(newPassword\)/);
  assert.doesNotMatch(api, /at least 4 characters/);
});
