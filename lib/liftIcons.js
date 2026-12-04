// Picks the picture that matches a lift's door and cabin, as typed in the
// customer record (spellings vary: "COLLAPSABLE", "COLLASABLE", "TELISCOPIC"...).
// Icons live in public/lift-icons/.

const ICONS = {
  centreOpening: { file: "01-auto-door-centre-opening", label: "Auto door, centre opening" },
  sideOpening: { file: "02-auto-door-side-opening", label: "Auto door, side opening" },
  fullVision: { file: "03-auto-door-full-vision-glass", label: "Full vision glass auto door" },
  halfVision: { file: "04-auto-door-half-vision-glass", label: "Half vision glass auto door" },
  ssClad: { file: "05-ss-clad-auto-door", label: "SS clad auto door" },
  collapsibleMs: { file: "06-collapsible-gate-ms", label: "Collapsible gate" },
  collapsibleSs: { file: "07-collapsible-gate-ss", label: "SS collapsible gate" },
  swing: { file: "08-swing-door-small-vision", label: "Swing door" },
  manualTelescopic: { file: "09-manual-telescopic-door", label: "Manual telescopic door" },
  bedLift: { file: "10-hospital-bed-lift", label: "Hospital bed lift" },
  cabinSs: { file: "11-cabin-ss", label: "SS cabin" },
  cabinMs: { file: "12-cabin-ms-painted", label: "MS cabin" },
  cabinGold: { file: "13-cabin-ss-gold", label: "SS gold cabin" },
  cabinWood: { file: "14-cabin-wood", label: "Wood cabin" },
  fourPanel: { file: "15-auto-door-wide-vision-panels", label: "Auto door, 4 panel" },
};

const clean = (value) => String(value || "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();

function pickKey({ doorType, cabin, siteName }) {
  const door = clean(doorType);
  const cab = clean(cabin);
  const isSsCabin = /\bSS\b|STAINLESS/.test(cab) && !/GOLD/.test(cab);

  if (door) {
    if (/\bCOL+A/.test(door)) return /\bSS\b/.test(door) || isSsCabin ? "collapsibleSs" : "collapsibleMs";
    if (/SWING|SMALL VISION/.test(door)) return "swing";
    if (/TEL+[EI]S?COPIC|TELESCOPIC/.test(door) && !/AUTO/.test(door)) return "manualTelescopic";
    if (/FULL VISION/.test(door)) return "fullVision";
    if (/HALF VISION/.test(door)) return "halfVision";
    if (/CLAD/.test(door)) return "ssClad";
    if (/\b4\b|FOUR/.test(door)) return "fourPanel";
    if (/SIDE|TEL+[EI]S?COPIC|\bRS\b|\bLS\b/.test(door)) return "sideOpening";
    if (/AUTO/.test(door)) return /HOSPITAL/.test(clean(siteName)) ? "bedLift" : "centreOpening";
  }
  if (/GOLD/.test(cab)) return "cabinGold";
  if (/WOOD/.test(cab)) return "cabinWood";
  if (/\bMS\b/.test(cab)) return "cabinMs";
  if (isSsCabin) return "cabinSs";
  return "cabinSs";
}

export function liftIconFor(lift = {}) {
  const icon = ICONS[pickKey(lift)];
  return { src: `/lift-icons/${icon.file}.webp`, label: icon.label };
}

// One icon per kind of lift the customer has, most common first (at most `limit`).
export function liftIconsForLifts(lifts = [], limit = 3) {
  const counts = new Map();
  for (const lift of lifts) {
    const icon = liftIconFor(lift);
    const entry = counts.get(icon.src) || { ...icon, count: 0 };
    entry.count += 1;
    counts.set(icon.src, entry);
  }
  return [...counts.values()].sort((a, b) => b.count - a.count).slice(0, limit);
}
