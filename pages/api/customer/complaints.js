import { getUserFromRequest } from "@/lib/auth";
import { listComplaints } from "@/lib/complaints";
import { attachMaterialsToComplaints } from "@/lib/complaintMaterials";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ success: false, message: "Method not allowed." });
  }

  const actor = await getUserFromRequest(req);
  if (!actor || actor.role !== "customer") {
    return res.status(403).json({ success: false, message: "Customer access required." });
  }

  try {
    const result = await listComplaints({
      actor,
      customerOnly: true,
      page: req.query.page,
      pageSize: req.query.pageSize,
      filters: {
        search: req.query.search,
        status: req.query.status,
      },
      includeServiceRequests: req.query.includeServiceRequests === "true",
    });
    await attachMaterialsToComplaints(result.rows);
    // Signature pictures are large: the list only says whether there is one,
    // and the app fetches it when the customer opens that ticket.
    for (const row of result.rows) {
      if (row.jobCompletion?.signatureImage) {
        row.jobCompletion = { ...row.jobCompletion, signatureImage: null, hasSignature: true };
      }
    }
    return res.status(200).json({ success: true, complaints: result.rows, ...result });
  } catch (err) {
    console.error("Customer complaints error:", err);
    return res.status(400).json({ success: false, message: err.message || "Failed to load complaints." });
  }
}
