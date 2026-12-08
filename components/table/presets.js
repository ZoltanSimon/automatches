// Site-specific column helpers, referenced from header attributes
// (data-compare="…", data-options="…"). Kept apart from the generic table code.
import { comparePositionsByDisplayOrder } from "../../classes/player-positions.js";
import { registerComparator, registerOptionAdapter } from "./registry.js";

// Pitch order (goalkeeper → defenders → midfielders → attackers), not A→Z.
registerComparator("position", comparePositionsByDisplayOrder);

// Generic labels ("Defender") overlap the specific roles, so they aren't offered.
const GENERIC_POSITIONS = new Set(["defender", "midfielder", "forward"]);
const POSITION_GROUPS = ["Goalkeeper", "Defender", "Midfielder", "Attacker"];

// [{ value: "left winger", label: "Left Winger", abbreviation: "LW", group: 3 }]
registerOptionAdapter("player-position-options", (items) => items
  .filter((option) => !GENERIC_POSITIONS.has(String(option.value).toLowerCase()) && POSITION_GROUPS[option.group])
  .map((option) => ({
    value: option.label,
    label: option.abbreviation || option.label,
    title: option.label,
    group: POSITION_GROUPS[option.group],
  })));

// [{ id: "6", name: "Brazil" }]
registerOptionAdapter("player-nation-options", (items) => items
  .filter((nation) => nation.name)
  .map((nation) => ({ value: nation.name, label: nation.name, icon: `/images/logos/${nation.id}.png` })));
