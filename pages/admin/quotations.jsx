import { getUserFromRequest } from "@/lib/auth";
import { listQuotations } from "@/lib/quotations";
import { PROJECT_CHECKLIST_PHASES, PROJECT_CHECKLIST_ITEMS, PHASE_ICON_KEYS, projectStepPercents, projectProgressPercent } from "@/lib/projectChecklist";
import PhaseIcon from "@/components/PhaseIcon";
import { formatJobDuration, minutesBetween } from "@/lib/jobDuration";
import { readableLocation } from "@/lib/location";
import { doorTypeForSheet } from "@/lib/boqSheetRows";
import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/router";

const typeOptions = {
  noOfFloors: ["G+1", "G+2", "G+3", "G+4", "G+5"],
  noOfPassenger: [6, 8, 10, 13, 18],
  doorType: ["MS FRAME COLLAPSIBLE GATE", "SS FRAME COLLAPSIBLE GATE", "MS SWING DOOR SMALL VISION", "SS SWING DOOR SMALL VISION", "MANUAL MS TELISCOPIC DOOR", "MANUAL SS TELISCOPIC DOOR", "MS CLAD AUTO DOOR", "SS CLAD AUTO DOOR", "SS HALF VISION GLASS AUTO DOOR", "SS FULL VISION GLASS AUTO DOOR", "MS HALF VISION GLASS AUTO DOOR", "MS FULL VISION GLASS AUTO DOOR"],
  cabinType: ["MS CABIN", "SS CABIN", "SS CABIN AUTO DOOR", "MS CABIN AUTO DOOR"],
  motorType: ["GEARED MOTOR", "GEAR LESS MOTOR"],
  headRoom: ["MACHINE ROOM", "MACHINE ROOM LESS"],
  doorOpening: ["600MM", "700MM", "800MM", "900MM", "1000MM", "1200MM"],
};

// Quotations whose price can be fetched again from the BOQ sheet (the API
// refuses accepted, rejected and converted ones).
const PRICE_REFRESH_STATUSES = new Set(["DRAFT", "BOQ_GENERATED", "CALCULATED", "SENT"]);

// Shown under Door Opening when the sheet's separate 900/1000 clad door
// price applies, so it's clear why a wider opening costs more.
function cladDoorPriceNote(doorType, doorOpening) {
  const sheetName = doorTypeForSheet(doorType, doorOpening);
  return sheetName !== doorType ? `Priced with the sheet's ${sheetName} rate.` : "";
}

const fieldLabels = {
  serialNo: "S.NO",
  name: "Customer Name",
  address: "Address",
  mobileNo: "Mobile No",
  wellWidth: "Wall Width",
  wellDepth: "Wall Depth",
  noOfFloors: "No. of Floors",
  noOfPassenger: "No. of Passenger",
  doorType: "Door Type",
  cabinType: "Cabin Type",
  motorType: "Motor Type",
  headRoom: "Head Room",
  doorOpening: "Door Opening",
};

const placeholders = {
  name: "Enter customer name",
  address: "Enter full address",
  mobileNo: "10-digit mobile number",
  wellWidth: "e.g. 1500",
  wellDepth: "e.g. 1500",
  noOfFloors: "Select no. of floors",
  noOfPassenger: "Select passenger capacity",
  doorType: "Select door type",
  cabinType: "Select cabin type",
  motorType: "Select motor type",
  headRoom: "Select head room",
  doorOpening: "Select door opening size",
};

const requiredFields = [
  "name",
  "mobileNo",
  "wellWidth",
  "wellDepth",
  "noOfFloors",
  "noOfPassenger",
  "doorType",
  "cabinType",
  "motorType",
  "headRoom",
  "doorOpening",
];

const initialForm = {
  serialNo: "",
  name: "",
  address: "",
  mobileNo: "",
  wellWidth: "",
  wellDepth: "",
  noOfFloors: "",
  noOfPassenger: "",
  doorType: "",
  cabinType: "",
  motorType: "",
  headRoom: "",
  doorOpening: "",
};

const INCH_TO_MM = 25.4;
const initialDimensionUnits = { wellWidth: "mm", wellDepth: "mm" };

function Spinner({ className = "h-4 w-4 border-2" }) {
  return <span className={`inline-block shrink-0 rounded-full border-white/40 border-t-white animate-spin ${className}`} />;
}

function formatRupees(value) {
  return Math.round(Number(value) || 0).toLocaleString("en-IN");
}

const DEFAULT_PAGE_SIZE = 25;

export async function getServerSideProps({ req }) {
  const user = await getUserFromRequest(req);
  if (!user) return { redirect: { destination: "/Adminlogin", permanent: false } };
  if (["customer", "worker", "storekeeper"].includes(user.role)) return { notFound: true };
  // Fetch the first page here so the list and the "+ Create" button (gated on
  // canGenerate) render correctly on the very first paint — no client-side
  // fetch-then-flip flash on every page load.
  let initialData = { quotations: [], total: 0, canGenerate: false };
  try {
    const result = await listQuotations({ actor: user, page: 1, pageSize: DEFAULT_PAGE_SIZE });
    initialData = { quotations: result.rows, total: result.total, canGenerate: result.canGenerate };
  } catch {
    // Fall back to an empty list; the client effect will retry on mount.
  }
  // Quotation/project rows carry raw Date objects (createdAt, onboardedAt,
  // etc.) straight from pg — Next.js's props serializer rejects those, so
  // round-tripping through JSON here (which turns each Date into its ISO
  // string, same as what the client-side fetch API path already returns)
  // is required, not optional.
  return { props: { user, initialData: JSON.parse(JSON.stringify(initialData)) } };
}

export default function QuotationsPage({ user, initialData }) {
  const router = useRouter();
  const [quotations, setQuotations] = useState(initialData.quotations);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(initialData.total);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const sentinelRef = useRef(null);
  const [canGenerate, setCanGenerate] = useState(initialData.canGenerate);
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState(initialForm);
  const [dimensionUnits, setDimensionUnits] = useState(initialDimensionUnits);
  const [formErrors, setFormErrors] = useState({});
  const [submitting, setSubmitting] = useState("");
  // quotationView holds the full quotation object to show in the View Quotation full-screen card
  const [quotationView, setQuotationView] = useState(null);
  const [boqView, setBoqView] = useState(null);
  const [activeTab, setActiveTab] = useState(router.query.tab === "projects" ? "projects" : "quotations");
  const [projects, setProjects] = useState([]);
  const [projectsTotal, setProjectsTotal] = useState(0);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [projectQuotation, setProjectQuotation] = useState(null);
  const [editQuotationTarget, setEditQuotationTarget] = useState(null);
  const [startProjectTarget, setStartProjectTarget] = useState(null);
  const [checklistProject, setChecklistProject] = useState(null);
  const [editProjectTarget, setEditProjectTarget] = useState(null);
  const projectsCacheRef = useRef(new Map());
  const projectsRequestRef = useRef(null);
  const projectsAbortRef = useRef(null);
  const fieldRefs = useRef({});
  // Guards against double-tap double-submits: React state updates (and the
  // `disabled` attribute they drive) land on the next render, which is too
  // slow to block a fast double-tap on mobile. A ref flips synchronously.
  const createInFlightRef = useRef(false);
  const priceRefreshInFlightRef = useRef(new Set());
  // Fast typing/paging can fire several requests at once; a slower older one
  // can resolve after a newer one and overwrite the list with stale data.
  // This counter makes only the most recently *sent* request allowed to win.
  const requestIdRef = useRef(0);
  const isFirstRunRef = useRef(true);

  async function fetchPage(pageNum, { append = false } = {}) {
    const requestId = ++requestIdRef.current;
    if (append) setLoadingMore(true); else setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ page: String(pageNum), pageSize: String(DEFAULT_PAGE_SIZE) });
      if (search) params.set("search", search);
      const res = await fetch(`/api/quotations?${params.toString()}`);
      const data = await res.json();
      if (requestId !== requestIdRef.current) return; // a newer request already landed
      if (!res.ok || !data.success) throw new Error(data.message || "Failed to load quotations");
      setQuotations((prev) => (append ? [...prev, ...(data.quotations || [])] : (data.quotations || [])));
      setTotal(data.total || 0);
      setCanGenerate(Boolean(data.canGenerate));
    } catch (err) {
      if (requestId === requestIdRef.current) setError(err.message);
    } finally {
      if (requestId === requestIdRef.current) { setLoading(false); setLoadingMore(false); }
    }
  }

  async function fetchProjects() {
    const cacheKey = search.trim().toLowerCase();
    const cached = projectsCacheRef.current.get(cacheKey);
    if (cached) {
      projectsAbortRef.current?.abort();
      projectsRequestRef.current = null;
      setProjects(cached.projects);
      setProjectsTotal(cached.total);
      setProjectsLoading(false);
      return;
    }
    if (projectsRequestRef.current === cacheKey) return;
    projectsRequestRef.current = cacheKey;
    projectsAbortRef.current?.abort();
    const controller = new AbortController();
    projectsAbortRef.current = controller;
    setProjectsLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ page: "1", pageSize: String(DEFAULT_PAGE_SIZE) });
      if (search) params.set("search", search);
      const res = await fetch(`/api/quotations/projects?${params.toString()}`, { signal: controller.signal });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.message || "Failed to load ongoing projects");
      const nextProjects = data.projects || [];
      const nextTotal = data.total || 0;
      projectsCacheRef.current.set(cacheKey, { projects: nextProjects, total: nextTotal });
      setProjects(nextProjects);
      setProjectsTotal(nextTotal);
    } catch (err) {
      if (err.name !== "AbortError") setError(err.message);
    } finally {
      const isCurrentRequest = projectsRequestRef.current === cacheKey && projectsAbortRef.current === controller;
      if (isCurrentRequest) {
        projectsRequestRef.current = null;
        projectsAbortRef.current = null;
        setProjectsLoading(false);
      }
    }
  }

  // Used by callers that need an immediate, first-page refresh (after
  // creating or updating a quotation) rather than waiting on the debounced
  // page-driven effect below.
  async function load() {
    if (page !== 1) {
      setPage(1);
    } else {
      await fetchPage(1, { append: false });
    }
  }

  useEffect(() => {
    // The server already fetched page 1 with no search filter — skip the
    // redundant duplicate request on first mount.
    if (isFirstRunRef.current) {
      isFirstRunRef.current = false;
      return;
    }
    const timer = setTimeout(() => fetchPage(page, { append: page > 1 }), 250);
    return () => clearTimeout(timer);
  }, [search, page]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (activeTab !== "projects") return undefined;
    const timer = setTimeout(() => fetchProjects(), 250);
    return () => clearTimeout(timer);
  }, [activeTab, search]); // eslint-disable-line react-hooks/exhaustive-deps

  // Loads the next 25 once the sentinel at the bottom of the list scrolls
  // into view — replaces a page-size dropdown + Previous/Next buttons.
  useEffect(() => {
    const hasMore = quotations.length < total;
    if (!hasMore || loading || loadingMore) return;
    const node = sentinelRef.current;
    if (!node) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) setPage((prev) => prev + 1);
      },
      { rootMargin: "200px" }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [quotations.length, total, loading, loadingMore]);

  // Auto-set serial number when creating form opens — uses the real total
  // count, not the current page's length, since the list is now paginated.
  useEffect(() => {
    if (!showCreate) return undefined;
    const timer = setTimeout(() => setForm((prev) => ({ ...prev, serialNo: String(total + 1) })), 0);
    return () => clearTimeout(timer);
  }, [showCreate]); // eslint-disable-line react-hooks/exhaustive-deps

  function updateForm(key, value) {
    setForm((current) => ({ ...current, [key]: value }));
    setFormErrors((current) => ({ ...current, [key]: "" }));
  }

  function registerField(key, node) {
    fieldRefs.current[key] = node;
  }

  function validateForm() {
    const nextErrors = {};
    requiredFields.forEach((key) => {
      if (!String(form[key] ?? "").trim()) nextErrors[key] = `${fieldLabels[key]} is required.`;
    });
    const digits = String(form.mobileNo || "").replace(/\D/g, "");
    if (form.mobileNo && digits.length !== 10) nextErrors.mobileNo = "Enter a valid 10-digit mobile number.";
    setFormErrors(nextErrors);
    const firstInvalid = requiredFields.find((key) => nextErrors[key]) || "mobileNo";
    if (Object.keys(nextErrors).length > 0) {
      fieldRefs.current[firstInvalid]?.scrollIntoView({ behavior: "smooth", block: "center" });
      fieldRefs.current[firstInvalid]?.focus?.();
      return false;
    }
    return true;
  }

  async function createQuotation() {
    if (createInFlightRef.current) return; // blocks a fast mobile double-tap
    setError("");
    if (!validateForm()) return;
    createInFlightRef.current = true;
    setSubmitting("generate");
    try {
      const payload = {
        ...form,
        wellWidth: dimensionUnits.wellWidth === "inches" ? Number(form.wellWidth) * INCH_TO_MM : form.wellWidth,
        wellDepth: dimensionUnits.wellDepth === "inches" ? Number(form.wellDepth) * INCH_TO_MM : form.wellDepth,
      };
      const createRes = await fetch("/api/quotations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const createData = await createRes.json();
      if (!createRes.ok || !createData.success) throw new Error(createData.message || "Failed to create quotation");

      // Price comes from the client's real "boq automation" Google Sheet — we
      // post the spec, the sheet's formulas calculate it, we read it back.
      // This is the customer-facing price quotation, not the (separate,
      // not-yet-built) detailed Bill of Quantities.
      setSubmitting("pricing");
      const priceRes = await fetch(`/api/quotations/${createData.quotation.id}/generate-boq`, {
        method: "POST",
      });
      const priceData = await priceRes.json();
      if (!priceRes.ok || !priceData.success) throw new Error(priceData.message || "Failed to get price from sheet");

      setForm(initialForm);
      setFormErrors({});
      setDimensionUnits(initialDimensionUnits);
      setShowCreate(false);
      setQuotationView(priceData.quotation);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting("");
      createInFlightRef.current = false;
    }
  }

  async function refreshPriceFromSheet(q) {
    const id = q.id;
    if (priceRefreshInFlightRef.current.has(id)) return; // blocks a fast mobile double-tap
    if (q.status !== "DRAFT") {
      const current = q.finalPrice ? `₹${formatRupees(q.finalPrice)}` : "the current price";
      const reshare = q.status === "SENT" ? " It goes back to BOQ_GENERATED, so share it again afterwards." : "";
      if (!window.confirm(`Get the latest price for ${q.quotationNo} from the BOQ sheet? It replaces ${current}.${reshare}`)) return;
    }
    priceRefreshInFlightRef.current.add(id);
    setError("");
    setSubmitting(`price-${id}`);
    try {
      const res = await fetch(`/api/quotations/${id}/generate-boq`, { method: "POST" });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.message || "Failed to get price from sheet");
      setQuotationView(data.quotation);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting("");
      priceRefreshInFlightRef.current.delete(id);
    }
  }

  // Open BOQ is its own simple screen — just the quotation number and the
  // full sheet row for that one quotation, nothing else.
  if (boqView) {
    return <BoqOnlyView quotation={boqView} onBack={() => setBoqView(null)} />;
  }

  // Full-screen view of the customer-facing quotation document.
  if (quotationView) {
    return (
      <QuotationViewCard
        quotation={quotationView}
        onBack={() => setQuotationView(null)}
        onOpenBoq={() => setBoqView(quotationView)}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#eef2f7] text-slate-900">
      {/* Header */}
      <div className="sticky top-0 z-20 bg-[#0a649d] px-4 pt-safe-top">
        <div className="flex items-center justify-between py-4">
          <div className="flex items-center gap-3">
            <Link href="/Admindashboard" className="h-9 w-9 rounded-xl bg-white/15 flex items-center justify-center active:bg-white/25 transition">
              <svg className="h-5 w-5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
              </svg>
            </Link>
            <div>
              <p className="text-[9px] font-black uppercase tracking-widest text-white/60">Amardip Lifts ERP</p>
              <h1 className="text-base font-black text-white leading-tight">Quotations & BOQ</h1>
            </div>
          </div>
          {canGenerate && (
            <button
              onClick={() => setShowCreate(true)}
              className="h-9 px-4 rounded-xl bg-white text-[#0a649d] text-xs font-black active:scale-95 transition shadow-sm"
            >
              + Create
            </button>
          )}
        </div>
      </div>

      <main className="p-4 space-y-4 max-w-2xl mx-auto">
        {/* Search & filters */}
        <input
          value={search}
          onChange={(e) => { setPage(1); setSearch(e.target.value); }}
          placeholder="Search by name, mobile, quotation no…"
          className="h-11 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-[#0a649d] transition"
        />
        <div className="grid grid-cols-2 gap-2 rounded-2xl bg-slate-200 p-1">
          {[{ key: "quotations", label: "Quotations" }, { key: "projects", label: "Ongoing Projects" }].map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => {
                setActiveTab(tab.key);
                router.replace({ pathname: router.pathname, query: tab.key === "projects" ? { tab: "projects" } : {} }, undefined, { shallow: true });
              }}
              className={`h-10 rounded-xl text-xs font-black transition ${activeTab === tab.key ? "bg-white text-[#0a649d] shadow-sm" : "text-slate-500"}`}
            >
              {tab.label}
            </button>
          ))}
        </div>
        {user.role === "superadmin" && (
          <Link className="flex h-10 items-center justify-center rounded-2xl border border-[#0a649d]/20 bg-white text-xs font-black text-[#0a649d]" href="/admin/boq-permissions">
            Manage BOQ Permissions
          </Link>
        )}

        {error && <p className="rounded-2xl border border-red-100 bg-red-50 p-3 text-xs font-bold text-red-700">{error}</p>}

        {activeTab === "projects" && canGenerate && <LegacyCustomerIdsNotice />}
        {activeTab === "quotations" && canGenerate && <MissingSheetQuotationsNotice />}

        {activeTab === "projects" ? (
          projectsLoading ? (
            <p className="rounded-3xl bg-white p-8 text-center text-xs font-bold text-slate-400">Loading ongoing projects…</p>
          ) : projects.length === 0 ? (
            <div className="rounded-3xl bg-white p-8 text-center shadow-sm">
              <p className="text-base font-black text-slate-900">No ongoing projects</p>
              <p className="mt-1 text-xs font-bold text-slate-400">Projects onboarded from accepted quotations will appear here.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {projects.map((project) => (
                <ProjectCard
                  key={project.id}
                  project={project}
                  onStartProject={setStartProjectTarget}
                  onOpenChecklist={setChecklistProject}
                  onEditProject={setEditProjectTarget}
                />
              ))}
            </div>
          )
        ) : loading ? (
          <p className="rounded-3xl bg-white p-8 text-center text-xs font-bold text-slate-400">Loading quotations…</p>
        ) : quotations.length === 0 ? (
          <div className="rounded-3xl bg-white p-8 text-center shadow-sm">
            <p className="text-base font-black text-slate-900">No quotations yet</p>
            <p className="mt-1 text-xs font-bold text-slate-400">Create your first lift quotation and share the price with your customer.</p>
            {canGenerate && (
              <button onClick={() => setShowCreate(true)} className="mt-4 h-10 rounded-2xl bg-[#0a649d] px-5 text-xs font-black text-white">
                Create Quotation
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {quotations.map((q, i) => (
              <QuotationCard
                key={q.id}
                quotation={q}
                index={i}
                canGenerate={canGenerate}
                busy={submitting === `price-${q.id}`}
                onRefreshPrice={() => refreshPriceFromSheet(q)}
                onViewQuotation={() => setQuotationView(q)}
                onOnboardProject={() => setProjectQuotation(q)}
                onOpenBoq={() => setBoqView(q)}
                onEditQuotation={() => setEditQuotationTarget(q)}
              />
            ))}
          </div>
        )}

        {activeTab === "projects" && !projectsLoading && projectsTotal > 0 && (
          <p className="text-center text-xs font-bold text-slate-500">Showing {projects.length} of {projectsTotal} ongoing projects</p>
        )}

        {!loading && total > 0 && (
          <>
            <p className="text-center text-xs font-bold text-slate-500">
              Loaded {quotations.length} of {total} quotations
            </p>
            <div ref={sentinelRef} className="flex items-center justify-center py-2">
              {loadingMore ? (
                <span className="text-xs font-bold text-slate-400">Loading more…</span>
              ) : quotations.length >= total ? (
                <span className="text-xs font-bold text-slate-300">You&apos;ve reached the end</span>
              ) : null}
            </div>
          </>
        )}
      </main>

      {/* Create Quotation Modal */}
      {showCreate && (
        <Modal title="Create Lift Quotation" onClose={() => !submitting && setShowCreate(false)}>
          <div className="pb-24 space-y-1">
            <QuotationSection title="Customer Details">
              {/* Serial no is auto-filled; show as read-only */}
              <div className="flex items-center gap-3 px-3 py-2 bg-slate-50 rounded-2xl border border-slate-200">
                <span className="text-[11px] font-black uppercase tracking-wide text-slate-400 w-16 shrink-0">S.No</span>
                <span className="text-sm font-black text-slate-700">{form.serialNo}</span>
              </div>
              <TextField fieldKey="name" required form={form} errors={formErrors} registerField={registerField} onChange={updateForm} />
              <TextField fieldKey="address" form={form} errors={formErrors} registerField={registerField} onChange={updateForm} />
              <TextField fieldKey="mobileNo" required form={form} errors={formErrors} registerField={registerField} onChange={updateForm} inputMode="tel" />
            </QuotationSection>
            <QuotationSection title="Wall Details">
              <DimensionField
                fieldKey="wellWidth"
                form={form}
                errors={formErrors}
                registerField={registerField}
                onChange={updateForm}
                unit={dimensionUnits.wellWidth}
                onUnitChange={(unit) => setDimensionUnits((current) => ({ ...current, wellWidth: unit }))}
              />
              <DimensionField
                fieldKey="wellDepth"
                form={form}
                errors={formErrors}
                registerField={registerField}
                onChange={updateForm}
                unit={dimensionUnits.wellDepth}
                onUnitChange={(unit) => setDimensionUnits((current) => ({ ...current, wellDepth: unit }))}
              />
              <SelectField fieldKey="noOfFloors" required form={form} errors={formErrors} registerField={registerField} onChange={updateForm} options={typeOptions.noOfFloors} />
              <SelectField fieldKey="noOfPassenger" required form={form} errors={formErrors} registerField={registerField} onChange={updateForm} options={typeOptions.noOfPassenger} />
            </QuotationSection>
            <QuotationSection title="Lift Specification">
              <SelectField fieldKey="doorType" required form={form} errors={formErrors} registerField={registerField} onChange={updateForm} options={typeOptions.doorType} />
              <SelectField fieldKey="cabinType" required form={form} errors={formErrors} registerField={registerField} onChange={updateForm} options={typeOptions.cabinType} />
              <SelectField fieldKey="motorType" required form={form} errors={formErrors} registerField={registerField} onChange={updateForm} options={typeOptions.motorType} />
              <SelectField fieldKey="headRoom" required form={form} errors={formErrors} registerField={registerField} onChange={updateForm} options={typeOptions.headRoom} />
              <SelectField fieldKey="doorOpening" required form={form} errors={formErrors} registerField={registerField} onChange={updateForm} options={typeOptions.doorOpening} hint={cladDoorPriceNote(form.doorType, form.doorOpening)} />
            </QuotationSection>
          </div>
          <div className="sticky bottom-0 -mx-4 -mb-4 border-t border-slate-100 bg-white/95 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] backdrop-blur">
            {error && <p className="mb-3 rounded-xl border border-red-100 bg-red-50 p-2.5 text-xs font-bold text-red-700">{error}</p>}
            {submitting === "pricing" && (
              <p className="mb-3 flex items-center justify-center gap-2 rounded-xl border border-sky-100 bg-sky-50 p-2.5 text-xs font-bold text-sky-700">
                <Spinner className="h-3.5 w-3.5 border-sky-200 border-t-sky-600" />
                Waiting for the sheet to calculate the price — this can take up to 10 seconds.
              </p>
            )}
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={Boolean(submitting)}
                onClick={() => setShowCreate(false)}
                className="h-12 rounded-2xl border-2 border-slate-200 text-sm font-black text-slate-700 disabled:opacity-50 active:scale-98 transition"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(submitting)}
                onClick={createQuotation}
                className="h-12 rounded-2xl bg-[#0a649d] text-sm font-black text-white disabled:opacity-50 active:scale-98 transition shadow-md flex items-center justify-center gap-2"
                style={{ background: submitting ? "#6b7280" : "linear-gradient(135deg, #073354, #0a649d)" }}
              >
                {Boolean(submitting) && <Spinner />}
                {submitting === "generate" ? "Creating…" : submitting === "pricing" ? "Getting Price…" : "Create Quotation"}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {editQuotationTarget && (
        <EditQuotationModal
          quotation={editQuotationTarget}
          onClose={() => setEditQuotationTarget(null)}
          onSuccess={(updated) => {
            setEditQuotationTarget(null);
            if (quotationView?.id === updated.id) setQuotationView(updated);
            load();
          }}
        />
      )}

      {projectQuotation && (
        <ProjectOnboardingModal
          quotation={projectQuotation}
          onClose={() => setProjectQuotation(null)}
          onSuccess={() => {
            setProjectQuotation(null);
            setActiveTab("projects");
            projectsCacheRef.current.clear();
            load();
            fetchProjects();
          }}
        />
      )}

      {startProjectTarget && (
        <StartProjectModal
          project={startProjectTarget}
          onClose={() => setStartProjectTarget(null)}
          onSuccess={() => {
            setStartProjectTarget(null);
            projectsCacheRef.current.clear();
            fetchProjects();
          }}
        />
      )}

      {checklistProject && (
        <ProjectChecklistModal
          project={checklistProject}
          onClose={() => setChecklistProject(null)}
        />
      )}

      {editProjectTarget && (
        <EditProjectModal
          project={editProjectTarget}
          onClose={() => setEditProjectTarget(null)}
          onSuccess={() => {
            setEditProjectTarget(null);
            projectsCacheRef.current.clear();
            fetchProjects();
          }}
        />
      )}

    </div>
  );
}

// ─── Open BOQ ────────────────────────────────────────────────────────────────
// Deliberately minimal: the quotation number on top, and nothing below it but
// that one quotation's full sheet row (every calculated cost column). No
// price document, no PDF, no onboarding — just the BOQ.
function BoqOnlyView({ quotation, onBack }) {
  const [rows, setRows] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError("");
      try {
        const res = await fetch(`/api/quotations/${quotation.id}/boq-row`);
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.message || "Failed to open BOQ");
        if (!cancelled) setRows(data.rows);
      } catch (err) {
        if (!cancelled) setError(err.message || "Failed to open BOQ");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [quotation.id]);

  return (
    <div className="min-h-screen bg-[#eef2f7]">
      <div className="sticky top-0 z-20 bg-[#0a649d] px-4 pt-safe-top">
        <div className="flex items-center gap-3 py-4">
          <button
            onClick={onBack}
            className="h-9 w-9 shrink-0 rounded-xl bg-white/15 flex items-center justify-center active:bg-white/25 transition"
          >
            <svg className="h-5 w-5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
            </svg>
          </button>
          <div className="min-w-0">
            <p className="text-[9px] font-black uppercase tracking-widest text-white/60">Full BOQ</p>
            <h1 className="truncate text-lg font-black text-white">{quotation.quotationNo}</h1>
          </div>
        </div>
      </div>

      <main className="mx-auto max-w-2xl p-4">
        {loading && (
          <p className="rounded-3xl bg-white p-8 text-center text-xs font-bold text-slate-400">Loading BOQ…</p>
        )}
        {error && (
          <p className="rounded-2xl border border-red-100 bg-red-50 p-3 text-xs font-bold text-red-700">{error}</p>
        )}
        {rows && (
          <div className="divide-y divide-slate-100 rounded-3xl border border-slate-200 bg-white p-4 shadow-sm">
            {rows.map(({ heading, value }, index) => (
              <div key={`${heading}-${index}`} className="flex items-center justify-between gap-3 py-3 text-sm">
                <span className="font-bold text-slate-500">{heading}</span>
                <span className="max-w-[55%] text-right font-black text-slate-900">{value || "—"}</span>
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}

// ─── Full-screen View Quotation Card ────────────────────────────────────────
// This is the customer-facing price quotation. "Open BOQ" is its own simple
// screen (see BoqOnlyView) with the full underlying sheet row.
// The quotation document remains available for review; project onboarding is
// handled from the quotation list so financial inputs stay explicit.
function QuotationViewCard({ quotation, onBack }) {

  const specs = [
    ["Wall Width", quotation.wellWidth],
    ["Wall Depth", quotation.wellDepth],
    ["Floors", quotation.noOfFloors],
    ["Passenger", quotation.noOfPassenger],
    ["Door Type", quotation.doorType],
    ["Cabin Type", quotation.cabinType],
    ["Motor Type", quotation.motorType],
    ["Head Room", quotation.headRoom],
    ["Door Opening", quotation.doorOpening],
  ];

  return (
    <div className="min-h-screen bg-[#eef2f7] flex flex-col print:bg-white">
      {/* Header */}
      <div className="sticky top-0 z-20 bg-[#0a649d] px-4 pt-safe-top print:hidden">
        <div className="flex items-center justify-between py-4">
          <button
            onClick={onBack}
            className="h-9 w-9 rounded-xl bg-white/15 flex items-center justify-center active:bg-white/25 transition"
          >
            <svg className="h-5 w-5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
            </svg>
          </button>
          <div className="text-center">
            <p className="text-[9px] font-black uppercase tracking-widest text-white/60">Quotation</p>
            <p className="text-sm font-black text-white">{quotation.quotationNo}</p>
          </div>
          <div className="h-9 w-9" />
        </div>
      </div>

      <main className="flex-1 p-4 max-w-2xl mx-auto w-full">
        <div className="rounded-3xl bg-white shadow-sm overflow-hidden" style={{ boxShadow: "0 4px 24px rgba(15,23,42,0.10)" }}>
          {/* Company header */}
          <div className="px-6 pt-6 pb-5 border-b border-slate-100" style={{ background: "linear-gradient(135deg, #04182b 0%, #073354 60%, #0a649d 100%)" }}>
            <div className="flex items-start justify-between gap-4">
              <div className="relative h-14 w-14 rounded-2xl overflow-hidden bg-white border-2 border-white/30 shadow-lg shrink-0">
                <Image src="/adlogo.png" alt="Amardip" fill className="object-contain p-1" sizes="56px" />
              </div>
              <div className="flex-1 min-w-0">
                <h1 className="text-base font-black text-white leading-tight">Amardip Lifts</h1>
                <p className="text-[10px] text-white/60 font-bold mt-0.5">Amardip Elevators</p>
                <p className="text-[9px] text-white/40 mt-1 font-semibold tracking-wide">PRICE QUOTATION</p>
              </div>
              <div className="text-right shrink-0">
                <p className="text-[9px] font-bold text-white/50 uppercase">Date</p>
                <p className="text-[11px] font-black text-white">{new Date(quotation.createdAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}</p>
              </div>
            </div>
          </div>

          {/* Quotation meta */}
          <div className="px-6 py-4 bg-slate-50 border-b border-slate-100">
            <div className="grid grid-cols-2 gap-y-2 gap-x-4">
              <div>
                <p className="text-[9px] font-black uppercase tracking-wider text-slate-400">Quotation No</p>
                <p className="text-sm font-black text-[#0a649d] mt-0.5">{quotation.quotationNo}</p>
              </div>
              {quotation.serialNo && (
                <div>
                  <p className="text-[9px] font-black uppercase tracking-wider text-slate-400">S.No</p>
                  <p className="text-sm font-black text-slate-900 mt-0.5">{quotation.serialNo}</p>
                </div>
              )}
              <div>
                <p className="text-[9px] font-black uppercase tracking-wider text-slate-400">Customer</p>
                <p className="text-sm font-black text-slate-900 mt-0.5">{quotation.customerName}</p>
              </div>
              <div>
                <p className="text-[9px] font-black uppercase tracking-wider text-slate-400">Mobile</p>
                <p className="text-sm font-black text-slate-900 mt-0.5">{quotation.mobileNo}</p>
              </div>
              {quotation.address && (
                <div className="col-span-2">
                  <p className="text-[9px] font-black uppercase tracking-wider text-slate-400">Address</p>
                  <p className="text-xs font-bold text-slate-700 mt-0.5">{quotation.address}</p>
                </div>
              )}
            </div>
          </div>

          {/* Lift Specifications */}
          <div className="px-6 py-5">
            <h2 className="text-[10px] font-black uppercase tracking-widest text-[#0a649d] mb-3">Lift Specification</h2>
            <div className="space-y-0 divide-y divide-slate-50">
              {specs.map(([label, value]) => (
                <div key={label} className="flex items-center justify-between py-2.5">
                  <span className="text-[11px] font-bold text-slate-500">{label}</span>
                  <span className="text-[12px] font-black text-slate-900 text-right max-w-[55%]">{value || "—"}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Price */}
          <div className="mx-6 mb-5 rounded-2xl p-5" style={{ background: "linear-gradient(135deg, #04182b, #073354)" }}>
            <p className="text-[10px] font-black uppercase tracking-widest text-white/50 mb-1">Total Quoted Price</p>
            <p className="text-3xl font-black text-white">
              ₹{formatRupees(quotation.finalPrice ?? quotation.customerPrice)}
            </p>
            <p className="text-[9px] font-bold text-white/40 mt-1">Inclusive of taxes and installation</p>
          </div>

          {/* Terms */}
          <div className="px-6 pb-5">
            <h2 className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-2">Terms & Conditions</h2>
            <ul className="space-y-1.5 text-[11px] text-slate-500 font-medium">
              <li>• Payment as per agreed schedule with Amardip Lifts.</li>
              <li>• Price valid for 30 days from quotation date.</li>
              <li>• Installation subject to site readiness.</li>
              <li>• AMC terms applicable post warranty period.</li>
            </ul>
          </div>

          {/* Signature */}
          <div className="px-6 pb-6 border-t border-slate-100 pt-4 flex items-end justify-between">
            <div>
              <p className="text-[9px] font-bold text-slate-400 uppercase">For Amardip Lifts</p>
              <p className="text-[10px] font-black text-slate-700 mt-4">Authorized Signatory</p>
            </div>
            <div className="h-14 w-14 relative opacity-70">
              <Image src="/adlogo.png" alt="Amardip" fill className="object-contain" sizes="56px" />
            </div>
          </div>
        </div>

      </main>
    </div>
  );
}

// ─── Quotation List Card ──────────────────────────────────────────────────────
function QuotationCard({ quotation, index, canGenerate, busy, onRefreshPrice, onViewQuotation, onOnboardProject, onOpenBoq, onEditQuotation }) {
  const shareEnabled = quotation.status !== "DRAFT";
  const isConverted = quotation.status === "CONVERTED_TO_CUSTOMER" || quotation.status === "CONVERTED_TO_PROJECT";

  return (
    <div className="rounded-3xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-[9px] font-black text-slate-400 bg-slate-100 px-1.5 py-0.5 rounded-lg">#{index + 1}</span>
            <p className="text-sm font-black text-slate-900">{quotation.quotationNo}</p>
          </div>
          <p className="text-xs font-bold text-slate-700 mt-0.5">{quotation.customerName}</p>
          <p className="text-[10px] text-slate-400">{quotation.mobileNo}</p>
        </div>
        <span className="rounded-xl bg-blue-50 px-2.5 py-1 text-[10px] font-black text-blue-700 shrink-0">{quotation.status}</span>
      </div>
      {(quotation.createdByUsername || quotation.convertedByUsername) && (
        <p className="mt-1 text-[9.5px] font-semibold text-slate-400">
          {quotation.createdByUsername && `Created by @${quotation.createdByUsername}`}
          {quotation.createdByUsername && quotation.convertedByUsername && " · "}
          {quotation.convertedByUsername && `Converted by @${quotation.convertedByUsername}`}
        </p>
      )}
      <div className="mt-3 grid grid-cols-2 gap-1.5 text-[11px] font-bold text-slate-500">
        <p>Width: <span className="text-slate-800">{quotation.wellWidth}</span></p>
        <p>Depth: <span className="text-slate-800">{quotation.wellDepth}</span></p>
        <p>Floors: <span className="text-slate-800">{quotation.noOfFloors}</span></p>
        <p>Passenger: <span className="text-slate-800">{quotation.noOfPassenger}</span></p>
      </div>
      <p className="mt-2 text-[11px] text-slate-400 truncate">{quotation.doorType} · {quotation.cabinType}</p>
      <div className="mt-3 border-t border-slate-100 pt-3">
        <p className="text-sm font-black text-slate-900">{quotation.finalPrice ? `₹${formatRupees(quotation.finalPrice)}` : "—"}</p>
        <div className="mt-3 grid grid-cols-2 gap-2">
          {canGenerate && quotation.status === "DRAFT" && (
            <button
              onClick={onRefreshPrice}
              disabled={busy}
              className="col-span-2 h-10 flex items-center justify-center gap-1.5 rounded-xl bg-[#0a649d] text-xs font-bold text-white active:scale-95 transition disabled:opacity-70"
            >
              {busy && <Spinner className="h-3 w-3 border-white/40 border-t-white" />}
              {busy ? "Getting Price…" : "Get Price From Sheet"}
            </button>
          )}
          {shareEnabled && (
            <button
              onClick={onViewQuotation}
              className="h-10 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 active:scale-95 transition"
            >
              View Quotation
            </button>
          )}
          {canGenerate && !isConverted && (
            <button
              onClick={onEditQuotation}
              className="h-10 rounded-xl border border-[#0a649d] text-xs font-bold text-[#0a649d] active:scale-95 transition"
            >
              Edit Quotation
            </button>
          )}
          {canGenerate && shareEnabled && (
            <button
              onClick={onOpenBoq}
              className="h-10 rounded-xl bg-[#0a649d] text-[11px] font-black text-white active:scale-95 transition shadow-sm"
            >
              Open BOQ
            </button>
          )}
          {canGenerate && quotation.status !== "DRAFT" && PRICE_REFRESH_STATUSES.has(quotation.status) && (
            <button
              onClick={onRefreshPrice}
              disabled={busy}
              className="h-10 flex items-center justify-center gap-1 rounded-xl border border-[#0a649d] bg-white text-[11px] font-black text-[#0a649d] active:scale-95 transition disabled:opacity-70"
            >
              {busy && <Spinner className="h-3 w-3 border-[#0a649d]/30 border-t-[#0a649d]" />}
              {busy ? "Getting Price…" : "Refresh Price"}
            </button>
          )}
          {shareEnabled && (
            <Link
              href={`/admin/quotations/${quotation.id}/print`}
              className="col-span-2 h-10 rounded-xl border border-[#128C7E] text-[11px] font-black text-[#128C7E] active:scale-95 transition flex items-center justify-center gap-1.5"
            >
              <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="currentColor">
                <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" />
              </svg>
              Share Quotation
            </Link>
          )}
          {canGenerate && shareEnabled && quotation.status !== "CONVERTED_TO_PROJECT" && (
            <button
              onClick={onOnboardProject}
              className="col-span-2 h-10 rounded-xl bg-emerald-600 text-[11px] font-black text-white active:scale-95 transition shadow-sm"
            >
              Onboard Customer
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// Fixing a typo or a wrong spec used to mean scrapping the quotation and
// starting over — there was no edit path once it left DRAFT (which in
// practice was immediately, since creation auto-generates a price). This
// reuses the same field set as creation. A spec field (dimensions, floors,
// door/cabin/motor type, etc.) changing re-fetches price from the sheet
// server-side; a plain contact-detail fix doesn't touch price or status.
function EditQuotationModal({ quotation, onClose, onSuccess }) {
  const [form, setForm] = useState({
    serialNo: quotation.serialNo || "",
    name: quotation.customerName || "",
    address: quotation.address || "",
    mobileNo: quotation.mobileNo || "",
    wellWidth: quotation.wellWidth != null ? String(quotation.wellWidth) : "",
    wellDepth: quotation.wellDepth != null ? String(quotation.wellDepth) : "",
    noOfFloors: quotation.noOfFloors || "",
    noOfPassenger: quotation.noOfPassenger != null ? String(quotation.noOfPassenger) : "",
    doorType: quotation.doorType || "",
    cabinType: quotation.cabinType || "",
    motorType: quotation.motorType || "",
    headRoom: quotation.headRoom || "",
    doorOpening: quotation.doorOpening || "",
  });
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  function set(key, value) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function submit() {
    const digits = String(form.mobileNo || "").replace(/\D/g, "");
    if (!form.name.trim()) return setError("Enter the customer name.");
    if (digits.length !== 10) return setError("Enter a valid 10-digit mobile number.");
    if (!form.wellWidth || !form.wellDepth) return setError("Enter wall width and depth.");
    if (!form.noOfFloors || !form.noOfPassenger || !form.doorType || !form.cabinType || !form.motorType || !form.headRoom || !form.doorOpening) {
      return setError("Fill in every spec field.");
    }

    setSubmitting(true);
    setError("");
    try {
      const res = await fetch(`/api/quotations/${quotation.id}/edit`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.message || "Failed to update quotation");
      onSuccess(data.quotation);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  const selectClass = "h-12 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-[#0a649d] appearance-none";
  const inputClass = "h-12 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-[#0a649d]";
  const labelClass = "mb-1.5 block text-[11px] font-black uppercase tracking-wide text-slate-500";

  return (
    <Modal title="Edit Quotation" onClose={() => !submitting && onClose()}>
      <div className="space-y-4">
        <div className="rounded-2xl bg-slate-50 p-3">
          <p className="text-sm font-black text-slate-900">{quotation.quotationNo}</p>
          <p className="mt-0.5 text-xs font-bold text-slate-500">{quotation.status}</p>
        </div>

        <label className="block"><span className={labelClass}>S.NO</span><input type="text" value={form.serialNo} onChange={(e) => set("serialNo", e.target.value)} className={inputClass} /></label>
        <label className="block"><span className={labelClass}>Customer Name *</span><input type="text" value={form.name} onChange={(e) => set("name", e.target.value)} className={inputClass} /></label>
        <label className="block"><span className={labelClass}>Address</span><input type="text" value={form.address} onChange={(e) => set("address", e.target.value)} className={inputClass} /></label>
        <label className="block"><span className={labelClass}>Mobile No *</span><input type="text" inputMode="numeric" value={form.mobileNo} onChange={(e) => set("mobileNo", e.target.value)} className={inputClass} /></label>
        <label className="block"><span className={labelClass}>Wall Width (mm) *</span><input type="number" min="0" value={form.wellWidth} onChange={(e) => set("wellWidth", e.target.value)} className={inputClass} /></label>
        <label className="block"><span className={labelClass}>Wall Depth (mm) *</span><input type="number" min="0" value={form.wellDepth} onChange={(e) => set("wellDepth", e.target.value)} className={inputClass} /></label>
        <label className="block">
          <span className={labelClass}>No. of Floors *</span>
          <select value={form.noOfFloors} onChange={(e) => set("noOfFloors", e.target.value)} className={selectClass}>
            <option value="">Select no. of floors</option>
            {typeOptions.noOfFloors.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        </label>
        <label className="block">
          <span className={labelClass}>No. of Passenger *</span>
          <select value={form.noOfPassenger} onChange={(e) => set("noOfPassenger", e.target.value)} className={selectClass}>
            <option value="">Select passenger capacity</option>
            {typeOptions.noOfPassenger.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        </label>
        <label className="block">
          <span className={labelClass}>Door Type *</span>
          <select value={form.doorType} onChange={(e) => set("doorType", e.target.value)} className={selectClass}>
            <option value="">Select door type</option>
            {typeOptions.doorType.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        </label>
        <label className="block">
          <span className={labelClass}>Cabin Type *</span>
          <select value={form.cabinType} onChange={(e) => set("cabinType", e.target.value)} className={selectClass}>
            <option value="">Select cabin type</option>
            {typeOptions.cabinType.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        </label>
        <label className="block">
          <span className={labelClass}>Motor Type *</span>
          <select value={form.motorType} onChange={(e) => set("motorType", e.target.value)} className={selectClass}>
            <option value="">Select motor type</option>
            {typeOptions.motorType.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        </label>
        <label className="block">
          <span className={labelClass}>Head Room *</span>
          <select value={form.headRoom} onChange={(e) => set("headRoom", e.target.value)} className={selectClass}>
            <option value="">Select head room</option>
            {typeOptions.headRoom.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        </label>
        <label className="block">
          <span className={labelClass}>Door Opening *</span>
          <select value={form.doorOpening} onChange={(e) => set("doorOpening", e.target.value)} className={selectClass}>
            <option value="">Select door opening size</option>
            {typeOptions.doorOpening.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
          {cladDoorPriceNote(form.doorType, form.doorOpening) && (
            <span className="mt-1 block text-[10px] font-bold text-slate-500">{cladDoorPriceNote(form.doorType, form.doorOpening)}</span>
          )}
        </label>

        {error && <p className="rounded-xl border border-red-100 bg-red-50 p-3 text-xs font-bold text-red-700">{error}</p>}
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={onClose} disabled={submitting} className="h-12 rounded-2xl border-2 border-slate-200 text-sm font-black text-slate-700 disabled:opacity-50">Cancel</button>
          <button type="button" onClick={submit} disabled={submitting} className="h-12 rounded-2xl bg-[#0a649d] text-sm font-black text-white disabled:opacity-50">{submitting ? "Saving…" : "Save"}</button>
        </div>
      </div>
    </Modal>
  );
}

function ProjectCard({ project, onStartProject, onOpenChecklist, onEditProject }) {
  const canStart = project.source !== "google_sheet";
  const crewNames = (project.assignees || []).map((a) => a.name).join(" & ");
  const stepPercents = projectStepPercents(project);
  const completedKeys = new Set([...stepPercents].filter(([, p]) => p >= 100).map(([item]) => item));
  const completedCount = completedKeys.size;
  const totalSteps = PROJECT_CHECKLIST_ITEMS.length;
  const percent = projectProgressPercent(project);
  const isComplete = completedCount >= totalSteps;
  const isStarted = canStart && Boolean(project.startedAt);
  const activePhaseIndex = PROJECT_CHECKLIST_PHASES.findIndex((phase) => !phase.items.every((item) => completedKeys.has(item)));
  const currentPhase = PROJECT_CHECKLIST_PHASES[activePhaseIndex === -1 ? PROJECT_CHECKLIST_PHASES.length - 1 : activePhaseIndex];
  const currentPhaseIconKey = PHASE_ICON_KEYS[activePhaseIndex === -1 ? PHASE_ICON_KEYS.length - 1 : activePhaseIndex];

  return (
    <div
      onClick={isStarted ? () => onOpenChecklist(project) : undefined}
      className={`rounded-3xl border p-4 shadow-sm ${
        isStarted
          ? "cursor-pointer border-[#cfe8f7] bg-[#eaf5fc] transition hover:border-[#0a649d]/30"
          : "border-slate-200 bg-white"
      }`}
    >
      {isStarted ? (
        <div className="flex items-center gap-3.5">
          <div className={`flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl ${isComplete ? "bg-emerald-100/70" : "bg-white"}`}>
            <PhaseIcon phase={currentPhaseIconKey} state={isComplete ? "done" : "active"} size={56} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-2">
              <p className="truncate text-sm font-black text-slate-900">{project.customerName}</p>
              <span className={`shrink-0 rounded-xl px-2.5 py-1 text-[10px] font-black whitespace-nowrap ${isComplete ? "bg-emerald-50 text-emerald-700" : "bg-sky-50 text-[#0a649d]"}`}>
                {isComplete ? "COMPLETE" : `${percent}%`}
              </span>
            </div>
            <p className="mt-0.5 truncate text-[11px] font-bold text-slate-500">
              {isComplete ? "All phases complete" : currentPhase.phase}
            </p>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
              <div
                className={`h-full rounded-full transition-all ${isComplete ? "bg-emerald-500" : "bg-[#0a649d]"}`}
                style={{ width: `${percent}%` }}
              />
            </div>
          </div>
        </div>
      ) : (
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-black text-slate-900">{project.customerName}</p>
            <p className="mt-0.5 text-[11px] font-bold text-slate-500">{project.city || "City not listed"} · {project.mobileNo || "Number not listed"}</p>
          </div>
          <span className="shrink-0 rounded-xl bg-emerald-50 px-2.5 py-1 text-[10px] font-black text-emerald-700 whitespace-nowrap">
            ONGOING
          </span>
        </div>
      )}

      <div className="mt-4 grid grid-cols-3 gap-2 border-t border-slate-100 pt-3 text-[11px]">
        <div><p className="font-bold text-slate-400">Agreed</p><p className="mt-0.5 font-black text-slate-900">₹{formatRupees(project.agreedAmount)}</p></div>
        <div><p className="font-bold text-slate-400">Advance</p><p className="mt-0.5 font-black text-slate-900">₹{formatRupees(project.advanceAmount)}</p></div>
        <div><p className="font-bold text-slate-400">Balance</p><p className="mt-0.5 font-black text-emerald-700">₹{formatRupees(project.balanceAmount)}</p></div>
      </div>
      <div className="mt-3 flex items-center justify-between gap-2">
        <p className="text-[10px] font-bold text-slate-400">Onboarded {project.onboardedAt ? new Date(project.onboardedAt).toLocaleDateString("en-IN") : "—"}</p>
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onEditProject(project); }}
          className="shrink-0 text-[10px] font-black text-[#0a649d] underline underline-offset-2"
        >
          Edit
        </button>
      </div>

      {isStarted && (
        <div className="mt-3 flex items-center justify-between gap-2 rounded-2xl border border-white bg-white/80 px-3 py-2.5">
          <div className="min-w-0">
            <p className="truncate text-[11px] font-black text-[#0a649d]">Crew: {crewNames || "—"}</p>
            <p className="mt-0.5 text-[9.5px] font-bold text-slate-400">Started {new Date(project.startedAt).toLocaleDateString("en-IN")}</p>
          </div>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onStartProject(project); }}
            className="shrink-0 text-[10px] font-black text-[#0a649d] underline underline-offset-2"
          >
            Update crew
          </button>
        </div>
      )}

      {canStart && !project.startedAt && (
        <button
          type="button"
          onClick={() => onStartProject(project)}
          className="mt-3 h-11 w-full rounded-2xl bg-[#0a649d] text-xs font-black text-white active:scale-[0.98] transition"
        >
          Start Project
        </button>
      )}
    </div>
  );
}

function StartProjectModal({ project, onClose, onSuccess }) {
  const [technicians, setTechnicians] = useState([]);
  const [loadingTechnicians, setLoadingTechnicians] = useState(true);
  const [selectedIds, setSelectedIds] = useState(() => (project.assignees || []).map((a) => String(a.id)));
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const isReassign = Boolean(project.startedAt);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/users");
        const data = await res.json();
        if (active && data.success) {
          setTechnicians((data.users || []).filter((u) => u.role === "worker"));
        }
      } catch {
        // Leave the list empty — the error below still lets them retry.
      } finally {
        if (active) setLoadingTechnicians(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  function toggle(id) {
    const key = String(id);
    setSelectedIds((current) => (current.includes(key) ? current.filter((v) => v !== key) : [...current, key]));
  }

  async function submit() {
    if (selectedIds.length === 0) return setError("Pick at least one technician.");
    setSubmitting(true);
    setError("");
    try {
      const res = await fetch(`/api/quotations/projects/${project.id}/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ technicianUserIds: selectedIds }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.message || "Failed to start project");
      onSuccess();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal title={isReassign ? "Update Crew" : "Start Project"} onClose={() => !submitting && onClose()}>
      <div className="space-y-4">
        <div className="rounded-2xl bg-slate-50 p-3">
          <p className="text-sm font-black text-slate-900">{project.customerName}</p>
          <p className="mt-0.5 text-xs font-bold text-slate-500">{project.quotationNo}</p>
        </div>

        <div>
          <span className="mb-1.5 block text-[11px] font-black uppercase tracking-wide text-slate-500">
            Assign Technicians *
          </span>
          {loadingTechnicians ? (
            <p className="rounded-2xl border border-slate-200 bg-white p-4 text-center text-xs font-bold text-slate-400">Loading technicians…</p>
          ) : technicians.length === 0 ? (
            <p className="rounded-2xl border border-slate-200 bg-white p-4 text-center text-xs font-bold text-slate-400">No technicians found.</p>
          ) : (
            <div className="max-h-64 space-y-1.5 overflow-y-auto rounded-2xl border border-slate-200 p-1.5">
              {technicians.map((tech) => {
                const checked = selectedIds.includes(String(tech.id));
                return (
                  <label
                    key={tech.id}
                    className={`flex items-center gap-3 rounded-xl px-3 py-2.5 transition ${checked ? "bg-sky-50" : "hover:bg-slate-50"}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggle(tech.id)}
                      className="h-4 w-4 accent-[#0a649d]"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-bold text-slate-800">{tech.name}</span>
                      {tech.phone && <span className="block text-[10px] font-semibold text-slate-400">{tech.phone}</span>}
                    </span>
                  </label>
                );
              })}
            </div>
          )}
        </div>

        {error && <p className="rounded-xl border border-red-100 bg-red-50 p-3 text-xs font-bold text-red-700">{error}</p>}

        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={onClose} disabled={submitting} className="h-12 rounded-2xl border-2 border-slate-200 text-sm font-black text-slate-700 disabled:opacity-50">Cancel</button>
          <button type="button" onClick={submit} disabled={submitting} className="h-12 rounded-2xl bg-[#0a649d] text-sm font-black text-white disabled:opacity-50">
            {submitting ? "Saving…" : isReassign ? "Update Crew" : "Start Project"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// A legacy "ONGOING" sheet row (project.source === "google_sheet") has no
// real project record yet — saving here adopts it into one (unlocking
// Start/checklist for it, same as any quotation-onboarded project). A
// project that's already real just gets its details updated in place.
// Either way, edited customer details sync back to the row's own line in
// the ONGOING sheet server-side, best-effort.
function EditProjectModal({ project, onClose, onSuccess }) {
  const isLegacy = project.source === "google_sheet";
  const [customerName, setCustomerName] = useState(project.customerName || "");
  const [mobileNo, setMobileNo] = useState(project.mobileNo || "");
  const [address, setAddress] = useState(project.address || "");
  const [city, setCity] = useState(project.city || "");
  const [agreedAmount, setAgreedAmount] = useState(project.agreedAmount ? String(project.agreedAmount) : "");
  const [advanceAmount, setAdvanceAmount] = useState(project.advanceAmount ? String(project.advanceAmount) : "");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function submit() {
    const agreed = Number(agreedAmount);
    const advance = advanceAmount === "" ? 0 : Number(advanceAmount);
    if (!customerName.trim()) return setError("Enter the customer name.");
    if (!agreedAmount || !Number.isFinite(agreed) || agreed <= 0) return setError("Enter the agreed amount.");
    if (!Number.isFinite(advance) || advance < 0) return setError("Advance amount must be zero or greater.");
    if (advance > agreed) return setError("Advance cannot be greater than agreed amount.");

    setSubmitting(true);
    setError("");
    try {
      const url = isLegacy ? "/api/quotations/projects/adopt" : `/api/quotations/projects/${project.id}/edit`;
      const body = isLegacy
        ? { customerName, mobileNo, address, city, agreedAmount: agreed, advanceAmount: advance, googleSheetRow: project.googleSheetRow }
        : { customerName, mobileNo, address, city, agreedAmount: agreed, advanceAmount: advance };
      const res = await fetch(url, {
        method: isLegacy ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.message || "Failed to save changes");
      onSuccess();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal title={isLegacy ? "Adopt & Edit Project" : "Edit Project"} onClose={() => !submitting && onClose()}>
      <div className="space-y-4">
        {isLegacy && (
          <p className="rounded-2xl border border-amber-100 bg-amber-50 p-3 text-xs font-bold text-amber-800">
            This is an older project from the ONGOING sheet with no crew/checklist tracking yet. Saving brings it into the app so you can start it and manage it like any other project.
          </p>
        )}
        <label className="block"><span className="mb-1.5 block text-[11px] font-black uppercase tracking-wide text-slate-500">Customer Name *</span><input type="text" value={customerName} onChange={(e) => setCustomerName(e.target.value)} className="h-12 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-[#0a649d]" /></label>
        <label className="block"><span className="mb-1.5 block text-[11px] font-black uppercase tracking-wide text-slate-500">Mobile No</span><input type="text" value={mobileNo} onChange={(e) => setMobileNo(e.target.value)} className="h-12 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-[#0a649d]" /></label>
        <label className="block"><span className="mb-1.5 block text-[11px] font-black uppercase tracking-wide text-slate-500">Address</span><input type="text" value={address} onChange={(e) => setAddress(e.target.value)} className="h-12 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-[#0a649d]" /></label>
        <label className="block"><span className="mb-1.5 block text-[11px] font-black uppercase tracking-wide text-slate-500">City</span><input type="text" value={city} onChange={(e) => setCity(e.target.value)} className="h-12 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-[#0a649d]" /></label>
        <label className="block"><span className="mb-1.5 block text-[11px] font-black uppercase tracking-wide text-slate-500">Agreed Amount *</span><input type="number" min="0" value={agreedAmount} onChange={(e) => setAgreedAmount(e.target.value)} placeholder="Enter agreed amount" className="h-12 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-[#0a649d]" /></label>
        <label className="block"><span className="mb-1.5 block text-[11px] font-black uppercase tracking-wide text-slate-500">Advance (optional)</span><input type="number" min="0" value={advanceAmount} onChange={(e) => setAdvanceAmount(e.target.value)} placeholder="Enter advance amount" className="h-12 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-[#0a649d]" /></label>
        {error && <p className="rounded-xl border border-red-100 bg-red-50 p-3 text-xs font-bold text-red-700">{error}</p>}
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={onClose} disabled={submitting} className="h-12 rounded-2xl border-2 border-slate-200 text-sm font-black text-slate-700 disabled:opacity-50">Cancel</button>
          <button type="button" onClick={submit} disabled={submitting} className="h-12 rounded-2xl bg-[#0a649d] text-sm font-black text-white disabled:opacity-50">{submitting ? "Saving…" : "Save"}</button>
        </div>
      </div>
    </Modal>
  );
}

// Read-only for admin — the assigned technicians are the ones who mark
// steps done on site, from their own app. This just shows where things
// stand and who did what.
const shortDateTime = (value) => new Date(value).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true });
const mapLink = (lat, lng) => `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
const hasCoords = (row) => Number.isFinite(Number(row?.gpsLatitude)) && Number.isFinite(Number(row?.gpsLongitude)) && row.gpsLatitude !== null && row.gpsLongitude !== null;

function ProjectChecklistModal({ project, onClose }) {
  // "So far" crew time, refreshed every minute while the checklist is open.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  const completions = project.checklistCompletions || [];
  // Erection time: from each worker's GPS check-in until they save a step's
  // progress slider; summed per worker and per step on the server.
  const workCrew = project.work?.crew || [];
  const stepWorkByKey = new Map((project.work?.steps || []).map((step) => [step.itemKey, step]));
  const stepPercents = projectStepPercents(project);
  const completedByKey = new Map(completions.map((c) => [c.itemKey, c]));
  const completedCount = [...stepPercents.values()].filter((p) => p >= 100).length;
  const halfCount = [...stepPercents.values()].filter((p) => p === 50).length;
  const totalSteps = PROJECT_CHECKLIST_ITEMS.length;
  const percent = projectProgressPercent(project);
  const nextItemKey = PROJECT_CHECKLIST_ITEMS.find((item) => stepPercents.get(item) < 100) || null;
  const isComplete = completedCount >= totalSteps;

  return (
    <Modal title="Installation Checklist" onClose={onClose}>
      <div className="space-y-5">
        <div className="rounded-2xl bg-slate-50 p-3">
          <p className="text-sm font-black text-slate-900">{project.customerName}</p>
          <p className="mt-0.5 text-xs font-bold text-slate-500">{project.quotationNo}</p>
          <div className="mt-3 flex items-center justify-between gap-2">
            <span className={`text-[11px] font-black ${isComplete ? "text-emerald-700" : "text-[#0a649d]"}`}>
              {isComplete ? "All steps complete" : `${completedCount}/${totalSteps} steps done${halfCount ? `, ${halfCount} half done` : ""}`}
            </span>
            <span className="text-[11px] font-black text-slate-500">{percent}%</span>
          </div>
          <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-200">
            <div
              className={`h-full rounded-full transition-all ${isComplete ? "bg-emerald-500" : "bg-[#0a649d]"}`}
              style={{ width: `${percent}%` }}
            />
          </div>
          <p className="mt-2 text-[9.5px] font-semibold text-slate-400">Saved by the crew on site with GPS — view only here.</p>
        </div>

        <div className="rounded-2xl border border-slate-100 bg-white p-3">
          <p className="text-xs font-black text-slate-700">Time on site</p>
          <p className="text-[10px] font-semibold text-slate-400">From each GPS check-in until that worker saves a step.</p>
          {workCrew.length === 0 ? (
            <p className="mt-2 text-[11px] font-semibold text-slate-400">Nobody has checked in at site yet.</p>
          ) : (
            <div className="mt-2 space-y-1.5">
              {workCrew.map((worker) => {
                const running = worker.activeSince ? minutesBetween(worker.activeSince, now) || 0 : 0;
                return (
                  <div key={worker.userId} className="flex items-start justify-between gap-3 text-[11px]">
                    <div className="min-w-0">
                      <p className="font-black text-slate-800">{worker.name || "Technician"}</p>
                      {worker.activeSince ? (
                        <p className="font-semibold text-emerald-700">
                          On site since {shortDateTime(worker.activeSince)}
                          {readableLocation(worker.activeAddress) && `, ${readableLocation(worker.activeAddress)}`}
                        </p>
                      ) : (
                        <p className="font-semibold text-slate-400">Not checked in</p>
                      )}
                    </div>
                    <p className="shrink-0 font-black tabular-nums text-slate-700">{formatJobDuration(worker.minutes + running) || "0m"}</p>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {PROJECT_CHECKLIST_PHASES.map((phase, phaseIndex) => {
          const phaseDone = phase.items.filter((item) => completedByKey.has(item)).length;
          const phaseState = phaseDone >= phase.items.length ? "done" : phase.items.includes(nextItemKey) ? "active" : "locked";
          return (
            <div key={phase.phase}>
              <div className="mb-2 flex items-center gap-3 px-1">
                <div className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${
                  phaseState === "done" ? "bg-emerald-50" : phaseState === "active" ? "bg-sky-50" : "bg-slate-50"
                }`}>
                  <PhaseIcon phase={PHASE_ICON_KEYS[phaseIndex]} state={phaseState} size={36} />
                </div>
                <div className="min-w-0 flex-1">
                  <h3 className="truncate text-xs font-black text-slate-700">{phase.phase}</h3>
                  <p className="text-[10px] font-bold text-slate-400">{phaseDone}/{phase.items.length} steps</p>
                </div>
                {phaseState === "active" && (
                  <span className="shrink-0 rounded-lg bg-[#0a649d] px-2 py-0.5 text-[9px] font-black uppercase text-white">
                    Next
                  </span>
                )}
              </div>
              <div className="space-y-1">
                {phase.items.map((item) => {
                  const completion = completedByKey.get(item);
                  const stepPercent = stepPercents.get(item);
                  const stepWork = stepWorkByKey.get(item);
                  const checked = stepPercent >= 100;
                  const isNext = item === nextItemKey;
                  const who = stepWork?.updatedByName
                    || completion?.completedByName
                    || (completion?.completedByUsername ? `@${completion.completedByUsername}` : null);
                  const when = stepWork?.updatedAt || completion?.completedAt || null;
                  const place = stepWork && hasCoords(stepWork) ? stepWork : completion && hasCoords(completion) ? completion : null;
                  const worked = formatJobDuration(stepWork?.minutes);
                  return (
                    <div
                      key={item}
                      className={`rounded-xl border px-3 py-2.5 ${
                        checked
                          ? "border-emerald-100 bg-emerald-50/60"
                          : stepPercent === 50
                          ? "border-amber-100 bg-amber-50/60"
                          : isNext
                          ? "border-[#0a649d] bg-sky-50/60"
                          : "border-slate-100 bg-white"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <span className={`min-w-0 text-xs font-bold ${checked ? "text-emerald-800" : "text-slate-700"}`}>{item}</span>
                        <span
                          className={`shrink-0 rounded-lg px-2 py-0.5 text-[10px] font-black tabular-nums ${
                            checked ? "bg-emerald-100 text-emerald-800" : stepPercent === 50 ? "bg-amber-100 text-amber-800" : isNext ? "bg-[#0a649d] text-white" : "bg-slate-100 text-slate-500"
                          }`}
                        >
                          {isNext && stepPercent === 0 ? "Next" : `${stepPercent}%`}
                        </span>
                      </div>
                      <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-slate-200/70">
                        <div className={`h-full rounded-full ${checked ? "bg-emerald-500" : "bg-amber-400"}`} style={{ width: `${stepPercent}%` }} />
                      </div>
                      {who && when && (
                        <p className="mt-1 text-[10px] font-semibold text-slate-400">
                          {who}, {shortDateTime(when)}
                          {place && (
                            <>
                              {" · "}
                              <a href={mapLink(place.gpsLatitude, place.gpsLongitude)} target="_blank" rel="noreferrer" className="font-bold text-[#0a649d] underline">
                                {readableLocation(place.gpsAddress) || "View on map"}
                              </a>
                            </>
                          )}
                          {worked && ` · ${worked} worked`}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

function ProjectOnboardingModal({ quotation, onClose, onSuccess }) {
  const [agreedAmount, setAgreedAmount] = useState("");
  const [advanceAmount, setAdvanceAmount] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function submit() {
    const agreed = Number(agreedAmount);
    const advance = advanceAmount === "" ? 0 : Number(advanceAmount);
    if (!agreedAmount || !Number.isFinite(agreed) || agreed <= 0) return setError("Enter the agreed amount.");
    if (!Number.isFinite(advance) || advance < 0) return setError("Advance amount must be zero or greater.");
    if (advance > agreed) return setError("Advance cannot be greater than agreed amount.");
    setSubmitting(true);
    setError("");
    try {
      const res = await fetch(`/api/quotations/${quotation.id}/onboard-project`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agreedAmount: agreed, advanceAmount: advance }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.message || "Failed to onboard project");
      onSuccess();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal title="Onboard Customer" onClose={() => !submitting && onClose()}>
      <div className="space-y-4">
        <div className="rounded-2xl bg-slate-50 p-3">
          <p className="text-sm font-black text-slate-900">{quotation.customerName}</p>
          <p className="mt-0.5 text-xs font-bold text-slate-500">{quotation.quotationNo}</p>
        </div>
        <label className="block"><span className="mb-1.5 block text-[11px] font-black uppercase tracking-wide text-slate-500">Agreed Amount *</span><input type="number" min="0" value={agreedAmount} onChange={(e) => setAgreedAmount(e.target.value)} placeholder="Enter agreed amount" className="h-12 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-[#0a649d]" /></label>
        <label className="block"><span className="mb-1.5 block text-[11px] font-black uppercase tracking-wide text-slate-500">Advance (optional)</span><input type="number" min="0" value={advanceAmount} onChange={(e) => setAdvanceAmount(e.target.value)} placeholder="Enter advance amount" className="h-12 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-[#0a649d]" /></label>
        {error && <p className="rounded-xl border border-red-100 bg-red-50 p-3 text-xs font-bold text-red-700">{error}</p>}
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={onClose} disabled={submitting} className="h-12 rounded-2xl border-2 border-slate-200 text-sm font-black text-slate-700 disabled:opacity-50">Cancel</button>
          <button type="button" onClick={submit} disabled={submitting} className="h-12 rounded-2xl bg-emerald-600 text-sm font-black text-white disabled:opacity-50">{submitting ? "Onboarding…" : "Onboard Customer"}</button>
        </div>
      </div>
    </Modal>
  );
}

function QuotationSection({ title, children }) {
  return (
    <section className="mb-5 space-y-3">
      <h3 className="text-[10px] font-black uppercase tracking-widest text-[#0a649d] pt-2">{title}</h3>
      {children}
    </section>
  );
}

function TextField({ fieldKey, required = false, helper = "", inputMode, form, errors, registerField, onChange }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[11px] font-black uppercase tracking-wide text-slate-500">
        {fieldLabels[fieldKey]} {required && <span className="text-red-500">*</span>}
      </span>
      <input
        ref={(node) => registerField(fieldKey, node)}
        value={form[fieldKey]}
        inputMode={inputMode}
        onChange={(e) => onChange(fieldKey, e.target.value)}
        placeholder={placeholders[fieldKey] || `Enter ${fieldLabels[fieldKey]}`}
        className={`h-12 w-full rounded-2xl border px-4 text-sm outline-none focus:border-[#0a649d] focus:shadow-[0_0_0_3px_rgba(10,100,157,0.08)] transition ${errors[fieldKey] ? "border-red-300 bg-red-50" : "border-slate-200 bg-white"}`}
      />
      {helper && <span className="mt-1 block text-[10px] font-semibold text-slate-400">{helper}</span>}
      {errors[fieldKey] && <span className="mt-1 block text-[10px] font-bold text-red-600">{errors[fieldKey]}</span>}
    </label>
  );
}

// Numeric-keypad dimension input (Wall Width / Wall Depth) with an mm/inches
// unit toggle — defaults to mm, matching the sheet's existing data.
function DimensionField({ fieldKey, form, errors, registerField, onChange, unit, onUnitChange }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[11px] font-black uppercase tracking-wide text-slate-500">
        {fieldLabels[fieldKey]} <span className="text-red-500">*</span>
      </span>
      <div className="flex gap-2">
        <input
          ref={(node) => registerField(fieldKey, node)}
          value={form[fieldKey]}
          type="text"
          inputMode="decimal"
          onChange={(e) => {
            const value = e.target.value;
            if (/^\d*\.?\d*$/.test(value)) onChange(fieldKey, value);
          }}
          placeholder={placeholders[fieldKey]}
          className={`h-12 min-w-0 flex-1 rounded-2xl border px-4 text-sm outline-none focus:border-[#0a649d] focus:shadow-[0_0_0_3px_rgba(10,100,157,0.08)] transition ${errors[fieldKey] ? "border-red-300 bg-red-50" : "border-slate-200 bg-white"}`}
        />
        <select
          value={unit}
          onChange={(e) => onUnitChange(e.target.value)}
          className="h-12 w-24 shrink-0 rounded-2xl border border-slate-200 bg-white px-2 text-sm font-bold text-slate-700 outline-none focus:border-[#0a649d] transition"
        >
          <option value="mm">mm</option>
          <option value="inches">inches</option>
        </select>
      </div>
      {errors[fieldKey] && <span className="mt-1 block text-[10px] font-bold text-red-600">{errors[fieldKey]}</span>}
    </label>
  );
}

function SelectField({ fieldKey, required = false, form, errors, registerField, onChange, options, hint = "" }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[11px] font-black uppercase tracking-wide text-slate-500">
        {fieldLabels[fieldKey]} {required && <span className="text-red-500">*</span>}
      </span>
      <select
        ref={(node) => registerField(fieldKey, node)}
        value={form[fieldKey]}
        onChange={(e) => onChange(fieldKey, e.target.value)}
        className={`h-12 w-full rounded-2xl border px-4 text-sm outline-none focus:border-[#0a649d] focus:shadow-[0_0_0_3px_rgba(10,100,157,0.08)] transition appearance-none ${errors[fieldKey] ? "border-red-300 bg-red-50" : "border-slate-200 bg-white"} ${form[fieldKey] ? "text-slate-900" : "text-slate-400"}`}
      >
        <option value="">{placeholders[fieldKey]}</option>
        {options.map((option) => (
          <option key={option} value={option}>{option}</option>
        ))}
      </select>
      {errors[fieldKey] && <span className="mt-1 block text-[10px] font-bold text-red-600">{errors[fieldKey]}</span>}
      {!errors[fieldKey] && hint && <span className="mt-1 block text-[10px] font-bold text-slate-500">{hint}</span>}
    </label>
  );
}

// ERP quotations that aren't in the BOQ sheet's "Form Responses 1" tab
// (overwritten by a later quotation, or left in "Old Form Responses 1" when
// the form was re-linked). Lists them and adds them back on request; hidden
// when every ERP quotation is in the sheet.
function MissingSheetQuotationsNotice() {
  const [missing, setMissing] = useState([]);
  const [selected, setSelected] = useState(() => new Set());
  const [status, setStatus] = useState("loading");
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    fetch("/api/quotations/sheet-rows")
      .then((res) => res.json())
      .then((data) => {
        if (!active) return;
        if (data.success) {
          const list = data.missing || [];
          setMissing(list);
          setSelected(new Set(list.map((q) => q.id)));
          setStatus("ready");
        } else {
          setStatus("hidden");
        }
      })
      .catch(() => active && setStatus("hidden"));
    return () => { active = false; };
  }, []);

  function toggle(id) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function restore() {
    const ids = missing.filter((q) => selected.has(q.id)).map((q) => q.id);
    if (!ids.length) return;
    if (!window.confirm(`Add ${ids.length} quotation${ids.length === 1 ? "" : "s"} back to the BOQ sheet as new rows at the end of "Form Responses 1"? Saved prices don't change.`)) return;
    setStatus("saving");
    setMessage("");
    try {
      const res = await fetch("/api/quotations/sheet-rows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.message || "Failed to add the quotations back");
      const added = (data.restored || []).filter((r) => r.row).length;
      setMessage(`Added ${added} quotation${added === 1 ? "" : "s"} back to the BOQ sheet.`);
      setMissing([]);
      setStatus("done");
    } catch (err) {
      setMessage(err.message);
      setStatus("ready");
    }
  }

  if (status === "done") {
    return <p className="rounded-2xl border border-emerald-100 bg-emerald-50 p-3 text-xs font-bold text-emerald-800">{message}</p>;
  }
  if (status === "loading" || status === "hidden" || missing.length === 0) return null;

  const count = missing.filter((q) => selected.has(q.id)).length;
  return (
    <div className="rounded-3xl border border-amber-200 bg-amber-50 p-4 space-y-3">
      <div>
        <p className="text-sm font-black text-amber-900">
          {missing.length} quotation{missing.length === 1 ? "" : "s"} from the ERP {missing.length === 1 ? "isn't" : "aren't"} in the BOQ sheet
        </p>
        <p className="mt-0.5 text-[11px] font-semibold text-amber-800">
          Not found in &ldquo;Form Responses 1&rdquo; &mdash; overwritten earlier, or left in the old responses tab when the form was re-linked. Untick any you don&apos;t want back.
        </p>
      </div>
      <ul className="max-h-64 space-y-1 overflow-y-auto rounded-2xl bg-white/70 p-2 text-[11px] font-semibold text-slate-700">
        {missing.map((q) => (
          <li key={q.id}>
            <label className="flex cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1">
              <input
                type="checkbox"
                checked={selected.has(q.id)}
                onChange={() => toggle(q.id)}
                className="h-4 w-4 shrink-0 accent-[#0a649d]"
              />
              <span className="min-w-0 flex-1 truncate">{q.customerName} &middot; {q.noOfFloors}</span>
              <span className="shrink-0 tabular-nums text-slate-400">{q.quotationNo}</span>
            </label>
          </li>
        ))}
      </ul>
      {message && <p className="text-[11px] font-bold text-red-700">{message}</p>}
      <button
        type="button"
        onClick={restore}
        disabled={status === "saving" || count === 0}
        className="h-10 w-full rounded-xl bg-[#0a649d] text-xs font-black text-white disabled:opacity-50"
      >
        {status === "saving" ? "Adding…" : `Add ${count} back to sheet`}
      </button>
    </div>
  );
}

// Customers onboarded before the client's ID format (e.g. 2620AG2) still
// carry the quotation number as their ID. Shows the planned new IDs and
// renames them in the ERP and the CUSTOMER_LIST sheet on request; hidden
// once there's nothing left to rename.
function LegacyCustomerIdsNotice() {
  const [renames, setRenames] = useState([]);
  const [status, setStatus] = useState("loading");
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    fetch("/api/quotations/customer-ids")
      .then((res) => res.json())
      .then((data) => {
        if (!active) return;
        if (data.success) {
          setRenames(data.renames || []);
          setStatus("ready");
        } else {
          setStatus("hidden");
        }
      })
      .catch(() => active && setStatus("hidden"));
    return () => { active = false; };
  }, []);

  async function apply() {
    if (!window.confirm(`Change ${renames.length} customer IDs in the ERP and the CUSTOMER_LIST sheet? Breakdown tickets and service visits keep their link.`)) return;
    setStatus("saving");
    try {
      const res = await fetch("/api/quotations/customer-ids", { method: "POST" });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.message || "Failed to update customer IDs");
      setMessage(data.sheetError || `Updated ${data.renames.length} customer IDs in the ERP and ${data.sheetCellsUpdated} in the sheet.`);
      setRenames([]);
      setStatus("done");
    } catch (err) {
      setMessage(err.message);
      setStatus("ready");
    }
  }

  if (status === "done") {
    return <p className="rounded-2xl border border-emerald-100 bg-emerald-50 p-3 text-xs font-bold text-emerald-800">{message}</p>;
  }
  if (status === "loading" || status === "hidden" || renames.length === 0) return null;

  return (
    <div className="rounded-3xl border border-amber-200 bg-amber-50 p-4 space-y-3">
      <div>
        <p className="text-sm font-black text-amber-900">{renames.length} customers still use a quotation number as their ID</p>
        <p className="mt-0.5 text-[11px] font-semibold text-amber-800">They&apos;ll get IDs in your format: year, lift number, door, motor, floors.</p>
      </div>
      <ul className="space-y-1 text-[11px] font-semibold text-slate-700">
        {renames.map((r) => (
          <li key={r.customerId} className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="min-w-0 truncate">{r.customerName}</span>
            <span className="tabular-nums">
              <span className="text-slate-400 line-through">{r.oldCode}</span>
              <span className="ml-2 font-black text-[#0a649d]">{r.newCode}</span>
            </span>
          </li>
        ))}
      </ul>
      {message && <p className="text-[11px] font-bold text-red-700">{message}</p>}
      <button
        type="button"
        onClick={apply}
        disabled={status === "saving"}
        className="h-10 w-full rounded-xl bg-[#0a649d] text-xs font-black text-white disabled:opacity-50"
      >
        {status === "saving" ? "Updating…" : "Update customer IDs"}
      </button>
    </div>
  );
}

function Modal({ title, children, onClose }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/60 p-0 sm:items-center sm:p-4">
      <div className="flex max-h-[92vh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl">
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-100 bg-white px-5 py-4">
          <h2 className="text-sm font-black text-slate-900">{title}</h2>
          <button onClick={onClose} className="h-8 w-8 rounded-full bg-slate-100 text-slate-600 font-black text-base flex items-center justify-center">✕</button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
      </div>
    </div>
  );
}

