import { getUserFromRequest } from "@/lib/auth";
import { query } from "@/lib/db";
import { getCustomerIdsForUser } from "@/lib/customerAccounts";

// The technician's signature picture for one of the customer's own tickets —
// loaded only when they open it, so lists stay small and fast.
export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ success: false, message: "Method not allowed." });
  const actor = await getUserFromRequest(req);
  if (!actor || actor.role !== "customer") {
    return res.status(403).json({ success: false, message: "Customer access required." });
  }
  const complaintId = String(req.query.complaintId || "");
  if (!complaintId) return res.status(400).json({ success: false, message: "Ticket is required." });

  try {
    const customerIds = await getCustomerIdsForUser(actor.id);
    if (!customerIds.length) return res.status(404).json({ success: false, message: "Signature not found." });
    const result = await query(
      `SELECT t.signature_image
         FROM technician_job_completions t
         JOIN complaints c ON c.id = t.complaint_id
        WHERE t.complaint_id::text = $1 AND c.customer_id = ANY($2::uuid[]) AND t.signature_image IS NOT NULL
        ORDER BY t.completed_at DESC NULLS LAST
        LIMIT 1`,
      [complaintId, customerIds]
    );
    if (!result.rows[0]) return res.status(404).json({ success: false, message: "Signature not found." });
    // A signature never changes once given: let the phone keep it.
    res.setHeader("Cache-Control", "private, max-age=86400");
    return res.status(200).json({ success: true, signatureImage: result.rows[0].signature_image });
  } catch (err) {
    console.error("Customer signature error:", err);
    return res.status(400).json({ success: false, message: "Couldn't load the signature." });
  }
}
