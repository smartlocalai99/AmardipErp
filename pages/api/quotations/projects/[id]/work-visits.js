import { getUserFromRequest } from "@/lib/auth";
import { isBoqAdmin } from "@/lib/quotationPermissions";
import { getProjectWorkVisits } from "@/lib/projectChecklistStore";

// The erection checklist's visit-by-visit time for one project (who checked
// in when, which step they saved at what %, and how long it took) — for the
// admin's view. Same people who can see the projects list.
export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ success: false, message: "Method not allowed." });
  const actor = await getUserFromRequest(req);
  if (!actor) return res.status(401).json({ success: false, message: "Unauthorized." });
  const hasPermission = await isBoqAdmin(actor);
  if (!["superadmin", "front_office"].includes(actor.role) && !hasPermission) {
    return res.status(403).json({ success: false, message: "Unauthorized." });
  }

  try {
    const visits = await getProjectWorkVisits(req.query.id);
    return res.status(200).json({ success: true, visits });
  } catch (err) {
    console.error("Project work visits error:", err);
    return res.status(400).json({ success: false, message: "Couldn't load the visits for this project." });
  }
}
