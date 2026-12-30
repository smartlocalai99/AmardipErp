// What the login boxes accept: digits only, so letters and symbols never get in.

// A 10-digit mobile number. A pasted "+91 98852 80819" or "098852 80819"
// keeps just the 10-digit number.
export function cleanMobileInput(value) {
  let digits = String(value || "").replace(/\D/g, "");
  if (digits.length > 10 && digits.startsWith("91")) digits = digits.slice(2);
  else if (digits.length > 10 && digits.startsWith("0")) digits = digits.slice(1);
  return digits.slice(0, 10);
}

// A 4-digit PIN.
export function cleanPinInput(value) {
  return String(value || "").replace(/\D/g, "").slice(0, 4);
}

export const isValidMobile = (value) => /^\d{10}$/.test(String(value || ""));
export const isValidPin = (value) => /^\d{4}$/.test(String(value || ""));
