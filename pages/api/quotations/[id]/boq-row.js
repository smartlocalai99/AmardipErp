import { getUserFromRequest } from "@/lib/auth";
import { canGenerateBoq, isBoqAdmin } from "@/lib/quotationPermissions";
import { getQuotationById, locateQuotationSheetRow } from "@/lib/quotations";
import { getFullBoqRow } from "@/lib/googleSheets";

const MISSING_MESSAGE = "This quotation's row isn't in the BOQ sheet's \"Form Responses 1\" tab. If it's listed under \"Add back to sheet\" on the Quotations page, add it back from there.";

export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ success: false, message: "Method not allowed." });

  const actor = await getUserFromRequest(req);
  if (!actor) return res.status(401).json({ success: false, message: "Unauthorized." });

  const hasPermission = await isBoqAdmin(actor);
  if (!canGenerateBoq(actor, hasPermission)) {
    return res.status(403).json({ success: false, message: "Only selected BOQ admins can open the full BOQ." });
  }

  try {
    // Also enforces who may view this quotation.
    const visible = await getQuotationById({ id: req.query.id, actor });
    if (!visible) return res.status(404).json({ success: false, message: "Quotation not found." });

    // Rows in the sheet move (the linked Google Form pushes them down), so
    // the row is found by the quotation's row key, never by a saved number.
    const located = await locateQuotationSheetRow(req.query.id);
    if (!located) return res.status(404).json({ success: false, message: "Quotation not found." });
    if (located.notWritten) {
      return res.status(400).json({ success: false, message: "This quotation doesn't have a price from the sheet yet." });
    }
    if (located.missing) return res.status(404).json({ success: false, message: MISSING_MESSAGE });

    const result = await getFullBoqRow({ key: located.key, quotation: located.quotation, formRow: located.formRow, formResponse: Boolean(located.formResponse) });
    if (!result) return res.status(404).json({ success: false, message: MISSING_MESSAGE });
    return res.status(200).json({ success: true, rows: result.rows, sheetRow: result.row });
  } catch (err) {
    console.error("Fetch BOQ row error:", err);
    return res.status(400).json({ success: false, message: err.message || "Failed to fetch the BOQ row." });
  }
}
