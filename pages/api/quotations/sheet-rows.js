import { getUserFromRequest } from "@/lib/auth";
import { createAuditLog } from "@/lib/auditLog";
import { canGenerateBoq, isBoqAdmin } from "@/lib/quotationPermissions";
import { planBoqSheetRestore, restoreMissingBoqRows } from "@/lib/quotations";

// ERP quotations missing from the BOQ sheet's 'Form Responses 1' tab
// (overwritten by a later quotation, or left in an old tab when the form was
// re-linked). GET lists them without changing anything; POST adds them back
// as new rows at the end of the tab.
export default async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) return res.status(405).json({ success: false, message: "Method not allowed." });
  const actor = await getUserFromRequest(req);
  if (!actor) return res.status(401).json({ success: false, message: "Unauthorized." });
  const hasPermission = await isBoqAdmin(actor);
  if (!canGenerateBoq(actor, hasPermission)) {
    return res.status(403).json({ success: false, message: "Only selected BOQ admins can change the BOQ sheet." });
  }

  try {
    if (req.method === "GET") {
      const plan = await planBoqSheetRestore();
      return res.status(200).json({
        success: true,
        missing: plan.missing.map((q) => ({
          id: q.id,
          quotationNo: q.quotationNo,
          customerName: q.customerName,
          mobileNo: q.mobileNo,
          noOfFloors: q.noOfFloors,
          createdAt: q.createdAt,
        })),
        inSheet: plan.present.length + plan.linked.length + plan.inForm.length,
      });
    }

    const ids = Array.isArray(req.body?.ids) ? req.body.ids : null;
    const result = await restoreMissingBoqRows({ onlyIds: ids });
    if (result.restored.length || result.linked) {
      await createAuditLog({
        req,
        actor,
        entityType: "QUOTATION",
        entityId: "boq-sheet-rows",
        action: "BOQ_SHEET_ROWS_RESTORED",
        newValues: result,
        changedFields: ["sheet_row_key", "pending_sheet_row"],
      }).catch((err) => console.error("BOQ sheet restore audit failed:", err));
    }
    return res.status(200).json({ success: true, ...result });
  } catch (err) {
    console.error("BOQ sheet rows error:", err);
    return res.status(400).json({ success: false, message: err.message || "Failed to check the BOQ sheet." });
  }
}
