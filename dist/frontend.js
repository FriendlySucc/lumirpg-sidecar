// src/geometry.ts
var TILE_KINDS = [
  "room",
  "hallway",
  "street",
  "shop",
  "landmark",
  "settlement",
  "district",
  "region",
  "kingdom",
  "mountain",
  "water",
  "forest",
  "desert",
  "marsh",
  "ruin",
  "exit",
  "other"
];
var VALID_KINDS = new Set(TILE_KINDS);
var VALID_STATUSES = new Set([
  "current",
  "visited",
  "known",
  "rumored",
  "locked",
  "unexplored"
]);
var VALID_ROAD_KINDS = new Set([
  "road",
  "path",
  "door",
  "stairs",
  "transit",
  "sea_route"
]);
var REGION_PALETTE = [
  "#8b5a7c",
  "#4e7a8c",
  "#8c6f4e",
  "#5c7c5a",
  "#8c5a5a",
  "#5e648c",
  "#7c764e",
  "#4e7c71",
  "#7c5e8a",
  "#8a624a"
];
var PIN_PALETTE = [
  "#f59e0b",
  "#38bdf8",
  "#f472b6",
  "#4ade80",
  "#c084fc",
  "#fb7185",
  "#2dd4bf",
  "#facc15"
];
function hashString(input) {
  let h = 2166136261;
  for (let i = 0;i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function isValidHexColor(value) {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value.trim());
}
function defaultTileColor(tile, scale) {
  if (tile.status === "locked" || tile.status === "unexplored")
    return "#2e3142";
  if (isValidHexColor(tile.color))
    return tile.color.trim();
  switch (tile.kind) {
    case "water":
      return "#2c5473";
    case "mountain":
      return "#5c5a66";
    case "forest":
      return "#365947";
    case "desert":
      return "#8a734b";
    case "marsh":
      return "#475c52";
    case "ruin":
      return "#664a52";
    case "hallway":
    case "street":
      return "#3d4257";
    case "exit":
      return "#4c576e";
    case "shop":
      return "#5d4d6e";
    default:
      break;
  }
  if (scale === "world" || scale === "region") {
    const idx = hashString(tile.id || tile.name) % REGION_PALETTE.length;
    return REGION_PALETTE[idx];
  }
  return "#363c52";
}
function defaultPinColor(pin) {
  if (pin.isPlayer)
    return "#fef08a";
  if (isValidHexColor(pin.color))
    return pin.color.trim();
  return PIN_PALETTE[hashString(pin.name.toLowerCase()) % PIN_PALETTE.length];
}
function computeViewBox(tiles, padding = 8) {
  if (!tiles.length)
    return { x: -50, y: -50, w: 100, h: 100 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const t of tiles) {
    if (t.x < minX)
      minX = t.x;
    if (t.y < minY)
      minY = t.y;
    if (t.x + t.w > maxX)
      maxX = t.x + t.w;
    if (t.y + t.h > maxY)
      maxY = t.y + t.h;
  }
  const w = Math.max(40, maxX - minX + padding * 2);
  const h = Math.max(40, maxY - minY + padding * 2);
  return {
    x: minX - padding,
    y: minY - padding,
    w,
    h
  };
}
function findSharedEdge(a, b, eps = 0.5) {
  if (Math.abs(a.x + a.w - b.x) <= eps || Math.abs(b.x + b.w - a.x) <= eps) {
    const edgeX = Math.abs(a.x + a.w - b.x) <= eps ? a.x + a.w : a.x;
    const top = Math.max(a.y, b.y);
    const bottom = Math.min(a.y + a.h, b.y + b.h);
    if (bottom - top >= 2) {
      return {
        x1: edgeX,
        y1: top,
        x2: edgeX,
        y2: bottom,
        midX: edgeX,
        midY: (top + bottom) / 2,
        orientation: "vertical"
      };
    }
  }
  if (Math.abs(a.y + a.h - b.y) <= eps || Math.abs(b.y + b.h - a.y) <= eps) {
    const edgeY = Math.abs(a.y + a.h - b.y) <= eps ? a.y + a.h : a.y;
    const left = Math.max(a.x, b.x);
    const right = Math.min(a.x + a.w, b.x + b.w);
    if (right - left >= 2) {
      return {
        x1: left,
        y1: edgeY,
        x2: right,
        y2: edgeY,
        midX: (left + right) / 2,
        midY: edgeY,
        orientation: "horizontal"
      };
    }
  }
  return null;
}
function connectorSegment(a, b) {
  const ax = a.x + a.w / 2;
  const ay = a.y + a.h / 2;
  const bx = b.x + b.w / 2;
  const by = b.y + b.h / 2;
  return [ax, ay, bx, by];
}

// src/health-panel.ts
var SVG = "http://www.w3.org/2000/svg";
var resources = [
  ["HP", "Health"],
  ["MP", "Mana"],
  ["Stamina", "Stamina"],
  ["Pain", "Pain"],
  ["Blood Loss", "Blood loss"]
];
var regions = [
  ["head", "Head", "M43 11 Q60 0 77 11 L79 29 Q75 44 60 47 Q45 44 41 29Z", "head|scalp|face|jaw"],
  ["chest", "Chest", "M42 52 L78 52 L84 71 L75 98 L45 98 L36 71Z", "chest|ribs?|ribcage|sternum"],
  ["abdomen", "Abdomen", "M45 103 L75 103 L78 125 L72 138 L48 138 L42 125Z", "abdomen|belly"],
  ["right-arm", "Right arm", "M33 56 L24 60 L17 84 L13 111 L23 115 L33 91 L39 72Z", "right (?:upper arm|forearm|arm|elbow|shoulder)"],
  ["left-arm", "Left arm", "M87 56 L96 60 L103 84 L107 111 L97 115 L87 91 L81 72Z", "left (?:upper arm|forearm|arm|elbow|shoulder)"],
  ["right-hand", "Right hand", "M12 116 L22 120 L21 132 L16 140 L9 137 L7 130Z", "right (?:hand|wrist|palm)"],
  ["left-hand", "Left hand", "M108 116 L98 120 L99 132 L104 140 L111 137 L113 130Z", "left (?:hand|wrist|palm)"],
  ["right-leg", "Right leg", "M43 138 L57 143 L54 176 L50 202 L35 202 L35 190 L38 154Z", "right (?:leg|thigh|knee|shin|calf)"],
  ["left-leg", "Left leg", "M77 138 L63 143 L66 176 L70 202 L85 202 L85 190 L82 154Z", "left (?:leg|thigh|knee|shin|calf)"],
  ["right-foot", "Right foot", "M35 207 L50 207 L49 221 L31 221 L29 217Z", "right (?:foot|ankle|heel)"],
  ["left-foot", "Left foot", "M85 207 L70 207 L71 221 L89 221 L91 217Z", "left (?:foot|ankle|heel)"]
];
function splitStatus(status) {
  const result = [];
  let depth = 0, start = 0;
  for (let i = 0;i < status.length; i++) {
    const char = status[i];
    if (char === "(" || char === "[")
      depth++;
    else if (char === ")" || char === "]")
      depth = Math.max(depth - 1, 0);
    else if (!depth && (char === ";" || char === `
` || char === "," && /^\s*(?:HP|MP|Stamina|Pain|Blood Loss)\s*:/i.test(status.slice(i + 1)))) {
      result.push(status.slice(start, i).trim());
      start = i + 1;
    }
  }
  result.push(status.slice(start).trim());
  return result.filter(Boolean);
}
function readHealth(status) {
  const parts = splitStatus(status);
  const vitals = [];
  const consumed = new Set;
  for (const [key, label] of resources) {
    const candidates = parts.filter((part) => new RegExp(`^${key}\\s*:`, "i").test(part));
    if (candidates.length !== 1)
      continue;
    const match = candidates[0].match(new RegExp(`^${key}\\s*:\\s*(\\d+)\\s*(?:/\\s*(\\d+)|(%))$`, "i"));
    if (!match)
      continue;
    const value = Number(match[1]), max = match[3] ? 100 : Number(match[2]);
    if (!Number.isSafeInteger(max) || max <= 0 || value > max)
      continue;
    vitals.push({ label, value, max, display: match[3] ? `${value}%` : `${value} / ${max}` });
    consumed.add(candidates[0]);
  }
  const conditions = parts.filter((part) => !consumed.has(part)).map((text) => {
    const injury = "(?:bruise[ds]?|cut|gash|burn(?:ed)?|wound(?:ed)?|fracture[ds]?|sprain(?:ed)?|slash|blisters?|bleeding|swollen|broken)";
    const region = regions.find(([, , , location]) => new RegExp(`^(?:(?:${location})\\s*[:—–-]\\s*${injury}\\b|${injury}\\s+(?:(?:to|on|of|at)\\s+(?:the\\s+)?)?(?:${location})\\b)`, "i").test(text));
    return { text, region: region?.[0], location: region?.[1] };
  });
  return { vitals, conditions };
}
function healthMeter(doc, reading) {
  const meter = doc.createElement("meter");
  meter.setAttribute("min", "0");
  meter.setAttribute("max", String(reading.max));
  meter.setAttribute("value", String(reading.value));
  meter.setAttribute("aria-label", reading.label);
  return meter;
}
function renderHealth(root, health) {
  const doc = root.ownerDocument;
  const el = (tag, cls, text) => {
    const node = doc.createElement(tag);
    node.className = cls;
    if (text !== undefined)
      node.textContent = text;
    return node;
  };
  const { vitals, conditions } = health;
  const affected = new Set(conditions.map((condition) => condition.region).filter(Boolean));
  const map = el("figure", "la-med-map");
  const svg = doc.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 120 230");
  svg.setAttribute("role", "img");
  const labels = regions.filter(([id]) => affected.has(id)).map(([, label]) => label);
  svg.setAttribute("aria-label", labels.length ? `Affected areas: ${labels.join(", ")}` : "Body map: no localized conditions recorded");
  for (const [id, , path] of regions) {
    const shape = doc.createElementNS(SVG, "path");
    shape.setAttribute("d", path);
    shape.setAttribute("data-region", id);
    shape.setAttribute("data-affected", String(affected.has(id)));
    svg.append(shape);
  }
  map.append(svg, el("figcaption", "la-med-caption", labels.length ? `Affected: ${labels.join(", ")}` : "No affected area recorded"));
  const readout = el("div", "la-med-readout");
  if (vitals.length) {
    const cards = el("div", "la-med-vitals");
    for (const reading of vitals) {
      const card = el("div", "la-med-vital");
      card.dataset.vital = reading.label;
      card.append(el("span", "la-med-label", reading.label), el("strong", "la-med-value", reading.display), healthMeter(doc, reading));
      cards.append(card);
    }
    readout.append(cards);
  } else
    readout.append(el("div", "la-med-empty", "No numeric vitals recorded."));
  readout.append(el("strong", "la-med-label", "Recorded conditions"));
  if (conditions.length) {
    const list = el("ul", "la-med-list");
    for (const condition of conditions) {
      const card = el("li", "la-med-condition");
      if (condition.location)
        card.append(el("span", "la-med-tag", condition.location));
      card.append(el("span", "la-med-text", condition.text));
      list.append(card);
    }
    readout.append(list);
  } else
    readout.append(el("div", "la-med-empty", "No conditions recorded."));
  root.replaceChildren(map, readout);
}
var HEALTH_STYLES = `
.la-health-body { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 13em), 1fr)); align-items: start; gap: .65em; padding: .65em; overflow-wrap: anywhere; }
.la-med-map { margin: 0; min-width: 0; padding: .55em; text-align: center; border: 1px solid #45434a; border-radius: 9px; background-color: #191b21; background-image: linear-gradient(#b8a7a215 1px,transparent 1px),linear-gradient(90deg,#b8a7a215 1px,transparent 1px); background-size: 1.1em 1.1em; }
.la-med-map svg { display: block; margin: auto; height: 12em; width: min(100%, 8em); }
.la-med-map path { fill: #343b49; stroke: #8b909d; stroke-width: 1.3; }
.la-med-map path[data-affected="true"] { fill: #aa513b; stroke: #ffcb92; stroke-width: 2.4; }
.la-med-caption { color: #e6c39d; margin-top: .25em; }
.la-med-readout { display: grid; min-width: 0; gap: .5em; }
.la-med-vitals { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,6.3em),1fr)); gap: .35em; }
.la-med-vital, .la-med-condition { min-width: 0; display: grid; gap: .15em; border: 1px solid #50443e; border-radius: 7px; background: #24201f; padding: .4em .55em; }
.la-med-label { color: #e2c29f; }
.la-med-value { color: #fff0dc; }
.la-med-vital meter { width: 100%; min-width: 0; accent-color: #80b98a; }
.la-med-vital[data-vital="Pain"] meter, .la-med-vital[data-vital="Blood loss"] meter { accent-color: #e89765; }
.la-med-list { list-style: none; margin: 0; padding: 0; display: grid; gap: .35em; }
.la-med-tag { justify-self: start; padding: .05em .42em; border-radius: .3em; background: #513429; color: #ffdbb9; }
.la-med-empty { color: #c9b7ab; }
`;

// src/map-identity.ts
var label = (value) => value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
function sameMapZone(a, b) {
  if (a.scale !== b.scale)
    return false;
  if (a.id === b.id)
    return true;
  const name = label(a.name);
  const otherName = label(b.name);
  if (!name || !otherName)
    return false;
  const anchors = (layer) => new Set(layer.tiles.map((tile) => label(tile.name)).filter(Boolean));
  const left = anchors(a), right = anchors(b);
  const [smaller, larger] = left.size <= right.size ? [left, right] : [right, left];
  if (name === otherName && smaller.size && (smaller.size > 1 || larger.size === 1) && [...smaller].every((anchor) => larger.has(anchor)))
    return true;
  if (a.scale !== "local")
    return false;
  const words = (text) => text.match(/[\p{L}\p{N}]+/gu) ?? [];
  const aWords = words(name), bWords = words(otherName);
  const prefix = aWords.filter((_, i) => aWords.slice(0, i + 1).every((word, j) => word === bWords[j])).join(" ");
  if (prefix.split(" ").length < 2)
    return false;
  const focus = (layer) => words(label(layer.tiles.find((tile) => tile.id === layer.currentTileId)?.name ?? "")).join(" ");
  const leftFocus = focus(a), rightFocus = focus(b);
  if (!leftFocus || !rightFocus || leftFocus !== rightFocus && leftFocus !== `${prefix} ${rightFocus}` && rightFocus !== `${prefix} ${leftFocus}`)
    return false;
  return [...smaller].filter((anchor) => larger.has(anchor) && ![leftFocus, rightFocus].includes(words(anchor).join(" "))).length >= 2;
}

// src/cast-simulation.ts
var THOUGHT_QUESTIONS = [
  ["tQ1", "Q1", "What's your goal right now?"],
  ["tQ2", "Q2", "How do you feel about what just happened?"],
  ["tQ3", "Q3", "Where is your mind right now?"],
  ["tQ4", "Q4", "Why do you care?"],
  ["tQ5", "Q5", "If you could speak your mind right now, what would you actually say?"]
];
var CAST_THOUGHTS_RULES = `Thoughts are private in-character simulation answers, not the model's reasoning. Review all five only for NPCs on the final onscreen roster. Exclude the player, departed NPCs and offscreen cast. Answer in the NPC's voice using only their own knowledge. Complete all five fields for new or partial interviews; for quiet or uncertain NPCs use a short situated answer, not a fabricated incident or revelation. Never decide the player character's thoughts, words or choices. Use one short sentence or phrase per answer:
${THOUGHT_QUESTIONS.map(([field, , question]) => `${field}: ${question}`).join(`
`)}`;

// src/internal-state.ts
var STATE_SECTIONS = [
  "world",
  "onscreen",
  "offscreen_agendas",
  "locations",
  "entityMem",
  "entity_state",
  "thoughts",
  "dam",
  "pair",
  "reputation",
  "tracks",
  "arc",
  "chekhov",
  "leads",
  "inv",
  "story_notes",
  "notebook",
  "vent"
];
var XML_NAME = "[A-Za-z_][A-Za-z0-9_.:-]*";
var VALID_SECTION = new Set(STATE_SECTIONS);
function parseXml(xml) {
  for (const character of xml) {
    const code = character.codePointAt(0);
    if (!(code === 9 || code === 10 || code === 13 || code >= 32 && code <= 55295 || code >= 57344 && code <= 65533 || code >= 65536 && code <= 1114111))
      throw new Error("Invalid XML character");
  }
  const stack = [];
  let root;
  let pos = 0;
  const checkText = (text) => {
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text) || text.includes("]]>"))
      throw new Error("Invalid XML text");
    if (/&(?!(?:amp|lt|gt|quot|apos|#[0-9]+|#x[0-9a-fA-F]+);)/.test(text))
      throw new Error("Invalid XML entity");
    for (const match of text.matchAll(/&#(x[0-9a-fA-F]+|[0-9]+);/g)) {
      const code = match[1][0] === "x" ? parseInt(match[1].slice(1), 16) : parseInt(match[1], 10);
      if (!(code === 9 || code === 10 || code === 13 || code >= 32 && code <= 55295 || code >= 57344 && code <= 65533 || code >= 65536 && code <= 1114111))
        throw new Error("Invalid XML character");
    }
  };
  while (pos < xml.length) {
    if (xml[pos] !== "<") {
      const next = xml.indexOf("<", pos);
      const end = next < 0 ? xml.length : next;
      const text = xml.slice(pos, end);
      checkText(text);
      if (!stack.length && text.trim())
        throw new Error("Text outside XML root");
      pos = end;
      continue;
    }
    if (xml.startsWith("<!--", pos)) {
      const end = xml.indexOf("-->", pos + 4);
      if (end < 0 || xml.slice(pos + 4, end).includes("--") || !stack.length)
        throw new Error("Invalid XML comment");
      pos = end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", pos)) {
      const end = xml.indexOf("]]>", pos + 9);
      if (end < 0 || !stack.length)
        throw new Error("Invalid XML CDATA");
      pos = end + 3;
      continue;
    }
    if (xml.startsWith("<!", pos) || xml.startsWith("<?", pos))
      throw new Error("Unsupported XML declaration");
    let end = pos + 1;
    let quote = "";
    for (;end < xml.length; end++) {
      const c = xml[end];
      if (quote) {
        if (c === quote)
          quote = "";
      } else if (c === '"' || c === "'")
        quote = c;
      else if (c === ">")
        break;
      else if (c === "<")
        throw new Error("Invalid XML tag");
    }
    if (end === xml.length || quote)
      throw new Error("Incomplete XML tag");
    const token = xml.slice(pos, end + 1);
    if (token.startsWith("</")) {
      const closing = new RegExp(`^<\\/(${XML_NAME})\\s*>$`).exec(token);
      const node = stack.pop();
      if (!closing || !node || node.name !== closing[1])
        throw new Error("Mismatched XML tag");
      node.closeStart = pos;
      node.end = end + 1;
    } else {
      const opening = new RegExp(`^<(${XML_NAME})([\\s\\S]*?)>$`).exec(token);
      if (!opening)
        throw new Error("Invalid XML tag");
      let attrs = opening[2];
      const selfClosing = attrs.endsWith("/");
      if (selfClosing)
        attrs = attrs.slice(0, -1);
      const attrPattern = new RegExp(`^\\s+(${XML_NAME})\\s*=\\s*("[^"]*"|'[^']*')`);
      const seen = new Set;
      while (attrs.trim()) {
        const attr = attrPattern.exec(attrs);
        if (!attr || seen.has(attr[1]))
          throw new Error("Invalid XML attribute");
        seen.add(attr[1]);
        if (attr[2].includes("<"))
          throw new Error("Invalid XML attribute");
        checkText(attr[2].slice(1, -1));
        attrs = attrs.slice(attr[0].length);
      }
      const node = { name: opening[1], start: pos, openEnd: end + 1, closeStart: end + 1, end: end + 1, selfClosing, children: [] };
      if (stack.length)
        stack[stack.length - 1].children.push(node);
      else if (root)
        throw new Error("Multiple XML roots");
      else
        root = node;
      if (!selfClosing)
        stack.push(node);
    }
    pos = end + 1;
  }
  if (!root || stack.length)
    throw new Error("Incomplete XML");
  return root;
}
var SCALAR_FIELDS = {
  world: ["ct", "loc", "time", "date", "weather", "room", "user_pos", "entries", "obstacles", "audio", "pacing"],
  inv: ["inv", "titles", "status"],
  story_notes: ["threads", "seeds", "motives", "horizon", "GremlinNote", "heckle"],
  vent: ["vent"]
};
var RECORDS = {
  onscreen: { tag: "ent_on", identity: "name", fields: ["parrott", "residualMood", "tfdy", "salience", "agenda", "why", "end", "move"] },
  offscreen_agendas: { tag: "ent_off", identity: "name", fields: ["loc", "agenda", "why", "goal", "end", "mood", "tfdy", "salience"] },
  entity_state: { tag: "ent_col", identity: "name", fields: ["fontColor", "look", "voice", "persona", "private"] },
  entityMem: { tag: "ent_mem", identity: "name", fields: [] },
  thoughts: { tag: "ent_think", identity: "name", fields: ["tQ1", "tQ2", "tQ3", "tQ4", "tQ5"] },
  dam: { tag: "ent_dam", identity: "pair", fields: ["sluice", "filters", "misc", "intent"] },
  pair: { tag: "pair", identity: "names", fields: ["mode", "dam", "matrix", "wall"] }
};
function decodeText(text) {
  return text.replace(/&(?:amp|lt|gt|quot|apos|#[0-9]+|#x[0-9a-fA-F]+);/g, (entity) => {
    const standard = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" };
    if (Object.hasOwn(standard, entity))
      return standard[entity];
    return String.fromCodePoint(entity[2] === "x" ? parseInt(entity.slice(3, -1), 16) : parseInt(entity.slice(2, -1), 10));
  });
}
var TEXT_SELECTOR_TAGS = new Set(["#text", "text()", "."]);
var SECTION_CONTAINERS = {
  leads: ["active_leads", "usable", "resolved_leads"],
  chekhov: ["chamber", "locked", "fired"]
};
var SECTION_SCALAR_CHILDREN = {
  arc: ["info", "timeline", "ki", "sho", "ten", "ketsu", "phase", "next", "spine"],
  tracks: ["main"]
};
function sectionRoot(section, name) {
  const root = parseXml(section);
  if (root.name !== `state:${name}` || root.start !== 0 || root.end !== section.length)
    throw new Error(`Invalid ${name} section`);
  return root;
}

// src/inventory-contract.ts
var ITEM_FIELDS = ["name", "category", "quantity", "placement", "place", "parent", "condition", "note"];
var ITEM_CATEGORIES = ["gear", "consumable", "tool", "document", "material", "container", "other"];
var ITEM_PLACEMENTS = ["carried", "equipped", "stashed"];
var INVENTORY_FORMAT = `Inventory (statePatch.inv): {"items":{"satchel":{"name":"Canvas satchel","category":"container","placement":"carried"},"tonic":{"name":"Bitter tonic","category":"consumable","quantity":"3","parent":"satchel"}},"wallet":{"Crowns":"40"}}. Item keys are stable local IDs: lowercase ASCII letters, digits and hyphens (1–64 characters, start with a letter). Existing items patch only changed fields; a new item needs name. Item fields: ${ITEM_FIELDS.join(", ")}. category: ${ITEM_CATEGORIES.join(" / ")}. placement: ${ITEM_PLACEMENTS.join(" / ")}; omit if unknown. place is an exact slot or stash label if known. parent is an existing or same-patch container ID; send "" to unpack. Nested items inherit the container's placement; omit their own placement and place (send "" to clear them when packing). Clear any optional field with "". quantity is a positive whole number as a string; leave it unset if exact count is unknown. Remove a confirmed spent/lost/transferred item with null under its exact item ID; move or remove its contents explicitly in the same patch. Wallet values are exact nonnegative decimal strings by currency name, no symbols or separators; zero is a valid balance. Reuse the exact saved currency name. Omit unknown balances; never invent one to calculate a price. Only remove a wallet entry with null to correct invalidated information. Do not edit titles or status unless supported.
During reconstruction, reconcile acquisitions, losses, spend, equipment and stash changes chronologically; record only current possessions/balances. During updates leave unaffected items and balances untouched. A plan, temporary handling, item mention, or offered price is not an inventory change. Do not invent capacity, condition, rarity, slots, amounts, or auto-equip. The legacyInventory array is read-only reference from older markup. Do not echo it in a patch or duplicate its entries; use Rebuild for a full conversion from the transcript. If converting a confirmed entry from the editable legacy inv.inv string, remove just that entry from the string in the same patch and preserve every unrelated entry (use "None" only if no entries remain).`;

// src/offscreen-agenda.ts
var OFFSCREEN_FORMAT = `For each active offscreen_agendas row, loc is their concrete CURRENT place in this GM simulation. If they plausibly stayed at their usual or last observed place, write "Simulated: <place>", not "Last known" or "Unknown". agenda and why are plain strings with one action and its specific motive per corresponding line. Use multiple lines for multiple steps. goal/end do not replace why. Backfill missing fields; do not invent filler. Only for established inactive, dead or missing actors, end may instead read "Dead: <story evidence>", "Missing: <story evidence>" or "Inactive: <story evidence>". Mere absence is not evidence. Legacy off-screen notes are read-only reference, not roster rows. Never echo, replace or append prose outside named fields.`;
var filler = /^(?:(?:location|whereabouts|activity|motive|reason|agenda)\s+(?:is\s+)?)?(?:unknown|unspecified|unavailable|unconfirmed|unclear|not (?:yet )?(?:known|established|specified|applicable|provided|recorded|available|sure|revealed)|no evidence|no information|unlocated|unresolved|standard routine|usual routine|somewhere else|in the background|n[/.]?a|none|nil|null|tbd|tba|to be determined|off[- ]?screen|elsewhere|somewhere|undisclosed|unchanged|no change|waiting|working|busy|idle|routine|daily routine|personal reasons?|pursuing (?:their |own )?goals?)$/i;
function meaningful(raw) {
  const prefix = /^(?:(?:now|next|then|step \d+|simulated|confirmed|last[ -]known|usual|location|whereabouts|activity|agenda|why|motive|reason)\s*:\s*|[-*•]\s+|\d+[.)]\s+)+/i;
  const clean = (text) => text.trim().replace(prefix, "").replace(/[\s.!?]+$/, "");
  let text = clean(raw.replace(/\u2800/g, " "));
  for (;; ) {
    const close = text.at(-1), open = close === ")" ? "(" : close === "]" ? "[" : undefined;
    if (!open)
      break;
    let depth = 1, start = text.length - 2;
    for (;start >= 0; start--) {
      if (text[start] === close)
        depth++;
      if (text[start] === open && --depth === 0)
        break;
    }
    if (start < 0)
      break;
    text = clean(start === 0 ? text.slice(1, -1) : text.slice(0, start));
  }
  return /[\p{L}\p{N}]/u.test(text) && !filler.test(text) && !/^[Øø]$|^(?:unknown|not known|not revealed) to (?:the )?(?:player|protagonist|viewpoint)(?:\b|$)/i.test(text);
}
var historicalOnly = /^(?:(?:last[\s_-]+(?:known|seen|confirmed)(?:\s+(?:location|whereabouts))?|usual(?:\s+(?:location|whereabouts))?)\s*(?:[:=–—(\[-]|$)|(?:last[\s_-]+(?:known|seen|confirmed)|usually)\s+(?:at|in|near)\b)/i;
function agendaLines(value) {
  return typeof value === "string" && value.trim() ? value.trim().split(/\r\n?|\n|[ \t]+•[ \t]*/).map((line) => line.trim().replace(/^(?:[-*]\s+|•\s*)/, "")) : [];
}
function missingAgendaFields(row) {
  const exception = typeof row.end === "string" && /^(?:inactive|dead|missing):\s*(.+)$/i.exec(row.end.trim());
  if (exception && meaningful(exception[1]) && /\S\s+\S/.test(exception[1]))
    return [];
  const currentPlace = agendaLines(row.loc)[0]?.replace(/^(?:simulated|confirmed)\s*:\s*/i, "") ?? "";
  const missing = [];
  const activities = agendaLines(row.agenda), motives = agendaLines(row.why);
  if (!meaningful(currentPlace) || historicalOnly.test(currentPlace))
    missing.push("loc (concrete place now)");
  if (!activities.length || !activities.every(meaningful))
    missing.push("agenda (current activities)");
  if (!motives.length || !motives.every(meaningful) || motives.length !== activities.length)
    missing.push("why (one motive per activity line)");
  return missing;
}

// src/story-simulation.ts
var CHEKHOV_MOVE_FORMAT = `For statePatch.chekhov, use locked/chamber/fired indexed lists to add or edit text, plus optional "move":[{"from":"locked","index":0,"to":"chamber"}] (or chamber → fired). Indices refer to the prior snapshot. Optional "text" replaces the moved bullet's text, e.g. to record how it paid off. Do not also edit that source index or append a new copy. No arbitrary deletes.`;

// src/analyze-state.ts
function textRuns(xml, node) {
  const runs = [];
  const inner = xml.slice(node.openEnd, node.closeStart);
  for (const match of inner.matchAll(/<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|[^<]+/g)) {
    if (match[0].startsWith("<!--"))
      continue;
    const cdata = match[1] !== undefined;
    const start = node.openEnd + match.index + (cdata ? 9 : 0);
    const raw = cdata ? match[1] : match[0];
    runs.push({ start, end: start + raw.length, value: cdata ? raw : decodeText(raw), cdata });
  }
  return runs;
}
var NAMED = {
  ...RECORDS,
  reputation: { tag: "ent_rep", identity: "name", fields: ["score", "standing", "note", "buff"] }
};
var LOCATION_FIELDS = ["name", "map_id", "dim", "bbox", "anchor", "features", "adj", "grid", "occupants", "exits", "updated"];
var LOCATION_LIST_FIELDS = new Set(["features", "adj", "occupants", "exits"]);
var LOCATION_PATCH_FORMAT = `locations: use {"loc_rend":{"exact id":{"name":"North dock","features":["Ramp","Crane"]}}}; loc_load uses the same keyed format. loc_rend = rendered location; loc_load = loaded location. Use only these two keys for location type. Fields: ${LOCATION_FIELDS.join(" ")}. Use plain text; features, adj, occupants and exits also accept arrays of plain strings. Omit unknown fields and empty lists. Preserve exact IDs; no XML or ops needed for new location updates.`;
var FIELDS = { ...SCALAR_FIELDS, ...SECTION_SCALAR_CHILDREN };
function groups(names, tag) {
  return Object.fromEntries(names.map((group) => [group, { group, tag }]));
}
var LISTS = {
  tracks: { track: { tag: "track" }, history: { tag: "history" } },
  notebook: { ent: { tag: "ent" }, note: { tag: "note" } },
  leads: groups(SECTION_CONTAINERS.leads, "lead"),
  chekhov: groups(SECTION_CONTAINERS.chekhov, "bullet")
};
var ANALYZE_STATE_FORMAT = `statePatch: sparse JSON; omit unchanged keys ({} = no edit). Write nonblank strings, no markup, selectors, container replacements or deletions except as specified for inventory. Omit world.ct (turn counter).
Direct fields (read/write), e.g. {"world":{"user_pos":"By the bench"}}:
${Object.entries(FIELDS).map(([name, fields]) => `${name}: ${fields.join(" ")}`).join(`
`)}
${INVENTORY_FORMAT}
Named tables (read/write): exact identity key → changed fields, e.g. {"onscreen":{"Kris Lyons":{"residualMood":"shaken"}}}. New keys with fields add rows. Never trim/rename identities. dam keys A→B; pair keys A↔B.
${Object.entries(NAMED).filter(([name]) => name !== "entityMem").map(([name, spec]) => `${name}: ${spec.fields.join(" ")}`).join(`
`)}
${LOCATION_PATCH_FORMAT}
${OFFSCREEN_FORMAT}
Roster move: destination only, e.g. {"offscreen_agendas":{"Kris Lyons":{"$from":"onscreen","loc":"Inn"}}}; reverse with "$from":"offscreen_agendas". Source must exist, destination absent; moves carry the row.
entityMem: witness → string array; read all visible facts, write only new ones: {"entityMem":{"Ada":["Saw the ferry | T:dawn | V:sight | C:sure"]}}.
The indexed lists below read as arrays. Write an object per indexed list: current 0-based index string → updated item, optional "append" → new items. Never send the array itself. Example: {"leads":{"active_leads":{"1":"Found Ada","append":["Check log"]}},"tracks":{"track":{"append":["Ferry | open"]}}}.
${Object.entries(LISTS).map(([name, lists]) => `${name} lists: ${Object.keys(lists).join(" ")}`).join(`
`)}
${CHEKHOV_MOVE_FORMAT}
Only present sections/fields are shown. Opaque legacy list slots are null (do not edit); other unmodeled content is retained privately.`;
function directTextRuns(xml, node) {
  let start = node.openEnd;
  return [...node.children, { start: node.closeStart, end: node.closeStart }].map((child) => {
    const text = textRuns(xml, { ...node, openEnd: start, closeStart: child.start }).map((run) => run.value).join("");
    start = child.end;
    return text;
  });
}
function offscreenProse(text) {
  return /^\s*[∅Ø—-]?\s*$/u.test(text.replace(/\u2800/g, " ")) ? "" : text.trim();
}
function projectOffscreenNotes(xml) {
  if (!xml)
    return { notes: [] };
  const root = sectionRoot(xml, "offscreen_agendas");
  const notes = directTextRuns(xml, root).map(offscreenProse).filter(Boolean);
  const rowsXml = notes.length ? xml.slice(0, root.openEnd) + root.children.map((row) => xml.slice(row.start, row.end)).join("") + xml.slice(root.closeStart) : xml;
  return { notes, rowsXml };
}

// src/inventory-panel.ts
var GROUPS = [...ITEM_PLACEMENTS, "unknown"];
var LABELS = { equipped: "Equipped", carried: "Carried", stashed: "Stashed", unknown: "Placement not recorded" };
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className)
    node.className = className;
  if (text !== undefined)
    node.textContent = text;
  return node;
}
function children(root, tag) {
  return root ? Array.from(root.children).filter((node) => node.tagName === tag) : [];
}
function field(node, tag) {
  const matches = children(node, tag);
  return matches.length === 1 && !matches[0].children.length ? (matches[0].textContent ?? "").replaceAll("⠀", " ").trim() : "";
}
function renderTrackedInventory(root, mount, selection) {
  const legacy = [];
  const select = (tag, rowTag, identity) => {
    let selected;
    for (const table of children(root, tag)) {
      const keys = new Set;
      const hasProse = Array.from(table.childNodes).some((node) => (node.nodeType === 3 || node.nodeType === 4) && node.textContent?.replaceAll("⠀", " ").trim());
      const canonical = !hasProse && Array.from(table.children).every((row) => {
        const key = field(row, identity);
        if (row.tagName !== rowTag || !key || ["__proto__", "constructor", "prototype"].includes(key) || keys.has(key))
          return false;
        keys.add(key);
        return true;
      });
      if (canonical && !selected)
        selected = table;
      else {
        const text = table.textContent?.replaceAll("⠀", " ").trim();
        if (text)
          legacy.push(text);
      }
    }
    return selected;
  };
  const items = select("items", "item", "id"), wallet = select("wallet", "balance", "currency");
  if (!items && !wallet && !legacy.length)
    return false;
  const panel = el("section", "la-pack");
  panel.setAttribute("aria-label", "Tracked inventory");
  const records = new Map;
  for (const node of children(items, "item")) {
    const id = field(node, "id");
    const item = Object.fromEntries(ITEM_FIELDS.map((key) => [key, field(node, key)]));
    if (id && item.name)
      records.set(id, item);
  }
  const heading = el("div", "la-pack-head");
  heading.append(el("strong", undefined, "Inventory"), el("span", "la-pack-muted", `${records.size} item ${records.size === 1 ? "record" : "records"}`));
  panel.append(heading);
  if (wallet) {
    const balances = el("div", "la-inv-currency-row");
    balances.setAttribute("role", "group");
    balances.setAttribute("aria-label", "Wallet");
    balances.append(el("strong", "la-inv-wallet-label", "Wallet"));
    const chips = el("div", "la-pack-balances");
    for (const node of children(wallet, "balance")) {
      const currency = field(node, "currency"), amount = field(node, "amount");
      if (currency && /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(amount))
        chips.append(el("span", "la-inv-currency", `${amount} ${currency}`));
    }
    if (!chips.childElementCount)
      chips.append(el("span", "la-pack-muted", "No balances recorded."));
    balances.append(chips);
    panel.append(balances);
  }
  if (legacy.length) {
    const notes = el("section", "la-pack-group");
    notes.setAttribute("aria-label", "Legacy inventory notes");
    const list = el("ul", "la-inv-sublist");
    for (const text of legacy)
      list.append(el("li", undefined, text));
    notes.append(el("h4", "la-pack-label", "Legacy inventory notes"), list);
    panel.append(notes);
  }
  if (!records.size) {
    panel.append(el("p", "la-pack-muted", "No individually tracked items."));
    mount.append(panel);
    return true;
  }
  const search = el("input", "la-pack-search");
  search.type = "search";
  search.placeholder = "Find tracked items…";
  search.setAttribute("aria-label", "Search inventory");
  const searchKey = "inventory-query:";
  const oldSearch = [...selection].find((key) => key.startsWith(searchKey));
  search.value = oldSearch?.slice(searchKey.length) ?? "";
  const result = el("p", "la-pack-muted");
  result.setAttribute("role", "status");
  panel.append(search, result);
  const groups = new Map;
  for (const key of GROUPS) {
    const section = el("section", "la-pack-group");
    section.setAttribute("aria-label", LABELS[key]);
    const list = el("div", "la-pack-list");
    section.append(el("h4", "la-pack-label", LABELS[key]), list);
    groups.set(key, { section, list });
    panel.append(section);
  }
  const packed = new Map;
  for (const [id, item] of [...records].sort((a, b) => a[1].name.localeCompare(b[1].name))) {
    const parent = records.has(item.parent) ? item.parent : "";
    const siblings = packed.get(parent) ?? [];
    siblings.push(id);
    packed.set(parent, siblings);
  }
  const cards = new Map;
  const addCard = (id, group, list, parent, depth) => {
    if (cards.has(id))
      return;
    const item = records.get(id);
    const contents = packed.get(id) ?? [];
    const detail = el("details", "la-pack-item");
    const summary = el("summary", "la-pack-summary");
    const symbol = el("span", "la-pack-symbol", item.category === "container" ? "▣" : item.category === "consumable" ? "✦" : item.category === "document" ? "▤" : "◇");
    symbol.setAttribute("aria-hidden", "true");
    const label = el("span", "la-pack-identity");
    label.append(el("strong", undefined, item.name));
    const meta = [item.place, contents.length ? `${contents.length} ${contents.length === 1 ? "item" : "items"} inside` : item.category].filter(Boolean).join(" · ");
    if (meta)
      label.append(el("span", "la-pack-muted", meta));
    summary.append(symbol, label);
    if (/^[1-9]\d*$/.test(item.quantity))
      summary.append(el("span", "la-inv-quantity", `×${item.quantity}`));
    const chevron = el("span", "la-pack-chevron", "›");
    chevron.setAttribute("aria-hidden", "true");
    summary.append(chevron);
    const body = el("div", "la-pack-body");
    if (item.condition)
      body.append(el("p", undefined, `Condition: ${item.condition}`));
    if (item.note)
      body.append(el("p", undefined, item.note));
    cards.set(id, { detail, group, parent, text: [...Object.values(item), LABELS[group], records.get(parent)?.name].join(" ").toLowerCase() });
    if (contents.length && depth < 16) {
      const nested = el("div", "la-pack-list la-pack-nested");
      for (const child of contents)
        addCard(child, group, nested, id, depth + 1);
      if (nested.childElementCount)
        body.append(nested);
    }
    if (!body.childElementCount)
      body.append(el("p", "la-pack-muted", "No additional details recorded."));
    const key = `inventory-record:${id}`;
    summary.addEventListener("click", (event) => {
      event.preventDefault();
      detail.open = !detail.open;
      if (!search.value.trim()) {
        if (detail.open)
          selection.add(key);
        else
          selection.delete(key);
      }
    });
    detail.append(summary, body);
    list.append(detail);
  };
  for (const id of packed.get("") ?? []) {
    const placement = records.get(id).placement;
    const group = Object.hasOwn(LABELS, placement) ? placement : "unknown";
    addCard(id, group, groups.get(group).list, "", 0);
  }
  for (const id of records.keys())
    if (!cards.has(id))
      addCard(id, "unknown", groups.get("unknown").list, "", 0);
  const filter = () => {
    const query = search.value.trim().toLowerCase();
    const matches = new Set, ancestors = new Set;
    if (query)
      for (const [id, card] of cards) {
        if (!card.text.includes(query))
          continue;
        matches.add(id);
        let parent = card.parent;
        while (parent && !ancestors.has(parent)) {
          ancestors.add(parent);
          parent = cards.get(parent)?.parent ?? "";
        }
      }
    const shown = new Set;
    const inMatchedContainer = new Set;
    for (const [id, { detail, group, parent }] of cards) {
      if (query && parent && (matches.has(parent) || inMatchedContainer.has(parent)))
        inMatchedContainer.add(id);
      detail.hidden = Boolean(query && !(matches.has(id) || ancestors.has(id) || inMatchedContainer.has(id)));
      detail.open = query ? matches.has(id) || ancestors.has(id) : selection.has(`inventory-record:${id}`);
      if (!detail.hidden)
        shown.add(group);
    }
    for (const [key, { section }] of groups)
      section.hidden = !shown.has(key);
    result.hidden = !query;
    result.textContent = matches.size ? `${matches.size} ${matches.size === 1 ? "match" : "matches"}` : "No tracked items match.";
  };
  search.addEventListener("input", () => {
    for (const key of selection)
      if (key.startsWith(searchKey))
        selection.delete(key);
    if (search.value)
      selection.add(searchKey + search.value);
    filter();
  });
  filter();
  mount.append(panel);
  return true;
}

// src/state-renderer.ts
var LEDGER_ELEMENT = /^(?:(?:[\w.-]+:)?(?:details|ledger|activation)|ledger:[\w.-]+)$/i;
var BRAILLE_SPACE = /\u2800+/g;
function normText(raw) {
  if (!raw)
    return "";
  return raw.replace(BRAILLE_SPACE, " ").replace(/[ \t]+/g, " ").trim();
}
function isEmptyVal(val) {
  const t = normText(val);
  return !t || t === "∅" || t === "Ø" || t === "—" || t === "-";
}
function el2(tag, className, text) {
  const node = document.createElement(tag);
  if (className)
    node.className = className;
  if (text !== undefined)
    node.textContent = text;
  return node;
}
function parseSectionXml(raw) {
  const input = raw.trim();
  if (!input || /<!\s*(?:DOCTYPE|ENTITY)/i.test(input))
    return { root: null, blocked: false };
  try {
    const parser = new window.DOMParser;
    const parsed = parser.parseFromString(`<root xmlns:state="urn:lumi-atlas:state">${input}</root>`, "application/xml");
    if (parsed.querySelector("parsererror"))
      return { root: null, blocked: false };
    const root = parsed.documentElement;
    const stateEl = Array.from(root.children).find((c) => c.tagName.startsWith("state:"));
    if (stateEl && LEDGER_ELEMENT.test(stateEl.tagName))
      return { root: null, blocked: true };
    const target = stateEl ?? root;
    const clone = target.cloneNode(true);
    for (const node of Array.from(clone.querySelectorAll("*"))) {
      if (LEDGER_ELEMENT.test(node.tagName))
        node.remove();
    }
    return { root: clone, blocked: false };
  } catch {
    return { root: null, blocked: false };
  }
}
function childText(parent, tag) {
  for (const child of Array.from(parent.children)) {
    if (child.tagName.toLowerCase() === tag.toLowerCase()) {
      return normText(child.textContent);
    }
  }
  return "";
}
function childrenByTag(parent, tag) {
  const lower = tag.toLowerCase();
  return Array.from(parent.children).filter((c) => c.tagName.toLowerCase() === lower);
}
function makeCollapsibleCard(opts, buildBody) {
  const isExpanded = opts.expandedCards.has(opts.cardId);
  const card = el2("div", `la-card${isExpanded ? " la-card-open" : ""}`);
  const head = el2("div", `la-card-head${isExpanded ? " la-expanded" : ""}`);
  head.setAttribute("role", "button");
  head.setAttribute("tabindex", "0");
  head.setAttribute("aria-expanded", String(isExpanded));
  const chevron = el2("span", "la-card-chevron", isExpanded ? "▾" : "▸");
  const iconEl = el2("span", "la-card-icon", opts.icon);
  if (opts.accentColor)
    iconEl.style.color = opts.accentColor;
  const nameWrap = el2("span", "la-card-name");
  nameWrap.append(document.createTextNode(opts.title));
  if (opts.titleCode) {
    nameWrap.append(document.createTextNode(" "), el2("code", "la-loc-id", opts.titleCode));
  }
  head.append(chevron, iconEl, nameWrap);
  if (opts.badge)
    head.append(el2("span", "la-card-badge", opts.badge));
  card.append(head);
  if (isExpanded) {
    const body = el2("div", "la-card-body");
    buildBody(body);
    card.append(body);
  }
  const toggle = () => {
    if (opts.expandedCards.has(opts.cardId))
      opts.expandedCards.delete(opts.cardId);
    else
      opts.expandedCards.add(opts.cardId);
    opts.onToggle();
  };
  head.addEventListener("click", toggle);
  head.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      toggle();
    }
  });
  return card;
}
function renderEmpty(container, label) {
  container.append(el2("p", "la-subtitle", `No ${label.toLowerCase()} data available.`));
}
function renderWorld(root, container) {
  const ct = childText(root, "ct");
  const loc = childText(root, "loc");
  const time = childText(root, "time");
  const date = childText(root, "date");
  const weather = childText(root, "weather");
  const room = childText(root, "room");
  const userPos = childText(root, "user_pos");
  const entries = childText(root, "entries");
  const obstacles = childText(root, "obstacles");
  const audio = childText(root, "audio");
  const pacing = childText(root, "pacing");
  if (!ct && !loc && !time && !room && !userPos && !entries && !obstacles && !audio && !pacing) {
    return false;
  }
  const hud = el2("div", "la-world-hud");
  if (ct || loc || time || date || weather || pacing) {
    const bar = el2("div", "la-world-bar");
    if (ct)
      bar.append(el2("span", "la-world-pill la-world-ct", `CT ${ct}`));
    if (time)
      bar.append(el2("span", "la-world-pill", `\uD83D\uDD50 ${time}`));
    if (date)
      bar.append(el2("span", "la-world-pill", `\uD83D\uDCC5 ${date}`));
    if (loc)
      bar.append(el2("span", "la-world-pill", `\uD83D\uDCCD ${loc}`));
    if (weather)
      bar.append(el2("span", "la-world-pill", `\uD83C\uDF25 ${weather}`));
    if (pacing)
      bar.append(el2("span", "la-world-pill la-world-pacing", `⏱ ${pacing}`));
    hud.append(bar);
  }
  const addPanel = (icon, label, val, highlight = false) => {
    if (!val)
      return;
    const box = el2("div", `la-flat-panel${highlight ? " la-flat-highlight" : ""}`);
    box.append(el2("div", "la-flat-badge", `${icon} ${label}`));
    box.append(el2("div", "la-flat-text", val));
    hud.append(box);
  };
  addPanel("\uD83D\uDC64", "POSITION", userPos, true);
  addPanel("\uD83C\uDFA8", "ROOM", room);
  addPanel("\uD83D\uDEAA", "ENTRIES", entries);
  addPanel("\uD83E\uDDF1", "OBSTACLES", obstacles);
  addPanel("\uD83D\uDD0A", "AUDIO", audio);
  const known = new Set(["ct", "loc", "time", "date", "weather", "room", "user_pos", "entries", "obstacles", "audio", "pacing"]);
  for (const child of Array.from(root.children)) {
    if (known.has(child.tagName.toLowerCase()))
      continue;
    const val = normText(child.textContent);
    if (val)
      addPanel("•", child.tagName.replace(/_/g, " ").toUpperCase(), val);
  }
  container.append(hud);
  return true;
}
var AGENDA_FIELDS = [
  ["loc", "Current location"],
  ["agenda", "Current activity / plans"],
  ["move", "Move"],
  ["why", "Why"],
  ["goal", "Goal"],
  ["end", "End condition / trigger"],
  ["mood", "Mood"],
  ["parrott", "Emotion"],
  ["residualMood", "Residual mood"],
  ["tfdy", "TFDY"],
  ["salience", "Salience"]
];
function renderAgendaCards(sectionId, root, container, expandedCards, onToggle) {
  const onScreen = sectionId === "onscreen";
  const entries = childrenByTag(root, onScreen ? "ent_on" : "ent_off");
  if (!entries.length && isEmptyVal(root.textContent ?? "")) {
    if (!onScreen)
      return false;
    container.append(el2("p", "la-subtitle", "Nobody else on-screen right now."));
    return true;
  }
  if (!entries.length)
    return false;
  container.append(el2("p", "la-subtitle", "GM simulation — these records are not necessarily player knowledge."));
  for (const [index, entry] of entries.entries()) {
    const name = childText(entry, "name");
    container.append(makeCollapsibleCard({
      cardId: name ? `${sectionId}:${name}` : `${sectionId}:unnamed:${index}`,
      icon: onScreen ? "\uD83D\uDC64" : "\uD83C\uDF19",
      title: name || "Unnamed character",
      accentColor: onScreen ? "#c084fc" : "#c4973c",
      expandedCards,
      onToggle
    }, (body) => {
      const fields = el2("dl", "la-agenda-fields");
      const agenda = childText(entry, "agenda"), why = childText(entry, "why");
      const actions = agendaLines(agenda), reasons = agendaLines(why);
      const paired = !onScreen && actions.length > 1 && actions.length === reasons.length && [...actions, ...reasons].every(Boolean);
      if (!onScreen && missingAgendaFields({ loc: childText(entry, "loc"), agenda, why, end: childText(entry, "end") }).length) {
        body.append(el2("p", "la-subtitle", "This saved agenda still needs simulation. The next Analyze can fill in missing details."));
      }
      for (const [tag, label] of AGENDA_FIELDS) {
        if (tag === "why" && paired)
          continue;
        const value = childText(entry, tag);
        if (!value)
          continue;
        const row = el2("div", "la-card-detail");
        const detail = el2("dd", "la-card-detail-text");
        const items = tag === "agenda" ? actions : tag === "why" ? reasons : [];
        if (items.length > 1) {
          const list = el2("ul", "la-agenda-list");
          for (const [i, item] of items.entries()) {
            if (!item)
              continue;
            const step = el2("li", undefined, item);
            if (tag === "agenda" && paired) {
              const timing = /^(Now|Next|Then|Step \d+)\s*:\s*/i;
              const motive = timing.exec(reasons[i]), action = timing.exec(item);
              const reason = motive && motive[1].toLowerCase() === action?.[1].toLowerCase() ? reasons[i].slice(motive[0].length) : reasons[i];
              step.append(el2("div", "la-agenda-reason", `Why: ${reason}`));
            }
            list.append(step);
          }
          detail.append(list);
        } else
          detail.textContent = value;
        row.append(el2("dt", "la-card-detail-title", label), detail);
        fields.append(row);
      }
      if (fields.childElementCount)
        body.append(fields);
      else
        body.append(el2("p", "la-subtitle", "No agenda details recorded."));
    }));
  }
  return true;
}
function renderLocations(root, container, expandedCards, onToggle) {
  const rendered = childrenByTag(root, "loc_rend");
  const loaded = childrenByTag(root, "loc_load");
  const all = [
    ...rendered.map((node) => ({ node, kind: "Rendered", icon: "\uD83D\uDCCD" })),
    ...loaded.map((node) => ({ node, kind: "Loaded", icon: "◌" }))
  ];
  if (!all.length)
    return false;
  for (const { node, kind, icon } of all) {
    const id = childText(node, "id");
    const name = childText(node, "name") || id || "Location";
    const mapId = childText(node, "map_id");
    const dim = childText(node, "dim");
    const bbox = childText(node, "bbox");
    const anchor = childText(node, "anchor");
    const features = childText(node, "features");
    const adj = childText(node, "adj");
    const grid = childText(node, "grid");
    const occupants = childText(node, "occupants");
    const exits = childText(node, "exits");
    const updated = childText(node, "updated");
    const card = makeCollapsibleCard({
      cardId: `locations:${id || name}`,
      icon,
      title: name,
      titleCode: id || undefined,
      badge: kind,
      accentColor: kind === "Rendered" ? "#e86a6a" : "#8a8078",
      expandedCards,
      onToggle
    }, (body) => {
      const metaPairs = [
        ["Map", mapId],
        ["Dimensions", dim],
        ["Grid", grid],
        ["BBox", bbox],
        ["Anchor", anchor]
      ].filter(([, v]) => Boolean(v));
      if (metaPairs.length) {
        const gridEl = el2("div", "la-kv-grid");
        for (const [k, v] of metaPairs) {
          const cell = el2("div", "la-kv-cell");
          cell.append(el2("div", "la-kv-k", k), el2("div", "la-kv-v", v));
          gridEl.append(cell);
        }
        body.append(gridEl);
      }
      for (const [k, v] of [
        ["FEATURES", features],
        ["OCCUPANTS", occupants],
        ["ADJACENT", adj],
        ["DOORWAYS", exits]
      ]) {
        if (!v || isEmptyVal(v))
          continue;
        const row = el2("div", "la-card-detail");
        row.append(el2("div", "la-card-detail-title", k), el2("div", "la-card-detail-text", v));
        body.append(row);
      }
      if (updated)
        body.append(el2("div", "la-card-footer", `Updated: ${updated}`));
    });
    container.append(card);
  }
  return true;
}
function renderEntityMemory(root, container, expandedCards, onToggle) {
  const entries = childrenByTag(root, "ent_mem");
  if (!entries.length)
    return false;
  for (const entry of entries) {
    const name = childText(entry, "name") || "Entity";
    const mems = childrenByTag(entry, "mem");
    const card = makeCollapsibleCard({
      cardId: `entityMem:${name}`,
      icon: "\uD83E\uDDE0",
      title: name,
      badge: mems.length ? `${mems.length} mem` : "Knowledge",
      accentColor: "#e86a8a",
      expandedCards,
      onToggle
    }, (body) => {
      for (const memEl of mems) {
        const raw = normText(memEl.textContent);
        if (!raw)
          continue;
        const match = raw.match(/^([\s\S]*?)\s*\|\s*T:\s*([^|]+?)\s*\|\s*V:\s*([^|]+?)\s*\|\s*C:\s*(.+)$/);
        const item = el2("div", "la-mem-entry");
        if (match) {
          item.append(el2("div", "la-mem-fact", match[1].trim()));
          const meta = el2("div", "la-meta-bar");
          meta.append(el2("span", "la-meta-chip", `\uD83D\uDD50 ${match[2].trim()}`), el2("span", "la-meta-chip", `\uD83D\uDC41 ${match[3].trim()}`), el2("span", "la-meta-chip la-mem-cert", match[4].trim()));
          item.append(meta);
        } else {
          item.append(el2("div", "la-mem-fact", raw));
        }
        body.append(item);
      }
    });
    container.append(card);
  }
  return true;
}
function renderEntityProfile(root, container, expandedCards, onToggle) {
  const entries = childrenByTag(root, "ent_col");
  if (!entries.length)
    return false;
  for (const entry of entries) {
    const name = childText(entry, "name") || "Entity";
    const fontColor = childText(entry, "fontColor");
    const hexMatch = fontColor.match(/#[0-9a-fA-F]{6}/);
    const swatchHex = hexMatch ? hexMatch[0] : undefined;
    const look = childText(entry, "look");
    const voice = childText(entry, "voice");
    const persona = childText(entry, "persona");
    const priv = childText(entry, "private");
    const card = makeCollapsibleCard({
      cardId: `entity_state:${name}`,
      icon: "\uD83E\uDEAA",
      title: name,
      badge: "Profile",
      accentColor: swatchHex ?? "#6a8ae8",
      expandedCards,
      onToggle
    }, (body) => {
      if (fontColor) {
        const row = el2("div", "la-color-row");
        const dot = el2("span", "la-color-swatch");
        if (swatchHex)
          dot.style.background = swatchHex;
        row.append(dot, el2("span", "la-kv-k", "Font color"), el2("code", "la-loc-id", fontColor));
        body.append(row);
      }
      for (const [k, v] of [
        ["APPEARANCE", look],
        ["VOICE", voice],
        ["PERSONALITY", persona],
        ["PRIVATE KNOWLEDGE", priv]
      ]) {
        if (!v)
          continue;
        const row = el2("div", "la-card-detail");
        row.append(el2("div", "la-card-detail-title", k), el2("div", "la-card-detail-text", v));
        body.append(row);
      }
    });
    container.append(card);
  }
  return true;
}
function renderThoughts(root, container, expandedCards, onToggle) {
  const entries = childrenByTag(root, "ent_think");
  if (!entries.length)
    return false;
  for (const entry of entries) {
    const name = childText(entry, "name") || "Character";
    const card = makeCollapsibleCard({
      cardId: `thoughts:${name}`,
      icon: "\uD83D\uDCAD",
      title: name,
      badge: "BTS INTERVIEW",
      accentColor: "#a78bfa",
      expandedCards,
      onToggle
    }, (body) => {
      let idx = 0;
      for (const [tag, qLabel, question] of THOUGHT_QUESTIONS) {
        const answer = childText(entry, tag);
        if (!answer)
          continue;
        idx++;
        const qa = el2("div", `la-qa-card ${idx % 2 === 0 ? "la-qa-even" : "la-qa-odd"}`);
        const qHead = el2("div", "la-qa-head");
        qHead.append(el2("span", "la-qa-badge", qLabel), el2("span", "la-qa-question", question));
        qa.append(qHead, el2("div", "la-qa-answer", answer));
        body.append(qa);
      }
    });
    container.append(card);
  }
  return true;
}
function normalizeFilterCode(code) {
  const c = code.trim().toLowerCase();
  if (c === "h" || c === "hard")
    return "HARD";
  if (c === "c" || c === "crack" || c === "cracked")
    return "CRACK";
  if (c === "r" || c === "limit" || c === "restricted")
    return "LIMIT";
  if (c === "o" || c === "open")
    return "OPEN";
  return "";
}
function renderDams(root, container, expandedCards, onToggle) {
  const entries = childrenByTag(root, "ent_dam");
  if (!entries.length)
    return false;
  for (const entry of entries) {
    const pair = childText(entry, "pair") || childText(entry, "name") || "Relationship";
    const sluiceRaw = childText(entry, "sluice");
    const filtersRaw = childText(entry, "filters");
    const miscRaw = childText(entry, "misc");
    const intentRaw = childText(entry, "intent").replace(/^intent:\s*/i, "");
    const eSluice = sluiceRaw.match(/E:\s*([a-z-]+)/i)?.[1]?.toLowerCase() ?? "";
    const lSluice = sluiceRaw.match(/L:\s*([a-z-]+)/i)?.[1]?.toLowerCase() ?? "";
    const clashVal = miscRaw.match(/clash:\s*([^|\s]+)/i)?.[1]?.toLowerCase() ?? "";
    const tensionVal = miscRaw.match(/T:\s*([^|\s]+)/i)?.[1]?.toLowerCase() ?? "";
    const isClash = clashVal === "yes" || clashVal !== "" && clashVal !== "no" && clashVal !== "—" && clashVal !== "-" && clashVal !== "∅";
    const isTension = tensionVal === "yes";
    const parseFilter = (key) => {
      const m = filtersRaw.match(new RegExp(`${key}:\\s*\\[?(hard|cracked|restricted|open|[hcro])\\]?\\s*((?:\\([^)]*\\)\\s*)*)`, "i"));
      return {
        state: m ? normalizeFilterCode(m[1]) : "",
        note: m?.[2]?.trim() ?? ""
      };
    };
    const filterItems = [
      { name: "SOCIAL", ...parseFilter("Soc") },
      { name: "VALUES", ...parseFilter("Val") },
      { name: "COMPETENCE", ...parseFilter("Comp") },
      { name: "RELATIONSHIP", ...parseFilter("Rel") }
    ];
    const card = makeCollapsibleCard({
      cardId: `dam:${pair}`,
      icon: "\uD83E\uDEB5",
      title: pair,
      badge: "DIRECTIONAL",
      accentColor: "#c4973c",
      expandedCards,
      onToggle
    }, (body) => {
      const topRow = el2("div", "la-dam-top");
      const sluiceBox = el2("div", "la-dam-block");
      sluiceBox.append(el2("div", "la-dam-block-title", "SLUICES"));
      for (const [label, st] of [["E · EMOTION", eSluice], ["L · LANGUAGE", lSluice]]) {
        const row = el2("div", "la-dam-ctrl");
        row.append(el2("div", "la-dam-ctrl-name", label));
        const opts = el2("div", "la-dam-opts");
        const isOpen = st === "open" || st === "o";
        const isSealed = st === "sealed" || st === "s";
        opts.append(el2("span", `la-dam-opt${isSealed ? " la-opt-amber" : ""}`, "SEALED"), el2("span", `la-dam-opt${isOpen ? " la-opt-green" : ""}`, "OPEN"));
        row.append(opts);
        sluiceBox.append(row);
      }
      topRow.append(sluiceBox);
      const flagBox = el2("div", "la-dam-block");
      flagBox.append(el2("div", "la-dam-block-title", "FLAGS"));
      for (const [label, active] of [["CLASH", isClash], ["TENSION", isTension]]) {
        const row = el2("div", "la-dam-ctrl");
        row.append(el2("div", "la-dam-ctrl-name", label));
        const opts = el2("div", "la-dam-opts");
        opts.append(el2("span", `la-dam-opt${!active ? " la-opt-neutral" : ""}`, "NO"), el2("span", `la-dam-opt${active ? " la-opt-red" : ""}`, "YES"));
        row.append(opts);
        flagBox.append(row);
      }
      topRow.append(flagBox);
      body.append(topRow);
      const filterBox = el2("div", "la-dam-block");
      filterBox.append(el2("div", "la-dam-block-title", "FILTERS · HARD / CRACKED / RESTRICTED / OPEN"));
      const grid = el2("div", "la-dam-filter-grid");
      for (const f of filterItems) {
        const cell = el2("div", "la-dam-filter-cell");
        const head = el2("div", "la-dam-filter-head");
        head.append(el2("span", "la-dam-ctrl-name", f.name));
        if (f.note)
          head.append(el2("span", "la-dam-counter", f.note));
        cell.append(head);
        const opts = el2("div", "la-dam-opts la-dam-opts-4");
        for (const opt of ["HARD", "CRACK", "LIMIT", "OPEN"]) {
          const activeClass = f.state !== opt ? "" : opt === "HARD" ? " la-opt-red" : opt === "CRACK" ? " la-opt-amber" : opt === "LIMIT" ? " la-opt-blue" : " la-opt-green";
          opts.append(el2("span", `la-dam-opt${activeClass}`, opt));
        }
        cell.append(opts);
        grid.append(cell);
      }
      filterBox.append(grid);
      body.append(filterBox);
      if (intentRaw) {
        const intentEl = el2("div", "la-dam-intent");
        intentEl.append(el2("span", "la-dam-intent-label", "\uD83C\uDFAF INTENT "), el2("span", "la-dam-intent-text", intentRaw));
        body.append(intentEl);
      }
    });
    container.append(card);
  }
  return true;
}
var PAIR_AXES = [
  { negEmoji: "\uD83D\uDE20", negLabel: "Hatred", negColor: "#e87a6a", posEmoji: "\uD83C\uDF36️", posLabel: "Desire", posColor: "#f08868" },
  { negEmoji: "\uD83E\uDD4A", negLabel: "Conflict", negColor: "#f08a9a", posEmoji: "\uD83C\uDFB2", posLabel: "Play", posColor: "#e8c44e" },
  { negEmoji: "❄️", negLabel: "Hostility", negColor: "#7ec8f0", posEmoji: "\uD83E\uDD1D", posLabel: "Friendship", posColor: "#8aa8d8" },
  { negEmoji: "\uD83E\uDEA8", negLabel: "Stagnation", negColor: "#a89cf0", posEmoji: "\uD83D\uDEE0️", posLabel: "Commitment", posColor: "#e8a84e" },
  { negEmoji: "\uD83C\uDF2B️", negLabel: "Indifference", negColor: "#98a0a8", posEmoji: "\uD83C\uDFE0", posLabel: "Warmth", posColor: "#e8b878" },
  { negEmoji: "\uD83D\uDC0D", negLabel: "Envy", negColor: "#88c888", posEmoji: "\uD83D\uDD4A️", posLabel: "Devotion", posColor: "#c8d8f0" }
];
var PAIR_EMOJI_ALIAS = {
  "\uD83E\uDD2C": "\uD83D\uDE20",
  "\uD83D\uDE21": "\uD83D\uDE20",
  "\uD83D\uDC9B": "\uD83E\uDD1D"
};
function normPairEmoji(raw) {
  const clean = raw.replace(/\uFE0F/g, "");
  return PAIR_EMOJI_ALIAS[clean] ?? clean;
}
function parseMatrixTokens(raw) {
  const map = new Map;
  const re = /([^\s\[\]|]+)\s*\[\s*([+-]?\d+)\s*,\s*([^\]]+?)\s*\]/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    map.set(normPairEmoji(m[1]), { val: parseInt(m[2], 10) || 0, acc: m[3].trim() });
  }
  return map;
}
function parseFallbackMatrixStats(raw) {
  const stats = [];
  for (const part of raw.split(/[|\n,]+/)) {
    const m = part.trim().match(/^([^\s\d+-]+)\s*[:=]?\s*([+-]?\d+)$/);
    if (m)
      stats.push({ icon: m[1], val: parseInt(m[2], 10) || 0 });
  }
  return stats;
}
function shortBadge(raw, maxLen = 28) {
  const clean = normText(raw);
  if (!clean)
    return "";
  const head = clean.split(/\s+[—–-]\s+|\s*[:;|]\s*/)[0].trim() || clean;
  return head.length > maxLen ? `${head.slice(0, maxLen - 1).trimEnd()}…` : head;
}
function renderPairs(root, container, expandedCards, onToggle) {
  const entries = childrenByTag(root, "pair");
  if (!entries.length)
    return false;
  for (const entry of entries) {
    const names = childText(entry, "names") || childText(entry, "name") || "Pair";
    const mode = childText(entry, "mode").replace(/^mode:\s*/i, "");
    const damRaw = childText(entry, "dam");
    const matrixRaw = childText(entry, "matrix");
    const wallRaw = childText(entry, "wall").replace(/^wall:\s*/i, "");
    const eVal = damRaw.match(/E:\s*([^\s]+)/i)?.[1];
    const lVal = damRaw.match(/L:\s*([^\s]+)/i)?.[1];
    const gateVal = damRaw.match(/Gate:\s*([^\s]+)/i)?.[1];
    const tokens = parseMatrixTokens(matrixRaw);
    const card = makeCollapsibleCard({
      cardId: `pair:${names}`,
      icon: "\uD83D\uDC9A",
      title: names,
      badge: shortBadge(mode || "PAIR"),
      accentColor: "#4ade80",
      expandedCards,
      onToggle
    }, (body) => {
      if (eVal || lVal || gateVal) {
        const chips = el2("div", "la-meta-bar");
        if (eVal)
          chips.append(el2("span", "la-meta-chip", `E · ${eVal}`));
        if (lVal)
          chips.append(el2("span", "la-meta-chip", `L · ${lVal}`));
        if (gateVal)
          chips.append(el2("span", "la-meta-chip", `Gate · ${gateVal}`));
        body.append(chips);
      }
      const hasVexaAxis = tokens.size > 0 && PAIR_AXES.some((a) => tokens.has(normPairEmoji(a.negEmoji)) || tokens.has(normPairEmoji(a.posEmoji)));
      if (hasVexaAxis) {
        const stack = el2("div", "la-axis-stack");
        for (const axis of PAIR_AXES) {
          const neg = tokens.get(normPairEmoji(axis.negEmoji)) ?? { val: 0, acc: "0" };
          const pos = tokens.get(normPairEmoji(axis.posEmoji)) ?? { val: 0, acc: "0" };
          const row = el2("div", "la-axis-row");
          const labels = el2("div", "la-axis-labels");
          const leftLbl = el2("span", "la-axis-side la-axis-neg");
          leftLbl.style.color = axis.negColor;
          leftLbl.append(document.createTextNode(`${axis.negEmoji} ${axis.negLabel} `), el2("strong", undefined, String(neg.val)), el2("small", "la-axis-acc", ` acc ${neg.acc}`));
          const rightLbl = el2("span", "la-axis-side la-axis-pos");
          rightLbl.style.color = axis.posColor;
          rightLbl.append(document.createTextNode(`${axis.posEmoji} ${axis.posLabel} `), el2("strong", undefined, String(pos.val)), el2("small", "la-axis-acc", ` acc ${pos.acc}`));
          labels.append(leftLbl, rightLbl);
          const track = el2("div", "la-axis-track");
          const negHalf = el2("div", "la-axis-half la-axis-half-neg");
          const negFill = el2("div", "la-axis-fill");
          negFill.style.width = `${Math.min(100, Math.max(0, neg.val) * 6.5)}%`;
          negFill.style.background = axis.negColor;
          negHalf.append(negFill);
          const posHalf = el2("div", "la-axis-half la-axis-half-pos");
          const posFill = el2("div", "la-axis-fill");
          posFill.style.width = `${Math.min(100, Math.max(0, pos.val) * 6.5)}%`;
          posFill.style.background = axis.posColor;
          posHalf.append(posFill);
          track.append(negHalf, el2("div", "la-axis-center"), posHalf);
          row.append(labels, track);
          stack.append(row);
        }
        body.append(stack);
      } else if (matrixRaw) {
        const fallbackStats = parseFallbackMatrixStats(matrixRaw);
        if (fallbackStats.length > 0) {
          const maxStat = Math.max(10, ...fallbackStats.map((s) => Math.abs(s.val)));
          const grid = el2("div", "la-stat-grid");
          for (const stat of fallbackStats) {
            const cell = el2("div", "la-stat-cell");
            const head = el2("div", "la-stat-head");
            head.append(el2("span", undefined, stat.icon), el2("strong", undefined, String(stat.val)));
            const track = el2("div", "la-stat-track");
            const fill = el2("div", "la-stat-fill");
            fill.style.width = `${Math.min(100, Math.max(4, Math.abs(stat.val) / maxStat * 100))}%`;
            track.append(fill);
            cell.append(head, track);
            grid.append(cell);
          }
          body.append(grid);
        } else {
          body.append(el2("div", "la-card-detail-text", matrixRaw));
        }
      }
      if (wallRaw && !isEmptyVal(wallRaw)) {
        body.append(el2("div", "la-card-footer", `Wall: ${wallRaw}`));
      }
    });
    container.append(card);
  }
  return true;
}
function parseReputationScore(scoreRaw, standingRaw) {
  const numMatch = (scoreRaw || standingRaw).match(/([+-]?\d{1,4})/);
  if (numMatch) {
    const n = Math.max(-1000, Math.min(1000, parseInt(numMatch[1], 10) || 0));
    return { score: n, estimated: false };
  }
  const s = standingRaw.toLowerCase();
  if (/hated|nemesis|exiled|severed|betrayed|blood/.test(s))
    return { score: -750, estimated: true };
  if (/hostile|enemy|despised|wanted/.test(s))
    return { score: -550, estimated: true };
  if (/unfriendly|suspicious|wary|cold|strained|distrust/.test(s))
    return { score: -250, estimated: true };
  if (/revered|exalted|devoted|legendary|idolized/.test(s))
    return { score: 800, estimated: true };
  if (/honored|trusted|allied|loyal|respected/.test(s))
    return { score: 550, estimated: true };
  if (/friendly|warm|favored|liked|cordial/.test(s))
    return { score: 280, estimated: true };
  return { score: 0, estimated: true };
}
function reputationColor(score) {
  if (score <= -500)
    return "#e86a6a";
  if (score < -80)
    return "#e89b6a";
  if (score >= 500)
    return "#4ade80";
  if (score > 80)
    return "#7ec8f0";
  return "#c4b59d";
}
function renderReputation(root, container, expandedCards, onToggle) {
  const entries = childrenByTag(root, "ent_rep");
  if (!entries.length)
    return false;
  for (let i = 0;i < entries.length; i++) {
    const entry = entries[i];
    const name = childText(entry, "name") || "Faction";
    const scoreRaw = childText(entry, "score") || childText(entry, "value") || childText(entry, "rep");
    const standingRaw = childText(entry, "standing");
    const noteRaw = childText(entry, "note") || childText(entry, "details") || childText(entry, "reason");
    const buffRaw = childText(entry, "buff") || childText(entry, "effect") || childText(entry, "modifier");
    const { score, estimated } = parseReputationScore(scoreRaw, standingRaw);
    const color = reputationColor(score);
    const tierLabel = shortBadge(standingRaw || (score > 80 ? "Friendly" : score < -80 ? "Hostile" : "Neutral"), 24);
    const card = makeCollapsibleCard({
      cardId: `reputation:${name}:${i}`,
      icon: "⭐",
      title: name,
      badge: tierLabel,
      accentColor: color,
      expandedCards,
      onToggle
    }, (body) => {
      const meter = el2("div", "la-rep-meter");
      const head = el2("div", "la-rep-head");
      const tierEl = el2("span", "la-rep-tier", tierLabel);
      tierEl.style.color = color;
      const scoreText = `${score > 0 ? "+" : ""}${score}${estimated ? " (est.)" : ""}`;
      head.append(tierEl, el2("span", "la-rep-score", scoreText));
      const track = el2("div", "la-axis-track");
      const negHalf = el2("div", "la-axis-half la-axis-half-neg");
      const negFill = el2("div", "la-axis-fill");
      negFill.style.width = score < 0 ? `${Math.min(100, Math.abs(score) / 1000 * 100)}%` : "0%";
      negFill.style.background = color;
      negHalf.append(negFill);
      const posHalf = el2("div", "la-axis-half la-axis-half-pos");
      const posFill = el2("div", "la-axis-fill");
      posFill.style.width = score > 0 ? `${Math.min(100, score / 1000 * 100)}%` : "0%";
      posFill.style.background = color;
      posHalf.append(posFill);
      track.append(negHalf, el2("div", "la-axis-center"), posHalf);
      const scale = el2("div", "la-rep-scale");
      scale.append(el2("span", undefined, "-1000"), el2("span", undefined, "0"), el2("span", undefined, "+1000"));
      meter.append(head, track, scale);
      body.append(meter);
      if (standingRaw && standingRaw !== tierLabel) {
        const row = el2("div", "la-card-detail");
        row.append(el2("div", "la-card-detail-title", "STANDING"), el2("div", "la-card-detail-text", standingRaw));
        body.append(row);
      }
      if (noteRaw) {
        const row = el2("div", "la-card-detail");
        row.append(el2("div", "la-card-detail-title", "NOTES"), el2("div", "la-card-detail-text", noteRaw));
        body.append(row);
      }
      if (buffRaw) {
        const row = el2("div", "la-card-detail");
        row.append(el2("div", "la-card-detail-title", "EFFECT"), el2("div", "la-card-detail-text", buffRaw));
        body.append(row);
      }
    });
    container.append(card);
  }
  return true;
}
function renderTracks(root, container) {
  const mains = childrenByTag(root, "main");
  const tracks = childrenByTag(root, "track");
  const histories = childrenByTag(root, "history");
  if (!mains.length && !tracks.length && !histories.length)
    return false;
  for (const m of mains) {
    const text = normText(m.textContent);
    if (!text || isEmptyVal(text))
      continue;
    const box = el2("div", "la-flat-panel la-flat-highlight");
    box.append(el2("div", "la-flat-badge", "\uD83E\uDDF5 MAIN TRACK"), el2("div", "la-flat-text", text));
    container.append(box);
  }
  for (const tr of tracks) {
    const text = normText(tr.textContent);
    if (!text || isEmptyVal(text))
      continue;
    const parts = text.split("|").map((s) => s.trim()).filter(Boolean);
    const box = el2("div", "la-flat-panel");
    if (parts.length >= 2) {
      const head = el2("div", "la-flat-row-head");
      head.append(el2("span", "la-flat-title", parts[0]));
      head.append(el2("span", "la-card-badge", parts[1]));
      box.append(head);
      if (parts.length > 2)
        box.append(el2("div", "la-flat-text", parts.slice(2).join(" · ")));
    } else {
      box.append(el2("div", "la-flat-text", text));
    }
    container.append(box);
  }
  for (const h of histories) {
    const text = normText(h.textContent);
    if (!text || isEmptyVal(text))
      continue;
    const box = el2("div", "la-flat-panel");
    box.append(el2("div", "la-flat-badge", "\uD83D\uDCDC HISTORY"), el2("div", "la-flat-text", text));
    container.append(box);
  }
  if (!container.children.length)
    renderEmpty(container, "tracks");
  return true;
}
function renderArc(root, container) {
  const fields = [
    ["info", "ARC OVERVIEW"],
    ["phase", "CURRENT PHASE"],
    ["next", "NEXT PLAYABLE BEAT"],
    ["spine", "GM PLAN"],
    ["timeline", "TIMELINE"],
    ["ki", "KI · 起"],
    ["sho", "SHŌ · 承"],
    ["ten", "TEN · 転"],
    ["ketsu", "KETSU · 結"]
  ];
  let anyFound = false;
  for (const [tag, label] of fields) {
    const val = childText(root, tag);
    if (!val || isEmptyVal(val))
      continue;
    anyFound = true;
    const box = el2("div", "la-flat-panel");
    box.append(el2("div", "la-flat-badge", label), el2("div", "la-flat-text", val));
    container.append(box);
  }
  if (!anyFound) {
    if (childrenByTag(root, "info").length || childrenByTag(root, "ki").length) {
      renderEmpty(container, "arc");
      return true;
    }
    return false;
  }
  return true;
}
function renderChekhov(root, container) {
  const groups = [
    ["chamber", "◉ CHAMBER"],
    ["locked", "\uD83D\uDD12 LOCKED"],
    ["fired", "✦ FIRED / RESOLVED"]
  ];
  let matched = false;
  for (const [tag, title] of groups) {
    const sec = childrenByTag(root, tag)[0];
    if (!sec)
      continue;
    matched = true;
    const bullets = childrenByTag(sec, "bullet");
    const texts = bullets.length ? bullets.map((b) => normText(b.textContent)).filter((t) => !isEmptyVal(t)) : [normText(sec.textContent)].filter((t) => !isEmptyVal(t));
    if (!texts.length)
      continue;
    const group = el2("div", "la-flat-group");
    group.append(el2("div", "la-flat-group-title", title));
    for (const t of texts) {
      const item = el2("div", "la-flat-panel");
      item.append(el2("div", "la-flat-text", t));
      group.append(item);
    }
    container.append(group);
  }
  if (matched && !container.children.length)
    renderEmpty(container, "chekhov");
  return matched;
}
function renderLeads(root, container) {
  const groups = [
    ["active_leads", "\uD83D\uDCCC ACTIVE LEADS & JOBS"],
    ["usable", "\uD83D\uDD11 CONTACTS, LEVERAGE & HOOKS"],
    ["resolved_leads", "✓ RESOLVED THIS TURN"]
  ];
  let matched = false;
  for (const [tag, title] of groups) {
    const sec = childrenByTag(root, tag)[0];
    if (!sec)
      continue;
    matched = true;
    const leads = childrenByTag(sec, "lead");
    const texts = leads.length ? leads.map((l) => normText(l.textContent)).filter((t) => !isEmptyVal(t)) : [normText(sec.textContent)].filter((t) => !isEmptyVal(t));
    if (!texts.length)
      continue;
    const group = el2("div", "la-flat-group");
    group.append(el2("div", "la-flat-group-title", title));
    for (const t of texts) {
      const parts = t.split("|").map((s) => s.trim()).filter(Boolean);
      const item = el2("div", "la-flat-panel");
      if (parts.length >= 3) {
        const head = el2("div", "la-flat-row-head");
        head.append(el2("span", "la-flat-title", parts[0]), el2("span", "la-flat-meta", `· ${parts[1]}`));
        item.append(head, el2("div", "la-flat-text", parts.slice(2).join(" | ")));
      } else {
        item.append(el2("div", "la-flat-text", t));
      }
      group.append(item);
    }
    container.append(group);
  }
  if (matched && !container.children.length)
    renderEmpty(container, "leads");
  return matched;
}
function splitTopLevel(raw) {
  const parts = [];
  let buf = "";
  let depth = 0;
  for (const ch of raw) {
    if (ch === "(" || ch === "[" || ch === "{") {
      depth++;
      buf += ch;
    } else if (ch === ")" || ch === "]" || ch === "}") {
      if (depth > 0)
        depth--;
      buf += ch;
    } else if ((ch === "," || ch === ";") && depth === 0) {
      const trimmed = buf.trim();
      if (trimmed)
        parts.push(trimmed);
      buf = "";
    } else {
      buf += ch;
    }
  }
  const tail = buf.trim();
  if (tail)
    parts.push(tail);
  return parts;
}
var CURRENCY_RE = /^(?:[$€£¥₩]\s*\d|\d[\d.,]*\s*(?:eddies|eb|eurodollars?|credits?|gold|gp|sp|cp|coins?|yen|dollars?|bucks|caps|gil|septims?)\b)/i;
function parseItemEntry(raw) {
  const match = raw.match(/^([^(]+?)\s*\(([\s\S]+)\)\s*$/);
  if (!match)
    return { main: raw, detail: "", subItems: [] };
  const main = match[1].trim();
  const inner = match[2].trim();
  const colonIdx = inner.indexOf(":");
  if (colonIdx > 0) {
    const prefix = inner.slice(0, colonIdx + 1).trim();
    const rest = inner.slice(colonIdx + 1).trim();
    const sub = splitTopLevel(rest);
    if (sub.length >= 2) {
      return { main, detail: prefix, subItems: sub };
    }
  }
  return { main, detail: inner, subItems: [] };
}
function itemGlyph(name, container) {
  if (container || /\b(?:tote|bag|pack|pouch|case|chest|backpack)\b/i.test(name))
    return "\uD83C\uDF92";
  if (/\b(?:keycard|key|pass|badge)\b/i.test(name))
    return "\uD83D\uDD11";
  if (/\b(?:potion|elixir|tonic|vial|medicine|medkit)\b/i.test(name))
    return "\uD83E\uDDEA";
  if (/\b(?:sword|dagger|bow|blade|pistol|rifle)\b/i.test(name))
    return "⚔️";
  if (/\b(?:armor|armour|shield|cloak|helmet|boots)\b/i.test(name))
    return "\uD83D\uDEE1️";
  if (/\b(?:phone|agent|radio|scanner|terminal)\b/i.test(name))
    return "\uD83D\uDCDF";
  if (/\b(?:book|letter|scroll|journal)\b/i.test(name))
    return "\uD83D\uDCDC";
  return "\uD83D\uDCE6";
}
function renderInventory(root, container, selection) {
  const tracked = renderTrackedInventory(root, container, selection);
  const slots = [
    ["inv", "\uD83C\uDF92", "ITEMS"],
    ["titles", "\uD83C\uDFF7️", "TRAITS"],
    ["status", "♥", "STATUS"]
  ];
  let matched = tracked;
  for (const [tag, icon, label] of slots) {
    const val = childText(root, tag);
    if (!val || tag === "inv" && (isEmptyVal(val) || tracked && /^none\.?$/i.test(val)))
      continue;
    matched = true;
    const box = el2("div", "la-flat-panel");
    box.append(el2("div", "la-flat-badge", `${icon} ${tracked && tag === "inv" ? "LEGACY ITEMS" : label}`));
    const entries = splitTopLevel(val);
    const isTrait = tag === "titles";
    if (tag === "inv" || isTrait) {
      if (!entries.length) {
        box.append(el2("div", "la-flat-text", val));
        container.append(box);
        continue;
      }
      const currency = isTrait ? [] : entries.filter((entry) => CURRENCY_RE.test(entry));
      const items = entries.filter((entry) => isTrait || !CURRENCY_RE.test(entry)).map((entry) => {
        if (!isTrait)
          return parseItemEntry(entry);
        const match = entry.match(/^([^(]+?)\s*\(([\s\S]+)\)\s*$/);
        return { main: match?.[1].trim() ?? entry, detail: match?.[2].trim() ?? "", subItems: [] };
      });
      if (!isTrait)
        items.sort((a, b) => Number(Boolean(a.detail)) - Number(Boolean(b.detail)) || a.main.localeCompare(b.main));
      if (currency.length) {
        const wallet = el2("div", "la-inv-currency-row");
        wallet.append(el2("strong", "la-inv-wallet-label", "Wallet"));
        for (const entry of currency)
          wallet.append(el2("span", "la-inv-currency", `\uD83D\uDCB0 ${entry}`));
        box.append(wallet);
      }
      if (items.length) {
        const grid = el2("div", isTrait ? "la-inv-grid la-trait-grid" : "la-inv-grid");
        grid.setAttribute("role", "group");
        grid.setAttribute("aria-label", isTrait ? "Trait slots" : "Backpack slots");
        const inspector = el2("div", "la-inv-inspector");
        inspector.setAttribute("role", "region");
        inspector.setAttribute("aria-label", isTrait ? "Trait details" : "Item details");
        const keyPrefix = isTrait ? "trait-slot:" : "inventory-slot:";
        let active;
        const occurrences = new Map;
        for (const item of items) {
          const count = occurrences.get(item.main) ?? 0;
          occurrences.set(item.main, count + 1);
          const key = `${keyPrefix}${JSON.stringify([item.main, count])}`;
          const stack = isTrait ? null : item.main.match(/^(.+?)\s+[×x]([1-9]\d*)$/i);
          const name = stack?.[1] ?? item.main;
          const slot = el2("button", "la-inv-item");
          slot.type = "button";
          slot.setAttribute("aria-pressed", "false");
          if (stack)
            slot.setAttribute("aria-label", item.main);
          const glyph = el2("span", "la-inv-glyph", isTrait ? /^(?:Buff|Effect|Modifier|Bonus)\s*:/i.test(item.detail) ? "✦" : "\uD83C\uDFF7️" : itemGlyph(name, item.subItems.length > 0));
          glyph.setAttribute("aria-hidden", "true");
          slot.append(glyph, el2("span", "la-inv-item-main", name));
          if (stack)
            slot.append(el2("span", "la-inv-quantity", `×${stack[2]}`));
          const inspect = () => {
            active?.setAttribute("aria-pressed", "false");
            slot.setAttribute("aria-pressed", "true");
            active = slot;
            inspector.replaceChildren(el2("strong", "la-inv-inspector-title", item.main));
            if (item.detail) {
              const effect = isTrait ? item.detail.match(/^(Buff|Effect|Modifier|Bonus)\s*:\s*([\s\S]+)$/i) : null;
              if (effect) {
                const row = el2("div", "la-trait-effect");
                row.append(el2("strong", "la-trait-effect-label", effect[1]), el2("span", undefined, effect[2]));
                inspector.append(row);
              } else
                inspector.append(el2("div", "la-inv-item-detail", item.detail));
            }
            if (item.subItems.length) {
              const list = el2("ul", "la-inv-sublist");
              for (const entry of item.subItems)
                list.append(el2("li", undefined, entry));
              inspector.append(list);
            } else if (!item.detail)
              inspector.append(el2("div", "la-inv-item-detail", isTrait ? "No effect recorded." : "No additional details recorded."));
          };
          slot.addEventListener("click", () => {
            for (const current of selection)
              if (current.startsWith(keyPrefix))
                selection.delete(current);
            selection.add(key);
            inspect();
          });
          if (selection.has(key))
            inspect();
          grid.append(slot);
        }
        if (!active)
          inspector.append(el2("div", "la-inv-item-detail", isTrait ? "Select a trait to inspect its details." : "Select an item to inspect it."));
        box.append(grid, inspector);
      }
    } else {
      const chips = el2("div", "la-inv-chips");
      for (const entry of entries.length ? entries : [val])
        chips.append(el2("span", "la-inv-chip", entry));
      box.append(chips);
    }
    container.append(box);
  }
  return matched;
}
function renderStoryNotes(root, container) {
  const fields = [
    ["threads", "THREADS"],
    ["seeds", "SEEDS"],
    ["motives", "MOTIVES"],
    ["horizon", "HORIZON"],
    ["GremlinNote", "GREMLIN NOTE"],
    ["heckle", "WORLD TURN"]
  ];
  let matched = false;
  for (const [tag, label] of fields) {
    const val = childText(root, tag);
    if (!val || isEmptyVal(val))
      continue;
    matched = true;
    const box = el2("div", "la-flat-panel");
    box.append(el2("div", "la-flat-badge", label), el2("div", "la-flat-text", val));
    container.append(box);
  }
  return matched;
}
function renderNotebook(root, container) {
  const entries = [...childrenByTag(root, "ent"), ...childrenByTag(root, "note")];
  if (!entries.length)
    return false;
  for (const entry of entries) {
    const text = normText(entry.textContent);
    if (!text)
      continue;
    const row = el2("div", "la-nb-row");
    row.append(el2("span", "la-nb-icon", "✏️"), el2("div", "la-flat-text", text));
    container.append(row);
  }
  return true;
}
function renderVent(root, container) {
  const vents = childrenByTag(root, "vent");
  const texts = vents.length ? vents.map((v) => normText(v.textContent)).filter((t) => !isEmptyVal(t)) : [normText(root.textContent)].filter((t) => !isEmptyVal(t));
  if (!texts.length) {
    renderEmpty(container, "vent");
    return true;
  }
  for (const t of texts) {
    const box = el2("div", "la-flat-panel");
    box.append(el2("div", "la-flat-text", t));
    container.append(box);
  }
  return true;
}
function renderGeneric(root, container, sectionId, sectionColor, collapsible, expandedCards, onToggle) {
  const children = Array.from(root.children);
  if (!children.length) {
    const text = normText(root.textContent);
    if (!text || isEmptyVal(text)) {
      renderEmpty(container, sectionId);
      return;
    }
    const box = el2("div", "la-flat-panel");
    box.append(el2("div", "la-flat-text", text));
    container.append(box);
    return;
  }
  for (let i = 0;i < children.length; i++) {
    const child = children[i];
    const subChildren = Array.from(child.children);
    const nameEl = subChildren.find((c) => ["name", "names", "pair", "title"].includes(c.tagName.toLowerCase()));
    const badgeEl = subChildren.find((c) => ["standing", "mode", "status", "salience"].includes(c.tagName.toLowerCase()));
    const title = nameEl ? normText(nameEl.textContent) : child.tagName.replace(/_/g, " ");
    const badge = badgeEl ? shortBadge(normText(badgeEl.textContent)) : undefined;
    const buildBody = (body) => {
      if (!subChildren.length) {
        const t = normText(child.textContent);
        if (t)
          body.append(el2("div", "la-flat-text", t));
        return;
      }
      for (const sc of subChildren) {
        if (sc === nameEl)
          continue;
        const val = normText(sc.textContent);
        if (!val)
          continue;
        const row = el2("div", "la-card-detail");
        row.append(el2("div", "la-card-detail-title", sc.tagName.replace(/_/g, " ").toUpperCase()), el2("div", "la-card-detail-text", val));
        body.append(row);
      }
    };
    if (collapsible) {
      container.append(makeCollapsibleCard({
        cardId: `${sectionId}:${title}:${i}`,
        icon: "•",
        title,
        badge,
        accentColor: sectionColor,
        expandedCards,
        onToggle
      }, buildBody));
    } else {
      const box = el2("div", "la-flat-panel");
      if (subChildren.length) {
        box.append(el2("div", "la-flat-badge", title.toUpperCase()));
        buildBody(box);
      } else {
        box.append(el2("div", "la-flat-badge", child.tagName.replace(/_/g, " ").toUpperCase()));
        box.append(el2("div", "la-flat-text", normText(child.textContent)));
      }
      container.append(box);
    }
  }
}
function renderStateSection(opts) {
  const { sectionId, sectionLabel, sectionColor, collapsible, raw, container, expandedCards, onToggle } = opts;
  let agendaNotes = [], sectionXml = raw;
  if (sectionId === "offscreen_agendas") {
    try {
      const { notes, rowsXml } = projectOffscreenNotes(raw.trim());
      agendaNotes = notes;
      sectionXml = rowsXml ?? raw;
    } catch {}
  }
  const { root, blocked } = parseSectionXml(sectionXml);
  if (blocked) {
    renderEmpty(container, sectionLabel);
    return;
  }
  if (!root) {
    const fallback = normText(raw);
    if (!fallback || isEmptyVal(fallback)) {
      renderEmpty(container, sectionLabel);
      return;
    }
    const box = el2("div", "la-flat-panel");
    box.append(el2("div", "la-flat-text", fallback));
    container.append(box);
    return;
  }
  if (agendaNotes.length) {
    const notes = el2("section", "la-flat-panel");
    notes.setAttribute("aria-label", "Legacy off-screen notes");
    notes.append(el2("div", "la-flat-badge", "Legacy off-screen notes (read-only)"), ...agendaNotes.map((note) => el2("div", "la-flat-text", normText(note))));
    container.append(notes);
  }
  let handled = false;
  switch (sectionId) {
    case "world":
      handled = renderWorld(root, container);
      break;
    case "onscreen":
    case "offscreen_agendas":
      handled = renderAgendaCards(sectionId, root, container, expandedCards, onToggle) || agendaNotes.length > 0;
      break;
    case "locations":
      handled = renderLocations(root, container, expandedCards, onToggle);
      break;
    case "entityMem":
      handled = renderEntityMemory(root, container, expandedCards, onToggle);
      break;
    case "entity_state":
      handled = renderEntityProfile(root, container, expandedCards, onToggle);
      break;
    case "thoughts":
      handled = renderThoughts(root, container, expandedCards, onToggle);
      break;
    case "dam":
      handled = renderDams(root, container, expandedCards, onToggle);
      break;
    case "pair":
      handled = renderPairs(root, container, expandedCards, onToggle);
      break;
    case "reputation":
      handled = renderReputation(root, container, expandedCards, onToggle);
      break;
    case "tracks":
      handled = renderTracks(root, container);
      break;
    case "arc":
      handled = renderArc(root, container);
      break;
    case "chekhov":
      handled = renderChekhov(root, container);
      break;
    case "leads":
      handled = renderLeads(root, container);
      break;
    case "inv":
      handled = renderInventory(root, container, expandedCards);
      break;
    case "story_notes":
      handled = renderStoryNotes(root, container);
      break;
    case "notebook":
      handled = renderNotebook(root, container);
      break;
    case "vent":
      handled = renderVent(root, container);
      break;
  }
  if (!handled) {
    renderGeneric(root, container, sectionId, sectionColor, collapsible, expandedCards, onToggle);
  }
}

// src/ledger-menu.ts
var empty = "∅";
var menuId = 0;
function el3(tag, style, text) {
  const result = document.createElement(tag);
  result.className = `la-gr-${style}`;
  if (text !== undefined)
    result.textContent = text;
  return result;
}
function key(node) {
  return node.localName.toLowerCase();
}
function label2(name) {
  return name.replace(/[_-]/g, " ").replace(/^./, (c) => c.toUpperCase());
}
function text(node) {
  return node.textContent?.trim() || empty;
}
function parts(node) {
  return Array.from(node.childNodes).filter((n) => n.nodeType === 1 || (n.nodeType === 3 || n.nodeType === 4) && n.textContent?.trim());
}
function pair(name, value) {
  const row = el3("div", "pair");
  row.append(el3("dt", "key", name));
  const dd = el3("dd", "value");
  dd.append(value);
  row.append(dd);
  return row;
}
function content(node) {
  if (!node.childElementCount && !node.attributes.length)
    return el3("div", "prose", text(node));
  const box = el3("dl", "record");
  for (const attr of Array.from(node.attributes))
    box.append(pair(label2(attr.name), attr.value || empty));
  for (const part of parts(node)) {
    if (part.nodeType === 1) {
      const child = part;
      box.append(pair(label2(child.localName), content(child)));
    } else
      box.append(pair("Text", text(part)));
  }
  return box;
}
function fields(nodes, names) {
  const values = new Map;
  const extra = [];
  function add(name, value) {
    const known = names.find((n) => n.toLowerCase() === name.toLowerCase());
    if (known && !values.has(known))
      values.set(known, value);
    else
      extra.push({ name: known || label2(name), value });
  }
  for (const node of nodes) {
    for (const attr of Array.from(node.attributes))
      add(attr.name, attr.value || empty);
    for (const part of parts(node)) {
      if (part.nodeType === 1) {
        const child = part;
        add(child.localName, child.childElementCount || child.attributes.length ? content(child) : text(child));
        continue;
      }
      for (const token of text(part).split(/\s*[|;\n]\s*(?=[\w -]+\s*[:=]|Level\s+\d)/i)) {
        const match = /^([\w -]+?)\s*[:=]\s*([\s\S]*)$/.exec(token) || /^(Level)\s+(\d[\s\S]*)$/i.exec(token);
        if (match)
          add(match[1].trim(), match[2].trim() || empty);
        else if (token.trim() && token.trim() !== empty)
          extra.push({ name: label2(node.localName), value: token.trim() });
      }
    }
  }
  return { values, extra };
}
function metric(name, value, style = "metric") {
  const item = el3("div", style);
  item.append(el3("span", "key", name));
  const number = el3("div", "number");
  number.append(value);
  item.append(number);
  if (typeof value === "string" && ["EXP", "HP", "MP", "STM"].includes(name)) {
    const ratio = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(value);
    if (ratio && Number.isFinite(+ratio[2]) && +ratio[2] > 0 && +ratio[1] <= +ratio[2]) {
      const bar = el3("progress", "bar");
      bar.setAttribute("aria-label", name);
      bar.max = +ratio[2];
      bar.value = +ratio[1];
      item.append(bar);
    }
  }
  return item;
}
function renderLedgerMenu(root) {
  const menu = el3("section", "menu");
  menu.setAttribute("aria-label", "Ledger");
  const entries = Array.from(root.children).flatMap((node) => key(node) === "ledger_status" ? Array.from(node.children) : [node]);
  const remaining = new Set(entries);
  function take(name) {
    const found = entries.filter((node) => key(node) === name);
    found.forEach((node) => remaining.delete(node));
    return found;
  }
  function section(title, nodes, disclosure = false) {
    const box = disclosure ? el3("details", "disclosure") : el3("section", "section");
    box.append(disclosure ? el3("summary", "title", title) : el3("h3", "title", title));
    for (const node of nodes)
      box.append(content(node));
    if (!nodes.length)
      box.append(el3("div", "prose", empty));
    return box;
  }
  function stats(title, name, labels, style) {
    const box = el3("section", "section");
    box.append(el3("h3", "title", title));
    const grid = el3("div", style);
    const { values, extra } = fields(take(name), labels);
    for (const k of labels)
      grid.append(metric(k, values.get(k) ?? empty));
    box.append(grid);
    if (extra.length)
      box.append(extraList(extra));
    return box;
  }
  function extraList(items) {
    const list = el3("dl", "record");
    for (const { name, value } of items)
      list.append(pair(name, value));
    return list;
  }
  const identity = fields(take("identity"), ["Host", "Race", "Class"]);
  const progression = fields(take("progression"), ["Level", "EXP", "SC"]);
  const header = el3("header", "header");
  const profile = el3("div", "profile");
  const host = el3("h2", "host");
  host.append(identity.values.get("Host") ?? empty);
  profile.append(el3("span", "key", "Host"), host, extraList(["Race", "Class"].map((name) => ({ name, value: identity.values.get(name) ?? empty }))));
  header.append(metric("Level", progression.values.get("Level") ?? empty, "medallion"), profile);
  const totals = el3("div", "totals");
  for (const k of ["EXP", "SC"])
    totals.append(metric(k, progression.values.get(k) ?? empty));
  header.append(totals);
  menu.append(header);
  const nav = el3("div", "nav");
  nav.setAttribute("role", "tablist");
  nav.setAttribute("aria-label", "Ledger pages");
  menu.append(nav);
  const id = `la-gr-${++menuId}`;
  const buttons = [];
  const panels = [];
  function select(index) {
    buttons.forEach((button, i) => {
      button.setAttribute("aria-selected", String(index === i));
      button.tabIndex = i === index ? 0 : -1;
      panels[i].hidden = i !== index;
    });
  }
  for (const title of ["Overview", "Abilities", "Quests", "This turn"]) {
    const i = buttons.length;
    const button = el3("button", "tab", title);
    button.type = "button";
    button.setAttribute("role", "tab");
    button.id = `${id}-tab-${i}`;
    const panel = el3("div", "panel");
    panel.id = `${id}-panel-${i}`;
    panel.tabIndex = 0;
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", button.id);
    button.setAttribute("aria-controls", panel.id);
    button.addEventListener("click", () => select(i));
    button.addEventListener("keydown", (event) => {
      const last = buttons.length - 1;
      const target = { ArrowLeft: i === 0 ? last : i - 1, ArrowRight: i === last ? 0 : i + 1, Home: 0, End: last }[event.key];
      if (typeof target !== "number")
        return;
      event.preventDefault();
      select(target);
      buttons[target].focus();
    });
    buttons.push(button);
    panels.push(panel);
    nav.append(button);
    menu.append(panel);
  }
  const [overview, abilities, quests, turn] = panels;
  overview.append(stats("Resources", "pools", ["HP", "MP", "STM"], "resources"), stats("Attributes", "attributes", ["STR", "DEX", "INT", "VIT", "LCK", "CHR"], "attributes"));
  for (const [title, name] of [["Reputation", "reputation"], ["Equipment effects", "equipment_effects"], ["Class progress", "class_evidence"]])
    overview.append(section(title, take(name)));
  const awakening = el3("details", "disclosure");
  awakening.append(el3("summary", "title", "Awakening"));
  for (const name of ["activation", "awakening_evidence", "reveal_event"])
    awakening.append(section(label2(name), take(name)));
  overview.append(awakening);
  abilities.append(section("Skills", take("skills")), section("Feats", take("feats")));
  quests.append(section("Quests", take("quests")));
  turn.append(section("Transactions", take("transactions")), section("Notifications", take("notifications")), section("Checks", take("checks"), true));
  const other = [...identity.extra, ...progression.extra];
  for (const part of parts(root))
    if (part.nodeType !== 1)
      other.push({ name: "Ledger", value: text(part) });
  for (const node of remaining)
    other.push({ name: label2(node.localName), value: content(node) });
  for (const status of Array.from(root.children).filter((node) => key(node) === "ledger_status")) {
    for (const attr of Array.from(status.attributes))
      other.push({ name: label2(attr.name), value: attr.value || empty });
    for (const part of parts(status))
      if (part.nodeType !== 1)
        other.push({ name: "Ledger status", value: text(part) });
  }
  if (other.length)
    overview.append(extraList(other));
  select(0);
  return menu;
}
var ledgerMenuCss = `
.la-gr-menu {
  --la-gr-foil: #eed3a4; --la-gr-lilac: #efe3f5; --la-gr-muted: #c3aeca; --la-gr-line: #77596f;
  container: la-gr-ledger / inline-size; min-width: 0; max-width: 100%; isolation: isolate;
  font: calc(14px * var(--lumiverse-font-scale, 1))/1.48 var(--lumiverse-font-family, system-ui, sans-serif);
  color: var(--la-gr-lilac); background: linear-gradient(115deg,#302034,#201523 75%); border: 1px solid #826977;
  border-radius: .65em; box-shadow: inset 0 0 0 3px #241926, 0 .4em 1.3em #140c192e; overflow-wrap: anywhere;
}
.la-gr-menu *, .la-gr-menu *::before { box-sizing: border-box; min-width: 0; }
.la-gr-header { display: grid; grid-template-columns: minmax(4.4em,auto) minmax(0,1fr); align-items: center; gap: .8em 1.1em; padding: 1.1em; background: radial-gradient(ellipse at top left,#66445594,transparent 65%); border-bottom: 3px double #9a7e7c; }
.la-gr-medallion { align-self: start; max-width: 9em; border: 3px double #bfa483; border-radius: 45% 45% 48% 48%; text-align: center; padding: .65em .5em; color: var(--la-gr-foil); background: linear-gradient(145deg,#624c50,#332338 48%,#513e47); box-shadow: 0 0 0 2px #2b1e2f,0 0 0 3px #8b7173; }
.la-gr-medallion .la-gr-number { font: bold 1.6em/1.1 Georgia,serif; }
.la-gr-host { margin: 0; color: var(--la-gr-foil); font: 600 1.65em/1.18 Georgia,serif; }
.la-gr-key { color: var(--la-gr-muted); font-size: .84em; font-weight: 600; letter-spacing: .04em; }
.la-gr-totals { grid-column: 1/-1; display: grid; grid-template-columns: 2fr 1fr; border-top: 1px solid var(--la-gr-line); }
.la-gr-metric { padding: .55em .7em; }
.la-gr-number { font-weight: 650; font-variant-numeric: tabular-nums; white-space: pre-wrap; }
.la-gr-bar { display: block; width: 100%; height: .4em; margin-top: .45em; border: 0; border-radius: 1em; overflow: hidden; background: #1f1525; accent-color: var(--la-gr-ink,#dab58c); }
.la-gr-bar::-webkit-progress-bar { background: #1f1525; } .la-gr-bar::-webkit-progress-value { background: var(--la-gr-ink,#dab58c); }
.la-gr-nav { display: flex; flex-wrap: wrap; background: #251a2a; border-bottom: 1px solid var(--la-gr-line); }
.la-gr-tab { flex: 1 1 auto; min-height: 2.9em; padding: .45em .65em; cursor: pointer; color: var(--la-gr-muted); font: inherit; border: 0; border-bottom: 2px solid transparent; background: transparent; }
.la-gr-tab:hover { background: #473047; color: white; }
.la-gr-tab[aria-selected=true] { color: var(--la-gr-foil); background: linear-gradient(0deg,#4e3545,transparent); border-bottom-color: #e7bb86; }
.la-gr-menu :focus-visible { outline: 2px solid #f4d7aa; outline-offset: -2px; }
.la-gr-panel { padding: .9em 1.1em 1.15em; }
.la-gr-panel[hidden] { display: none; }
.la-gr-section + .la-gr-section, .la-gr-disclosure, .la-gr-panel > .la-gr-record { margin-top: 1em; }
.la-gr-title { margin: 0 0 .45em; color: var(--la-gr-foil); font: 600 1.12em/1.4 Georgia,serif; }
.la-gr-section > .la-gr-title { display: flex; align-items: center; gap: .6em; }
.la-gr-section > .la-gr-title::after { content: ''; height: 1px; flex: 1; background: linear-gradient(90deg,#866b73,transparent); }
.la-gr-resources, .la-gr-attributes { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: .45em; }
.la-gr-resources .la-gr-metric { --la-gr-ink: #e4a6ae; border: 1px solid #876977; border-top: 2px solid var(--la-gr-ink); background: linear-gradient(135deg,#493141,#2e2135); box-shadow: inset 0 0 0 2px #322437; }
.la-gr-resources .la-gr-metric:nth-child(2) { --la-gr-ink: #bca6e1; } .la-gr-resources .la-gr-metric:nth-child(3) { --la-gr-ink: #c3cea2; }
.la-gr-attributes .la-gr-metric { border-inline-start: 2px solid #987787; background: #412c413d; }
.la-gr-prose,.la-gr-value { margin: 0; white-space: pre-wrap; }
.la-gr-record { margin: .3em 0; }
.la-gr-pair { display: grid; grid-template-columns: minmax(4em,25%) minmax(0,1fr); gap: .45em; padding-block: .13em; }
.la-gr-value > .la-gr-record { margin: 0; padding-inline-start: .55em; border-inline-start: 1px solid #76576c; }
.la-gr-disclosure { border-top: 1px dashed var(--la-gr-line); padding-top: .4em; }
.la-gr-disclosure > summary { cursor: pointer; padding: .4em 0; margin: 0; }
@container la-gr-ledger (min-width: 34em) {
  .la-gr-header { grid-template-columns: auto minmax(0,1.4fr) minmax(0,1fr); }
  .la-gr-totals { grid-column: auto; border: 0; border-inline-start: 1px solid var(--la-gr-line); }
  .la-gr-attributes { grid-template-columns: repeat(6,minmax(0,1fr)); }
}
@container la-gr-ledger (max-width: 23em) {
  .la-gr-header,.la-gr-panel { padding: .75em; } .la-gr-tab { flex-basis: 50%; }
  .la-gr-value .la-gr-pair { display: block; } .la-gr-resources { gap: .25em; } .la-gr-metric { padding: .4em; }
}
`;

// src/frontend.ts
var SVG_NS = "http://www.w3.org/2000/svg";
var ATLAS_ICON_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm0 18a8 8 0 1 1 8-8 8 8 0 0 1-8 8Zm4.2-12.2-6.1 2.4-2.3 6 6.1-2.4 2.3-6Zm-4.2 5.4a1.2 1.2 0 1 1 1.2-1.2 1.2 1.2 0 0 1-1.2 1.2Z"/></svg>';
var STYLES = `
${HEALTH_STYLES}
${ledgerMenuCss}
.la-root, .la-message-panel {
  --la-base: #201720;
  --la-surface: #2a1c29;
  --la-raised: #3b2739;
  --la-line: #61465d;
  --la-ink: #fff1f7;
  --la-soft: #f0c3d9;
  --la-muted: #cbb2c6;
  --la-accent: #f7b6d3;
}
.la-root {
  box-sizing: border-box;
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  height: 100%;
  min-height: 0;
  color: var(--la-ink);
  font-family: var(--lumiverse-font-family, system-ui, -apple-system, sans-serif);
  font-size: calc(13px * var(--lumiverse-font-scale, 1));
  line-height: 1.45;
  background: var(--la-base);
}
.la-root * { box-sizing: border-box; }
.la-inline { min-width: 0; padding: 0 var(--la-card-inset) var(--la-card-inset); }
.la-inline[hidden] { display: none; }
.la-message-panel { --la-card-inset: clamp(8px, 3cqi, 12px); display: block; container: atlas-card / inline-size; box-sizing: border-box; overflow-wrap: anywhere; width: 100%; min-width: 0; max-width: 100%; margin: .55em 0 .75em; border: 1px solid var(--la-line); border-radius: 18px; background: radial-gradient(ellipse at top left, #462d43, var(--la-base) 67%); box-shadow: 0 5px 20px #130d1955; font: calc(14px * var(--lumiverse-font-scale, 1))/1.45 var(--lumiverse-font-family, system-ui, sans-serif); }
.la-quick { display: grid; grid-template-columns: minmax(0, 1fr); min-width: 0; gap: .65em; padding: var(--la-card-inset); color: var(--la-ink); font: inherit; text-align: start; white-space: normal; overflow-wrap: anywhere; }
.la-quick *, .la-quick { box-sizing: border-box; }
.la-quick[hidden], .la-quick [hidden], .la-section-grid[hidden] { display: none; }
.la-hud-header { display: flex; flex-wrap: wrap; align-items: center; gap: .55em .7em; padding-bottom: .2em; }
.la-hud-brand { margin-inline-start: auto; color: var(--la-soft); font-size: .84em; font-weight: 650; letter-spacing: .025em; }
.la-hud-sync { display: block; color: var(--la-muted); font-size: .84em; }
.la-hud-crest { display: grid; place-items: center; flex: none; width: 2.45em; aspect-ratio: 1; border-radius: 40%; background: linear-gradient(145deg, #ffdaeb, #e7b7ec); color: #4d2645; font: 750 1.1em/1 var(--lumiverse-font-family, system-ui, sans-serif); }
.la-hud-identity { min-width: 0; flex: 1 1 8em; }
.la-hud-identity strong { display: block; color: var(--la-ink); font-size: 1.18em; font-weight: 750; line-height: 1.2; }
.la-hud-label { display: block; font-size: .86em; letter-spacing: .075em; text-transform: uppercase; color: var(--la-soft); }
.la-hud-panels { display: grid; gap: .4em; }
.la-hud-condition { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.la-hud-condition-row { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: baseline; gap: .55em; }
.la-hud-scene { margin-top: .4em; }
.la-hud-scene > summary { cursor: pointer; color: var(--la-soft); }
.la-hud-scene > dl { grid-template-columns: repeat(auto-fit,minmax(min(100%, 16em),1fr)); }
.la-hud-panel { min-width: 0; padding: .48em .65em; border: 1px solid var(--la-line); border-radius: 12px; background: #2c1e2bcc; }
.la-hud-panel strong { display: block; color: var(--la-ink); }
.la-hud-world-fields { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: .35em; margin: .4em 0 0; }
.la-hud-world-fields > div { min-width: 0; padding: .3em .5em; border-radius: 5px; background: var(--la-raised); }
.la-hud-world-fields dd { margin: 0; color: var(--la-ink); }
.la-hud-world-fields > [data-world="loc"] { grid-column: 1 / -1; }
.la-hud-minimap { display: block; flex: 0 0 clamp(3em, 23%, 7em); min-width: 0; margin-inline-start: auto; padding: .2em; border: 1px solid var(--la-line); border-radius: 6px; background: var(--la-base); color: var(--la-soft); cursor: pointer; }
.la-hud-minimap svg { display: block; width: 100%; height: 2.55em; }
.la-quick-actions { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,6.5em),1fr)); gap: .35em; }
.la-quick-actions button { min-height: 2.75em; display: flex; align-items: center; justify-content: center; gap: .35em; flex-wrap: wrap; padding: .35em .5em; border-radius: 11px; }
.la-quick-actions button[aria-expanded="true"] { background: var(--la-raised); color: var(--la-ink); border-color: var(--la-accent); }
.la-quick-actions button[data-quick="full"] { background: var(--la-accent); border-color: var(--la-accent); color: #421e38; }
.la-quick-actions button[data-quick="full"]:hover, .la-quick-actions button[data-quick="full"][aria-expanded="true"] { background: #ffdaeb; }
.la-hud-action-icon { font-size: 1.2em; line-height: 1.15; }
.la-quick-recap { color: var(--la-soft); }
.la-hud-turn-log { margin: .25em 0 0; padding-inline-start: 1.25em; max-height: 6em; overflow-y: auto; }
.la-hud-resources { display: grid; gap: .35em; margin-top: .45em; }
.la-hud-resource { display: grid; gap: .1em; }
.la-hud-resource meter { width: 100%; accent-color: var(--la-accent); }
.la-quick button:focus-visible, .la-root button:focus-visible, .la-root select:focus-visible { outline: 2px solid var(--la-accent); outline-offset: 2px; }

.la-inline > .la-root { height: auto; min-width: 0; max-height: var(--la-inline-height, 60dvh); padding: var(--la-detail-inset, .65em); border: 1px solid var(--la-line); border-radius: 13px; }
.la-view-controls { display: flex; flex-direction: column; flex: none; gap: .55em; max-height: var(--la-controls-height, 28dvh); overflow-y: var(--la-view-overflow, auto); }
.la-view-picker-row { display: flex; flex-wrap: wrap; align-items: end; justify-content: flex-end; gap: .5em; min-width: 0; }
.la-field.la-section-field { display: var(--la-picker-display, none); flex: 1 1 10em; }
.la-field.la-section-field[hidden] { display: none; }
.la-section-grid { display: var(--la-section-grid-display, flex); flex-wrap: wrap; gap: 0.35em; min-width: 0; }
.la-section-grid .la-section-pick { display: inline-flex; align-items: center; gap: 0.4em; min-height: 2.65em; padding-inline: 0.8em; text-align: left; max-width: 100%; }
.la-section-grid .la-section-glyph { flex: none; }
.la-section-grid .la-section-pick[aria-pressed="true"] { border-color: var(--la-accent); background: var(--la-raised); color: var(--la-accent); }
.la-section-grid .la-section-pick:focus-visible { outline: 2px solid var(--la-accent); outline-offset: -2px; }
.la-view-controls > .la-map-controls { padding: 0; }
.la-inline-content { display: flex; flex-direction: column; gap: 8px; min-height: 0; overflow-y: var(--la-view-overflow, auto); overscroll-behavior-y: var(--la-view-overscroll, contain); }
.la-inline-content > * { flex-shrink: 0; }
.la-settings-menu { display: grid; gap: 8px; min-width: 0; }
.la-settings-trigger { flex: none; }
.la-view-controls > [hidden], .la-browser[hidden], .la-browser > [hidden], .la-settings-menu[hidden] { display: none; }

/* ── Header ── */
.la-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--la-line);
}
.la-title-group { display: flex; flex-direction: column; min-width: 0; }
.la-location { font-size: 1.08em; font-weight: 700; color: var(--la-ink); }
.la-subtitle { font-size: 0.85em; color: var(--la-muted); }
.la-actions { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.la-btn {
  appearance: none;
  border: 1px solid var(--la-line);
  background: var(--la-surface);
  color: var(--la-ink);
  border-radius: 6px;
  padding: 3px 8px;
  font: inherit;
  font-size: 0.92em;
  font-weight: 600;
  cursor: pointer;
  transition: border-color 100ms, background 100ms;
}
.la-btn:hover:not(:disabled) { border-color: var(--la-accent); background: var(--la-raised); }
.la-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.la-btn[hidden] { display: none; }
.la-btn-primary { background: var(--la-accent); border-color: var(--la-accent); color: #421e38; }
.la-btn-primary:hover:not(:disabled) { background: #ffd7e7; border-color: #ffd7e7; }
.la-btn-danger { border-color: #8a4040; color: #e89898; }
.la-btn-icon { padding: 3px 6px; min-width: 24px; text-align: center; }
.la-btn-active { border-color: var(--la-accent); background: rgba(247,174,206,0.12); }

/* ── Settings ── */
.la-settings { display: grid; gap: 6px; padding: 8px 10px; border: 1px solid var(--la-line); border-radius: 8px; background: var(--la-surface); }
.la-settings[hidden] { display: none; }
.la-edit-form { display: grid; min-width: 0; gap: 6px; }
.la-edit-form textarea { min-width: 0; width: 100%; resize: vertical; padding: .6em; font: inherit; font-size: max(16px, 1em); color: var(--la-ink); background: var(--la-base); border: 1px solid var(--la-line); border-radius: 6px; }
.la-edit-form .la-btn { min-height: 44px; justify-self: start; }
.la-field { display: flex; flex-direction: column; min-width: 0; gap: 3px; font-size: 0.85em; font-weight: 600; color: var(--la-muted); }
.la-select { width: 100%; min-width: 0; padding: 4px 6px; border-radius: 5px; border: 1px solid var(--la-line); background: var(--la-base); color: var(--la-ink); font: inherit; font-size: 0.92em; }
.la-toggles { display: flex; gap: 10px; flex-wrap: wrap; }
.la-check { display: inline-flex; align-items: center; gap: 4px; font-size: 0.92em; font-weight: 500; cursor: pointer; color: var(--la-soft); }
.la-check input { accent-color: var(--la-accent); width: 13px; height: 13px; margin: 0; }

/* ── Banners ── */
.la-banner { padding: 5px 8px; border-radius: 6px; font-size: 0.92em; border: 1px solid var(--la-line); background: var(--la-surface); }
.la-banner[hidden] { display: none; }
.la-banner-error { border-color: #8a4040; background: rgba(138,64,64,0.1); color: #e8a0a0; }
.la-banner-stale { border-color: var(--la-accent); background: rgba(247,174,206,0.08); color: var(--la-ink); }

/* ── Thinking ── */
.la-thinking { border: 1px solid var(--la-line); border-radius: 8px; background: var(--la-surface); overflow: hidden; }
.la-thinking[hidden] { display: none; }
.la-thinking-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 8px; padding: 5px 8px; background: rgba(247,174,206,0.06); border-bottom: 1px solid var(--la-line); cursor: pointer; user-select: none; }
.la-thinking-title { display: flex; align-items: center; gap: 5px; font-size: 0.92em; font-weight: 600; color: var(--la-soft); }
.la-thinking-dot { width: 5px; height: 5px; border-radius: 50%; background: var(--la-accent); flex: none; }
.la-thinking-dot.la-pulse { animation: la-pulse 1.2s ease-in-out infinite; }
@keyframes la-pulse { 0%,100% { opacity: 0.3; } 50% { opacity: 1; } }
.la-thinking-meta { min-width: 0; overflow-wrap: anywhere; font-size: 0.85em; color: var(--la-muted); }
.la-thinking-body { margin: 0; padding: 6px 8px; max-height: 100px; overflow-y: auto; font-family: ui-monospace, monospace; font-size: 0.85em; line-height: 1.4; white-space: pre-wrap; word-break: break-word; color: var(--la-muted); background: var(--la-base); }
.la-thinking-body[hidden] { display: none; }

/* ── Three-section browser ── */
.la-browser { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.la-section {
  border: 1px solid var(--la-line);
  border-radius: 8px;
  background: var(--la-surface);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.la-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 5px 8px;
  background: rgba(247,174,206,0.05);
  border-bottom: 1px solid var(--la-line);
}
.la-section-title { font-size: 0.92em; font-weight: 700; color: var(--la-soft); display: flex; align-items: center; gap: 5px; }
.la-section-icon { font-size: 1em; }
.la-section-body { flex: 1; min-height: 0; overflow-y: auto; }

/* ── Internal States typography and palette ── */
[data-state-tone='scene'] { --la-state-accent: #8bd9df; }
[data-state-tone='people'] { --la-state-accent: #c2afff; }
[data-state-tone='relationships'] { --la-state-accent: #f3aabe; }
[data-state-tone='plot'] { --la-state-accent: #ffbf92; }
[data-state-tone='inventory'] { --la-state-accent: var(--la-accent); }
[data-state-tone='other'] { --la-state-accent: #a9c6fc; }
.la-section-grid .la-section-pick[data-state-tone] {
  border-inline-start-color: var(--la-state-accent);
}
.la-section-grid .la-section-pick[data-state-tone][aria-pressed='true'] {
  border-color: var(--la-state-accent); color: var(--la-state-accent);
  background: color-mix(in srgb, var(--la-state-accent) 16%, var(--la-base));
}
.la-states-section {
  --la-state-line: color-mix(in srgb, var(--la-state-accent, var(--la-accent)) 34%, var(--la-base));
  --la-state-surface: color-mix(in srgb, var(--la-state-accent, var(--la-accent)) 8%, var(--la-base));
  --la-state-heading: Georgia, Cambria, serif;
  font-size: calc(14px * var(--lumiverse-font-scale, 1));
  line-height: 1.65;
  border-color: var(--la-state-line);
}
.la-states-section .la-section-head {
  background: linear-gradient(115deg, var(--la-state-surface), var(--la-surface));
  border-color: var(--la-state-line);
}
.la-states-section .la-section-title { font: 700 1.15em/1.3 var(--la-state-heading); color: var(--la-state-accent, var(--la-accent)); }
.la-state-content .la-subtitle { font-size: inherit; color: #c4b9ad; }

/* ── Status badges ── */
.la-status-bar {
  display: flex; gap: 4px; flex-wrap: wrap; padding: 5px 8px;
  border-bottom: 1px solid var(--la-line);
}
.la-status-badge {
  display: inline-flex; align-items: center; gap: 3px;
  padding: 1px 6px; border-radius: 4px;
  background: var(--la-surface); border: 1px solid var(--la-line);
  font-size: 0.85em; color: var(--la-soft);
}
.la-status-badge .la-icon { font-size: 0.85em; }

/* ── Sidebar + Content layout ── */
.la-state-layout {
  display: flex; min-height: 0; flex: 1;
}
.la-sidebar {
  width: 10.5em; flex: none;
  border-right: 1px solid var(--la-line);
  overflow-y: auto;
  padding: 0.35em 0;
}
.la-sidebar-category {
  padding: 0.45em 0.7em 0.2em;
  font-size: 0.75em; font-weight: 700;
  text-transform: uppercase; letter-spacing: 0.06em;
  color: var(--la-muted);
}
.la-sidebar-item {
  display: flex; align-items: center; gap: 0.45em;
  padding: 0.32em 0.65em; cursor: pointer;
  font-size: 0.92em; color: var(--la-muted);
  border-left: 2px solid transparent;
  transition: background 80ms, border-color 80ms;
}
.la-sidebar-item:hover { background: rgba(196,151,60,0.06); }
.la-sidebar-item.la-active {
  background: rgba(196,151,60,0.1);
  border-left-color: #c4973c;
  color: var(--la-soft);
}
.la-sidebar-icon { min-width: 1.45em; text-align: center; flex: none; font-size: 1em; line-height: 1.1; }
.la-state-content {
  flex: 1; min-width: 0;
  overflow-y: auto;
  padding: 0.55em;
}

/* ── Collapsible cards & native Vexa GFX ── */
.la-card {
  margin-bottom: 0.45em;
  border: 1px solid var(--la-state-line, #2d2620);
  border-radius: 9px;
  background: var(--la-state-surface, var(--la-base));
  overflow: hidden;
}
.la-card-open { border-color: var(--la-state-accent, #c4973c); }
.la-card-head {
  display: flex; align-items: center; flex-wrap: wrap; gap: 0.4em 0.55em;
  padding: 0.65em 0.8em;
  min-height: 3em;
  cursor: pointer;
  transition: background 80ms;
}
.la-card-head:hover { background: rgba(196,151,60,0.05); }
.la-card-head.la-expanded {
  border-bottom: 1px solid var(--la-state-line, #2d2620);
  background: color-mix(in srgb, var(--la-state-accent, #c4973c) 13%, var(--la-base));
}
.la-card-chevron { font-size: 0.95em; color: #c4973c; width: 1.1em; text-align: center; flex: none; }
.la-card-icon { font-size: 1.1em; min-width: 1.35em; text-align: center; line-height: 1.1; flex: none; }
.la-card-name { font: 700 1.12em/1.35 var(--la-state-heading, Georgia, serif); color: #f4ede5; flex: 1 1 8em; min-width: 0; overflow-wrap: break-word; word-break: normal; }
.la-loc-id { font-family: var(--lumiverse-font-mono, ui-monospace, monospace); font-size: 1em; color: #bfb3a6; background: #231e19; padding: 1px 4px; border-radius: 3px; }
.la-card-badge {
  font-size: 1em; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em;
  padding: 0.16em 0.55em; border-radius: 999px; flex: 0 1 auto; max-width: 100%;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  background: var(--la-raised); border: 1px solid #4a3d2e; color: #d4b886;
}
.la-card-body { padding: 0.65em 0.75em; display: flex; flex-direction: column; gap: 0.5em; }
.la-card-detail {
  padding: 0.45em 0.65em; background: var(--la-state-surface, var(--la-base));
  border-radius: 5px; border: 1px solid var(--la-line); border-inline-start: 3px solid var(--la-state-accent, #c4973c);
}
.la-card-detail-title { font-size: 1em; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--la-state-accent, #d4b886); margin-bottom: 0.22em; }
.la-card-detail-text { font-size: 1em; color: #dcd4c8; white-space: normal; overflow-wrap: anywhere; }
.la-agenda-fields { display: grid; gap: 0.5em; margin: 0; min-width: 0; }
.la-agenda-fields dd { margin: 0; }
.la-agenda-list { margin: 0; padding-inline-start: 1.2em; }
.la-agenda-list li + li { margin-block-start: 0.5em; }
.la-agenda-reason { color: #c4b59d; }
.la-card-footer { font-size: 1em; color: #bfb3a6; border-top: 1px solid #26201a; padding-top: 4px; }

/* ── World HUD & Flat panels ── */
.la-world-hud { display: flex; flex-direction: column; gap: 6px; }
.la-world-bar { display: flex; flex-wrap: wrap; gap: 4px; }
.la-world-pill { padding: 2px 7px; border-radius: 5px; background: #1c1713; border: 1px solid #2f2821; font-size: 1em; color: var(--la-ink); }
.la-world-ct { border-color: #c4973c; color: var(--la-soft); font-weight: 700; }
.la-world-pacing { border-color: #6a8ae8; color: #b8ccf4; font-weight: 600; }
.la-flat-group { display: flex; flex-direction: column; gap: 5px; margin-bottom: 8px; }
.la-flat-group-title { font-size: 1em; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--la-state-accent, #d4b886); padding: 2px 2px 0; }
.la-flat-panel {
  padding: 7px 9px; margin-bottom: 5px;
  border: 1px solid var(--la-state-line, #2d2620); border-radius: 8px; background: var(--la-state-surface, var(--la-base));
  display: flex; flex-direction: column; gap: 4px;
}
.la-flat-highlight { border-inline-start: 3px solid var(--la-state-accent, #c4973c); background: rgba(196,151,60,0.05); }
.la-flat-badge {
  display: inline-flex; align-items: center; gap: 4px; align-self: flex-start;
  padding: 1px 7px; border-radius: 999px;
  background: #231e19; border: 1px solid #3a3128;
  font-size: 1em; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: #c8bfb2;
}
.la-flat-row-head { display: flex; align-items: baseline; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
.la-flat-title { font: 700 1.1em/1.35 var(--la-state-heading, Georgia, serif); color: #f4ede5; }
.la-flat-meta { font-size: 1em; color: #9c9082; }
.la-flat-text { font-size: 1em; color: #ddd5c9; white-space: normal; overflow-wrap: anywhere; line-height: 1.48; }

/* ── Metadata chips, Memory, Profile KV ── */
.la-meta-bar { display: flex; flex-wrap: wrap; gap: 4px; }
.la-meta-chip { padding: 1px 6px; border-radius: 999px; background: #221d18; border: 1px solid #352d25; font-size: 1em; color: var(--la-soft); }
.la-meta-mono { font-family: var(--lumiverse-font-mono, ui-monospace, monospace); color: #d4b886; }
.la-mem-entry { padding: 5px 7px; border-radius: 5px; background: var(--la-state-surface, var(--la-surface)); border: 1px solid var(--la-state-line, var(--la-line)); display: flex; flex-direction: column; gap: 4px; }
.la-mem-fact { font-size: 1em; color: #ddd5c9; white-space: normal; overflow-wrap: anywhere; }
.la-mem-cert { border-color: #4a6a50; color: #9ad8a6; }
.la-kv-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 11em), 1fr)); gap: 5px; }
.la-kv-cell { padding: 4px 6px; border-radius: 5px; background: var(--la-state-surface, var(--la-surface)); border: 1px solid var(--la-state-line, var(--la-line)); }
.la-kv-k { font-size: 1em; font-weight: 700; text-transform: uppercase; color: #bfb3a6; }
.la-kv-v { font-size: 0.9em; color: #d8d0c4; overflow-wrap: anywhere; }
.la-color-row { display: flex; align-items: center; gap: 6px; }
.la-color-swatch { width: 12px; height: 12px; border-radius: 50%; border: 1px solid rgba(255,255,255,0.25); flex: none; }

/* ── Inventory: tracked records, wallet and legacy slots ── */
.la-pack { display: grid; gap: .8em; min-width: 0; padding: .85em; border: 1px solid var(--la-line); border-radius: 14px; background: var(--la-base); overflow-wrap: anywhere; }
.la-pack [hidden] { display: none; }
.la-pack-head { display: flex; align-items: baseline; flex-wrap: wrap; justify-content: space-between; gap: .25em .7em; }
.la-pack-head strong { color: var(--la-ink); font-size: 1.2em; }
.la-pack-muted { color: var(--la-muted); }
.la-pack p, .la-pack-label { margin: 0; }
.la-pack-search { width: 100%; min-width: 0; min-height: 44px; padding: .45em .75em; border: 1px solid var(--la-line); border-radius: 10px; background: var(--la-surface); color: var(--la-ink); font: inherit; font-size: max(16px, 1em); }
.la-pack-search::placeholder { color: var(--la-muted); }
.la-pack-search:focus-visible, .la-pack-summary:focus-visible { outline: 2px solid var(--la-accent); outline-offset: 2px; }
.la-pack-label { margin-block-end: .35em; color: var(--la-accent); font-size: .9em; }
.la-pack-list { display: grid; gap: .4em; min-width: 0; }
.la-pack-item { min-width: 0; border: 1px solid var(--la-line); border-radius: 11px; background: var(--la-surface); }
.la-pack-item[open] { border-color: var(--la-accent); }
.la-pack-summary { display: flex; flex-wrap: wrap; align-items: center; gap: .45em; min-height: 44px; padding: .45em .55em; border-radius: 10px; cursor: pointer; list-style: none; }
.la-pack-summary::-webkit-details-marker { display: none; }
.la-pack-symbol { display: grid; place-items: center; flex: none; width: 1.8em; aspect-ratio: 1; border-radius: 8px; background: var(--la-raised); color: var(--la-accent); }
.la-pack-identity { flex: 1 1 6em; min-width: 0; }
.la-pack-identity strong, .la-pack-identity .la-pack-muted { display: block; }
.la-pack-chevron { color: var(--la-accent); font-size: 1.2em; }
.la-pack-item[open] > summary > .la-pack-chevron { transform: rotate(90deg); }
.la-pack-body { display: grid; gap: .4em; padding: .55em; border-top: 1px solid var(--la-line); }
.la-pack-nested { border-inline-start: 2px solid var(--la-line); padding-inline-start: .4em; }
.la-pack-nested .la-pack-nested { border-inline-start: 0; padding-inline-start: 0; }
.la-pack .la-inv-currency-row { display: grid; }
.la-pack-balances { display: flex; flex-wrap: wrap; gap: .35em; min-width: 0; }
.la-inv-currency-row { display: flex; flex-wrap: wrap; gap: 0.35em; margin-bottom: 0.3em; }
.la-inv-currency {
  display: inline-flex; align-items: center; gap: 0.3em;
  padding: 0.18em 0.55em; border-radius: 999px;
  background: rgba(196,151,60,0.14); border: 1px solid #c4973c;
  font-size: 1em; font-weight: 700; color: #f0cf80;
}
.la-inv-wallet-label { align-self: center; color: #f0cf80; }
.la-inv-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 8em), 1fr)); gap: 0.55em; }
.la-inv-item {
  padding: 0.6em; border-radius: 9px; min-width: 0; min-height: 5.4em;
  background: var(--la-surface); border: 1px solid var(--la-line);
  font: inherit; color: var(--la-ink); cursor: pointer;
  display: flex; flex-wrap: wrap; align-content: start; align-items: center; justify-content: space-between; gap: 0.25em;
}
.la-inv-item:hover { border-color: var(--la-accent); }
.la-inv-item[aria-pressed='true'] { border-color: var(--la-accent); background: var(--la-raised); box-shadow: inset 0 0 0 1px var(--la-accent); }
.la-inv-item:focus-visible { outline: 2px solid var(--la-accent); outline-offset: 2px; }
.la-trait-grid .la-inv-item { background: linear-gradient(150deg, #362945, #201a29); border-color: #635173; }
.la-trait-grid .la-inv-item[aria-pressed='true'] { background: #49365e; border-color: #d6b7ff; box-shadow: inset 0 0 0 1px #d6b7ff; }
.la-trait-grid + .la-inv-inspector { border-inline-start-color: #d6b7ff; }
.la-trait-effect { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.35em 0.6em; padding-top: 0.25em; color: #efe3fa; overflow-wrap: anywhere; }
.la-trait-effect-label { color: #d6b7ff; border: 1px solid #635173; background: #362945; border-radius: 999px; padding-inline: 0.6em; }
.la-inv-glyph { font-size: 1.5em; line-height: 1.15; }
.la-inv-quantity { font-variant-numeric: tabular-nums; color: var(--la-accent); }
.la-inv-item-main { flex-basis: 100%; font-weight: 600; text-align: start; overflow-wrap: anywhere; }
.la-inv-inspector { margin-top: 0.45em; padding: 0.7em; border: 1px solid var(--la-line); border-inline-start: 3px solid var(--la-accent); border-radius: 8px; background: var(--la-base); }
.la-inv-inspector-title { display: block; color: var(--la-ink); overflow-wrap: anywhere; }
.la-inv-item-detail { font-size: 1em; color: var(--la-muted); padding-inline-start: 0.6em; border-inline-start: 2px solid var(--la-line); overflow-wrap: anywhere; line-height: 1.4; }
.la-inv-sublist { margin: 0.15em 0 0; padding-left: 1.1em; display: flex; flex-direction: column; gap: 0.12em; font-size: 1em; color: var(--la-soft); }
.la-inv-chips { display: flex; flex-wrap: wrap; gap: 0.35em; }
.la-inv-chip {
  padding: 0.2em 0.55em; border-radius: 5px;
  background: var(--la-surface); border: 1px solid var(--la-line);
  font-size: 1em; color: #ddd5c9; overflow-wrap: anywhere;
}

/* ── Notebook rows ── */
.la-nb-row {
  display: flex; align-items: flex-start; gap: 7px;
  padding: 7px 9px; margin-bottom: 5px;
  border: 1px solid var(--la-state-line, #2d2620); border-radius: 8px; background: var(--la-state-surface, var(--la-base));
}
.la-nb-icon { flex: none; font-size: 1em; color: #e89b4e; line-height: 1.45; }

/* ── Pair bidirectional metric bars ── */
.la-axis-stack { display: flex; flex-direction: column; gap: 7px; }
.la-axis-row { display: flex; flex-direction: column; gap: 3px; }
.la-axis-labels { display: flex; justify-content: space-between; gap: 6px; font-size: 1em; flex-wrap: wrap; }
.la-axis-side { display: inline-flex; align-items: baseline; gap: 4px; font-weight: 600; }
.la-axis-neg { color: #e8907e; }
.la-axis-pos { color: #8ec8f2; }
.la-axis-acc { font-size: 0.85em; font-weight: 400; color: #bfb3a6; }
.la-axis-track { display: flex; align-items: center; height: 8px; background: #241f1a; border-radius: 4px; overflow: hidden; }
.la-axis-half { flex: 1; height: 100%; display: flex; }
.la-axis-half-neg { justify-content: flex-end; }
.la-axis-half-pos { justify-content: flex-start; }
.la-axis-center { width: 2px; height: 100%; background: #4a4036; flex: none; }
.la-axis-fill { height: 100%; border-radius: 3px; }
.la-rep-meter { display: flex; flex-direction: column; gap: 4px; padding: 4px 2px; }
.la-rep-head { display: flex; justify-content: space-between; align-items: baseline; gap: 6px; font-size: 1em; }
.la-rep-tier { font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; }
.la-rep-score { font-family: var(--lumiverse-font-mono, ui-monospace, monospace); font-size: 1em; color: #b8afa3; }
.la-rep-scale { display: flex; justify-content: space-between; font-size: 1em; color: #bfb3a6; }
.la-stat-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 7.5em), 1fr)); gap: 6px; }
.la-stat-cell { display: flex; flex-direction: column; gap: 3px; padding: 4px 6px; border-radius: 5px; background: #1c1713; border: 1px solid #2b241d; }
.la-stat-head { display: flex; justify-content: space-between; font-size: 1em; color: #dcd4c8; }
.la-stat-track { height: 5px; border-radius: 3px; background: #26201a; overflow: hidden; }
.la-stat-fill { height: 100%; border-radius: 3px; background: linear-gradient(90deg, #b88b3a, #e2b857); }

/* ── Dams dashboard (Sluices, Flags, Filters, Intent) ── */
.la-dam-top { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 11em), 1fr)); gap: 6px; }
.la-dam-block { padding: 6px 7px; background: var(--la-surface); border-radius: 6px; border: 1px solid var(--la-line); display: flex; flex-direction: column; gap: 5px; }
.la-dam-block-title { font-size: 1em; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: #bfb3a6; }
.la-dam-ctrl { display: flex; flex-direction: column; gap: 3px; }
.la-dam-ctrl-name { font-size: 1em; font-weight: 700; color: #cfc6b9; }
.la-dam-opts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 3px; }
.la-dam-opts-4 { grid-template-columns: repeat(auto-fit, minmax(min(100%, 3em), 1fr)); }
.la-dam-opt { overflow-wrap: anywhere; text-align: center; font-size: 1em; font-weight: 700; padding: 2px 3px; border-radius: 4px; background: #1d1814; border: 1px solid #2d2620; color: #b7aa9d; }
.la-opt-amber { background: rgba(196,151,60,0.18); border-color: #c4973c; color: #f0c975; }
.la-opt-green { background: rgba(74,222,128,0.14); border-color: #4ade80; color: #86efac; }
.la-opt-red { background: rgba(232,106,106,0.16); border-color: #e86a6a; color: #fca5a5; }
.la-opt-blue { background: rgba(96,165,250,0.16); border-color: #60a5fa; color: #93c5fd; }
.la-opt-neutral { background: rgba(255,255,255,0.08); border-color: #7a7068; color: #e8e4df; }
.la-dam-filter-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 11em), 1fr)); gap: 5px; }
.la-dam-filter-cell { padding: 5px 6px; background: var(--la-base); border-radius: 5px; border: 1px solid #2a241e; display: flex; flex-direction: column; gap: 4px; }
.la-dam-filter-head { display: flex; justify-content: space-between; align-items: center; gap: 4px; }
.la-dam-counter { font-size: 1em; font-weight: 700; color: #d4a84e; }
.la-dam-intent { padding: 5px 7px; font-size: 0.9em; color: #ddd5c9; background: rgba(196,151,60,0.05); border: 1px solid #2d2620; border-radius: 5px; overflow-wrap: anywhere; }
.la-dam-intent-label { font-weight: 700; color: #d4a84e; }

/* ── Thoughts Q&A cards ── */
.la-qa-card { padding: 6px 8px; border-radius: 6px; border: 1px solid #2d2620; display: flex; flex-direction: column; gap: 3px; }
.la-qa-odd { background: var(--la-surface); margin-right: 10px; }
.la-qa-even { background: #1d1713; margin-left: 10px; }
.la-qa-head { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; }
.la-qa-badge { display: inline-block; font-size: 1em; font-weight: 700; padding: 0 5px; border-radius: 999px; background: rgba(167,139,250,0.16); color: #c4b5fd; border: 1px solid #a78bfa; flex: none; }
.la-qa-question { font-size: 0.9em; font-weight: 700; color: #eed89c; }
.la-qa-answer { font-size: 1em; color: #e2dad0; white-space: normal; overflow-wrap: anywhere; }

/* ── Map section ── */
.la-map-controls { display: flex; gap: 4px; padding: 5px 8px; flex-wrap: wrap; align-items: center; }
.la-map-controls .la-field { flex: 1 1 8em; }
.la-map-controls .la-field:last-child { flex-grow: 2; }
.la-canvas-wrap {
  position: relative; width: 100%;
  aspect-ratio: 4 / 3;
  min-height: 180px; max-height: 360px;
  border-top: 1px solid var(--la-line);
  overflow: hidden;
  background: radial-gradient(circle at 50% 45%, var(--la-surface) 0%, var(--la-base) 100%);
  user-select: none;
}
.la-canvas-wrap.la-dragging { cursor: grabbing; }
.la-canvas-wrap:not(.la-dragging) { cursor: grab; }
.la-svg { width: 100%; height: 100%; display: block; touch-action: none; }
.la-empty-overlay {
  position: absolute; inset: 0;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 6px; padding: 16px; text-align: center;
  color: var(--la-muted); background: rgba(15,13,11,0.72);
  pointer-events: none;
}
.la-empty-overlay[hidden] { display: none; }
.la-empty-overlay strong { color: var(--la-ink); font-size: 1em; }
.la-map-hud { position: absolute; inset-inline: 6px; bottom: 6px; z-index: 2; display: flex; align-items: end; justify-content: space-between; gap: 4px; pointer-events: none; }
.la-hud-corner { margin-inline-start: auto; display: flex; flex: none; gap: 3px; pointer-events: auto; }
.la-hud-floors {
  display: flex; min-width: 0; gap: 3px; align-items: center; pointer-events: auto; overflow-x: auto;
  padding: 2px 3px; border-radius: 6px;
  background: rgba(15,13,11,0.82); border: 1px solid var(--la-line);
}
.la-hud-floors:empty, .la-map-hud .la-floor-select[hidden] { display: none; }
.la-map-hud .la-floor-select { display: var(--la-floor-select-display, none); width: auto; max-width: 100%; pointer-events: auto; border-radius: 6px; }
.la-hud-floors > button { flex: none; }
.la-hud-badge { position: absolute; left: 6px; top: 6px; padding: 2px 6px; border-radius: 4px; font-size: 0.85em; font-weight: 600; background: rgba(15,13,11,0.82); border: 1px solid var(--la-line); color: #b0a898; pointer-events: none; }

.la-tile-group { cursor: pointer; }
.la-tile-rect { transition: filter 100ms; }
.la-tile-group:hover .la-tile-rect { filter: brightness(1.15); }
.la-tile-selected .la-tile-rect { stroke: var(--la-soft) !important; stroke-width: 0.7 !important; }
.la-tile-current .la-tile-rect { stroke: #c4973c !important; stroke-width: 0.6 !important; }
.la-tile-label { fill: #e8e4df; font-weight: 700; pointer-events: none; paint-order: stroke; stroke: rgba(15,13,11,0.85); stroke-width: 0.5; stroke-linejoin: round; }
.la-tile-size { fill: #b0a898; font-weight: 600; opacity: 0.88; pointer-events: none; paint-order: stroke; stroke: rgba(15,13,11,0.85); stroke-width: 0.4; }
.la-pin-label { fill: #e8e4df; font-weight: 700; pointer-events: none; paint-order: stroke; stroke: rgba(15,13,11,0.9); stroke-width: 0.6; stroke-linejoin: round; }

.la-map-toolbar { display: flex; align-items: center; gap: 3px; padding: 4px 8px; flex-wrap: wrap; border-top: 1px solid var(--la-line); }

.la-inspector { padding: .65em .75em; border-top: 1px solid var(--la-line); display: flex; flex-direction: column; gap: .45em; }
.la-insp-head { display: flex; align-items: baseline; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
.la-insp-title { font-size: 1em; font-weight: 700; color: #f0ebe4; }
.la-pill-row { display: flex; gap: 3px; flex-wrap: wrap; }
.la-pill { font-size: 0.75em; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; padding: 1px 5px; border-radius: 3px; background: var(--la-raised); color: #b0a090; border: 1px solid var(--la-line); }
.la-pill-current { background: rgba(196,151,60,0.12); color: #d4b44e; border-color: #c4973c; }
.la-pill-locked { background: rgba(244,114,182,0.1); color: #f0a0c0; border-color: #8a4060; }
.la-insp-summary { margin: 0; font-size: 0.92em; color: var(--la-soft); }
.la-insp-section-label { font-size: 0.75em; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: var(--la-muted); }
.la-feature-list { margin: 0; padding-left: 12px; display: grid; gap: 1px; font-size: 0.92em; color: #b0a898; }
.la-chip-row { display: flex; gap: 4px; flex-wrap: wrap; }
.la-pin-chip { display: inline-flex; align-items: center; gap: 3px; padding: 1px 5px; border-radius: 4px; background: var(--la-raised); border: 1px solid var(--la-line); font-size: 0.85em; color: var(--la-ink); }
.la-pin-dot { width: 5px; height: 5px; border-radius: 50%; flex: none; }
.la-neighbor-btn { appearance: none; border: 1px solid var(--la-line); background: var(--la-raised); color: var(--la-soft); border-radius: 4px; padding: 1px 5px; font: inherit; font-size: 0.85em; cursor: pointer; }
.la-neighbor-btn:hover { border-color: #c4973c; color: var(--la-soft); }
.la-notes { font-size: 0.85em; color: var(--la-muted); border-top: 1px solid var(--la-line); padding-top: 4px; }

/* ── Ledger ── */
.la-ledger-body { padding: 6px 8px; }
.la-ledger-empty { color: var(--la-muted); font-size: 0.92em; text-align: center; padding: 10px; }


@container (max-width: 28em) {
  .la-state-layout { flex-direction: column; }
  .la-sidebar { width: auto; max-height: 9em; display: flex; flex-wrap: wrap; align-content: flex-start; gap: .2em; padding: .35em; border-right: 0; border-bottom: 1px solid #2a2520; }
  .la-sidebar-category { flex-basis: 100%; }
  .la-sidebar-item { min-height: 2.75em; }
  .la-health-body { grid-template-columns: minmax(0, 1fr); }
  .la-med-map svg { height: 9em; }
}
@container atlas-card (max-width: 31em) {
  .la-inline {
    --la-inline-height: none;
    --la-controls-height: none;
    --la-view-overflow: visible;
    --la-view-overscroll: auto;
    --la-detail-inset: 8px;
    --la-picker-display: flex;
    --la-section-grid-display: none;
  }
  .la-inline .la-view-controls:has(> .la-view-picker-row > .la-section-field[hidden]):has(> .la-map-controls[hidden]) { display: none; }
  .la-hud-header { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; }
  .la-hud-brand { display: none; }
  .la-hud-minimap { width: clamp(44px, 15cqi, 84px); }
  .la-hud-world-fields { grid-template-columns: repeat(auto-fit, minmax(min(100%, 8.5em), 1fr)); }
  .la-hud-scene > dl { grid-template-columns: minmax(0, 1fr); }
  .la-quick-actions { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .45em; }
  .la-quick-actions button:last-child:nth-child(odd) { grid-column: 1 / -1; }
  .la-map-hud { --la-floor-select-display: block; flex-wrap: wrap; }
  .la-hud-floors { display: none; }
  .la-map-toolbar { gap: .4em; }
}
@container atlas-card (max-width: 16em) {
  .la-quick-actions { grid-template-columns: minmax(0, 1fr); }
}
@media (prefers-reduced-motion: reduce) {
  .la-btn { transition: none; }
  .la-thinking-dot.la-pulse { animation: none; }
}
@media (pointer: coarse) {
  .la-quick-actions button, .la-hud-minimap, .la-root .la-btn, .la-root .la-select, .la-neighbor-btn { min-height: 44px; }
  .la-hud-corner .la-btn { min-width: 44px; }
  .la-root .la-select { font-size: max(16px, 1em); }
  .la-svg { touch-action: pan-y pinch-zoom; }
}
`;
var STATE_SECTIONS2 = [
  { id: "world", label: "World", icon: "\uD83C\uDF0D", category: "Scene", color: "#4e7a8c", collapsible: false },
  { id: "onscreen", label: "On-Screen", icon: "\uD83D\uDC64", category: "Scene", color: "#8b5a7c", collapsible: true },
  { id: "offscreen_agendas", label: "Off-Screen", icon: "\uD83C\uDF19", category: "Scene", color: "#c4973c", collapsible: true },
  { id: "locations", label: "Locations", icon: "\uD83D\uDCCD", category: "Scene", color: "#e86a6a", collapsible: true },
  { id: "entityMem", label: "Memory", icon: "\uD83E\uDDE0", category: "People", color: "#e86a8a", collapsible: true },
  { id: "entity_state", label: "Profile", icon: "\uD83E\uDEAA", category: "People", color: "#6a8ae8", collapsible: true },
  { id: "thoughts", label: "Thoughts", icon: "\uD83D\uDCAD", category: "People", color: "#a0a0a0", collapsible: true },
  { id: "dam", label: "Dams", icon: "\uD83E\uDEB5", category: "Relationships", color: "#8a6a4a", collapsible: true },
  { id: "pair", label: "Pairs", icon: "\uD83D\uDC9A", category: "Relationships", color: "#4ade80", collapsible: true },
  { id: "reputation", label: "Reputation", icon: "⭐", category: "Relationships", color: "#e8c44e", collapsible: true },
  { id: "tracks", label: "Tracks", icon: "\uD83E\uDDF5", category: "Plot", color: "#c084fc", collapsible: false },
  { id: "arc", label: "Arc", icon: "\uD83D\uDCD6", category: "Plot", color: "#fb923c", collapsible: false },
  { id: "chekhov", label: "Chekhov", icon: "\uD83D\uDD2B", category: "Plot", color: "#f87171", collapsible: false },
  { id: "leads", label: "Leads", icon: "\uD83D\uDD0D", category: "Plot", color: "#60a5fa", collapsible: false },
  { id: "inv", label: "Inventory", icon: "\uD83C\uDF92", category: "Other", color: "#a3a3a3", collapsible: false },
  { id: "story_notes", label: "Story Notes", icon: "\uD83D\uDCDD", category: "Other", color: "#a3a3a3", collapsible: false },
  { id: "notebook", label: "Notebook", icon: "\uD83D\uDCD3", category: "Other", color: "#a3a3a3", collapsible: false },
  { id: "vent", label: "Vent", icon: "\uD83D\uDCA8", category: "Other", color: "#a3a3a3", collapsible: false }
];
function stateTone(section) {
  return section.id === "inv" ? "inventory" : section.category.toLowerCase();
}
var CATEGORIES = ["Scene", "People", "Relationships", "Plot", "Other"];
function readInternalSnapshot(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return null;
  const value = raw;
  if (!value.sections || typeof value.sections !== "object" || Array.isArray(value.sections))
    return null;
  const sections = Object.create(null);
  for (const [key, content] of Object.entries(value.sections)) {
    if (typeof content === "string")
      sections[key] = content;
  }
  return { sections, ledger: typeof value.ledger === "string" ? value.ledger : undefined };
}
function revealedLedger(raw) {
  if (!raw?.trim() || /<!\s*(?:DOCTYPE|ENTITY)/i.test(raw))
    return null;
  try {
    const parsed = new window.DOMParser().parseFromString(`<root>${raw}</root>`, "application/xml");
    if (parsed.querySelector("parsererror"))
      return null;
    const top = Array.from(parsed.documentElement.children);
    if (top.length !== 1)
      return null;
    const ledger = top[0];
    if (ledger.tagName !== "details" || !ledger.classList.contains("ldg-source"))
      return null;
    if (ledger.getElementsByTagName("details").length)
      return null;
    const activations = Array.from(ledger.getElementsByTagName("activation"));
    if (activations.length !== 1 || activations[0].parentElement !== ledger || activations[0].children.length || activations[0].textContent?.trim() !== "REVEALED")
      return null;
    return ledger;
  } catch {
    return null;
  }
}
function el4(tag, className, text) {
  const node = document.createElement(tag);
  if (className)
    node.className = className;
  if (text !== undefined)
    node.textContent = text;
  return node;
}
function svgEl(tag, attrs) {
  const node = document.createElementNS(SVG_NS, tag);
  if (attrs)
    for (const [k, v] of Object.entries(attrs))
      node.setAttribute(k, String(v));
  return node;
}
function makeRequestId(ctx, fallbackCounter) {
  if (ctx.uuid && (ctx.host.capabilities["frontend-uuid-v1"] ?? 0) >= 1)
    return ctx.uuid.v4();
  return `la_req_${Date.now()}_${fallbackCounter}`;
}
function getVisibleTiles(layer, floor) {
  if (layer.scale !== "local")
    return layer.tiles;
  return layer.tiles.filter((t) => t.floor === floor);
}
function getFloors(layer) {
  if (layer.scale !== "local")
    return [0];
  const floors = Array.from(new Set(layer.tiles.map((t) => t.floor))).sort((a, b) => a - b);
  return floors.length ? floors : [0];
}
function wrapTextLines(raw, maxCharsPerLine, maxLines) {
  const text = raw.trim();
  if (!text)
    return [];
  const limit = Math.max(4, Math.floor(maxCharsPerLine));
  const words = text.split(/\s+/);
  const lines = [];
  let current = "";
  for (const word of words) {
    if (!current) {
      if (word.length <= limit)
        current = word;
      else
        lines.push(`${word.slice(0, Math.max(3, limit - 1))}…`);
    } else if (current.length + 1 + word.length <= limit) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      if (word.length <= limit)
        current = word;
      else
        current = `${word.slice(0, Math.max(3, limit - 1))}…`;
    }
    if (lines.length >= maxLines)
      break;
  }
  if (lines.length < maxLines && current)
    lines.push(current);
  const consumed = lines.join(" ").replace(/…/g, "");
  if (lines.length === maxLines && consumed.length < text.length) {
    const last = lines[maxLines - 1];
    if (!last.endsWith("…")) {
      lines[maxLines - 1] = last.length >= limit ? `${last.slice(0, Math.max(3, limit - 1))}…` : `${last}…`;
    }
  }
  return lines.slice(0, maxLines);
}
function shortPinLabel(name, maxChars) {
  const clean = name.trim();
  if (clean.length <= maxChars)
    return clean;
  const first = clean.split(/\s+/)[0] || clean;
  if (first.length <= maxChars)
    return first;
  return `${first.slice(0, Math.max(3, maxChars - 1))}…`;
}
function layoutTilePins(tile) {
  const pins = tile.pins;
  if (!pins.length)
    return [];
  const ordered = [...pins].sort((a, b) => a.x - b.x);
  const maxPerRow = tile.w >= 25 ? 4 : tile.w >= 15 ? 3 : tile.w >= 10 ? 2 : 1;
  const rows = Math.ceil(ordered.length / maxPerRow);
  const placements = [];
  const bandTop = tile.y + tile.h * (rows > 1 ? 0.56 : 0.64);
  const bandBottom = tile.y + tile.h * 0.79;
  const bandHeight = Math.max(1.2, bandBottom - bandTop);
  for (let i = 0;i < ordered.length; i++) {
    const row = Math.floor(i / maxPerRow);
    const col = i % maxPerRow;
    const colsInRow = Math.min(maxPerRow, ordered.length - row * maxPerRow);
    const fracX = (col + 0.5) / colsInRow;
    const padX = Math.min(2.2, tile.w * 0.16);
    const usableW = Math.max(1, tile.w - padX * 2);
    const px = tile.x + padX + usableW * fracX;
    const py = rows === 1 ? bandTop + bandHeight * 0.45 : bandTop + bandHeight * (row + 0.5) / rows;
    placements.push({ pin: ordered[i], px, py, row, colsInRow });
  }
  return placements;
}
function setup(ctx) {
  let reqCounter = 0;
  let pendingRequestId = null;
  const cleanups = [];
  const messageMount = typeof ctx.messages?.getLatestMessageId === "function" && typeof ctx.dom.findMessageElement === "function" && typeof ctx.dom.inject === "function" && typeof ctx.dom.uninject === "function";
  const tab = messageMount ? undefined : ctx.ui.registerDrawerTab({
    id: "atlas",
    title: "LumiAtlas",
    shortName: "Atlas",
    headerTitle: "Atlas Map",
    description: "Background simulation: states, map, and ledger",
    keywords: ["map", "atlas", "world", "region", "local", "pins", "states", "simulation"],
    iconSvg: ATLAS_ICON_SVG
  });
  const removeStyle = ctx.dom.addStyle(STYLES);
  const state = {
    activeChatId: ctx.getActiveChat().chatId,
    config: { enabled: false, autoUpdate: true, connectionId: null, reasoningMode: "inherit" },
    connections: [],
    atlas: null,
    internalState: null,
    internalLoading: true,
    internalInvalid: false,
    archives: { local: [], region: [], world: [] },
    selectedLayerId: { local: null, region: null, world: null },
    scale: "local",
    stateSection: "world",
    expandedCards: new Set,
    floor: 0,
    selectedTileId: null,
    busy: false,
    stream: null,
    thinkingOpen: true,
    statusMessage: "Loading Atlas…",
    error: null,
    settingsOpen: false,
    showPins: true,
    showRoads: true,
    showLabels: true,
    camera: { x: -50, y: -50, w: 100, h: 100 },
    cameraScaleKey: "",
    destroyed: false
  };
  const root = el4("div", "la-root");
  const header = el4("div", "la-header");
  const titleGroup = el4("div", "la-title-group");
  const locationEl = el4("div", "la-location", "LumiAtlas");
  const subtitleEl = el4("div", "la-subtitle", "Loading…");
  titleGroup.append(locationEl, subtitleEl);
  const actions = el4("div", "la-actions");
  const analyzeBtn = el4("button", "la-btn la-btn-primary", "Analyze");
  const lightBtn = el4("button", "la-btn", "Light Rebuild");
  lightBtn.title = "Compare recent context and patch the saved Atlas without starting over.";
  const rebuildBtn = el4("button", "la-btn la-btn-danger", "Full Rebuild");
  const cancelBtn = el4("button", "la-btn la-btn-danger", "Cancel");
  cancelBtn.hidden = true;
  const settingsBtn = el4("button", "la-btn", "Settings");
  settingsBtn.type = "button";
  actions.append(analyzeBtn, lightBtn, cancelBtn);
  if (!messageMount)
    actions.append(settingsBtn);
  header.append(titleGroup, actions);
  const settingsBox = el4("div", "la-settings");
  settingsBox.hidden = true;
  const connField = el4("label", "la-field", "Background Model · Updates");
  const connSelect = el4("select", "la-select");
  connField.append(connSelect);
  const rebuildConnField = el4("label", "la-field", "Background Model · Rebuild & first build");
  const rebuildConnSelect = el4("select", "la-select");
  rebuildConnField.append(rebuildConnSelect);
  const toggles = el4("div", "la-toggles");
  const enabledLabel = el4("label", "la-check");
  const enabledInput = el4("input");
  enabledInput.type = "checkbox";
  enabledLabel.append(enabledInput, document.createTextNode("Enable"));
  const autoLabel = el4("label", "la-check");
  const autoInput = el4("input");
  autoInput.type = "checkbox";
  autoLabel.append(autoInput, document.createTextNode("Auto-update"));
  const reasoningLabel = el4("label", "la-check");
  const reasoningInput = el4("input");
  reasoningInput.type = "checkbox";
  reasoningLabel.append(reasoningInput, document.createTextNode("Thinking"));
  const refreshBtn = el4("button", "la-btn", "Reload");
  toggles.append(enabledLabel, autoLabel, reasoningLabel, refreshBtn);
  const editForm = el4("form", "la-edit-form");
  const editLabel = el4("label", "la-field", "Ask Atlas to make a change");
  const editInput = el4("textarea");
  editInput.rows = 3;
  editInput.maxLength = 4000;
  editInput.placeholder = "Correct my position to the east door.";
  editLabel.append(editInput);
  const editBtn = el4("button", "la-btn la-btn-primary", "Apply Atlas edit");
  editBtn.type = "submit";
  const editHelp = el4("div", "la-subtitle", "Edits this chat’s saved Atlas using the background model. Does not send a chat message.");
  editForm.append(editLabel, editHelp, editBtn);
  const fullRebuild = el4("details");
  fullRebuild.append(el4("summary", undefined, "Major changes & recovery"), el4("p", "la-subtitle", "Starts over from the full transcript. Use for a fork, a major rewrite, or a damaged save. Try Light Rebuild for routine fixes."), rebuildBtn);
  settingsBox.append(connField, rebuildConnField, toggles, editForm, fullRebuild);
  const errorBanner = el4("div", "la-banner la-banner-error");
  errorBanner.hidden = true;
  const staleBanner = el4("div", "la-banner la-banner-stale");
  staleBanner.hidden = true;
  const thinkingBox = el4("div", "la-thinking");
  thinkingBox.hidden = true;
  const thinkingHead = el4("div", "la-thinking-head");
  const thinkingTitle = el4("div", "la-thinking-title");
  const thinkingDot = el4("span", "la-thinking-dot la-pulse");
  const thinkingLabel = el4("span", undefined, "Model thinking…");
  thinkingTitle.append(thinkingDot, thinkingLabel);
  const thinkingMeta = el4("span", "la-thinking-meta", "");
  thinkingHead.append(thinkingTitle, thinkingMeta);
  const thinkingBody = el4("pre", "la-thinking-body", "");
  thinkingBox.append(thinkingHead, thinkingBody);
  const browser = el4("div", "la-browser");
  const mapSection = el4("div", "la-section la-map-section");
  const mapHead = el4("div", "la-section-head");
  const mapTitle = el4("div", "la-section-title");
  mapTitle.append(el4("span", "la-section-icon", "\uD83D\uDDFA"), el4("span", undefined, "Map"));
  mapHead.append(mapTitle);
  const mapControls = el4("div", "la-map-controls");
  const scaleField = el4("label", "la-field", "Scale");
  const scaleSelect = el4("select", "la-select");
  scaleSelect.setAttribute("aria-label", "Map scale");
  for (const [value, label] of [["local", "Local"], ["region", "Region"], ["world", "World"]]) {
    const opt = el4("option", undefined, label);
    opt.value = value;
    scaleSelect.append(opt);
  }
  scaleField.append(scaleSelect);
  const zoneField = el4("label", "la-field", "Zone");
  const zoneSelect = el4("select", "la-select");
  zoneSelect.setAttribute("aria-label", "Zone map");
  zoneField.append(zoneSelect);
  mapControls.append(scaleField, zoneField);
  const canvasWrap = el4("div", "la-canvas-wrap");
  const svg = svgEl("svg", { class: "la-svg", viewBox: "-50 -50 100 100", preserveAspectRatio: "xMidYMid meet" });
  const hudBadge = el4("div", "la-hud-badge", "Local");
  const hudCorner = el4("div", "la-hud-corner");
  const zoomInBtn = el4("button", "la-btn la-btn-icon", "+");
  zoomInBtn.title = "Zoom in";
  const zoomOutBtn = el4("button", "la-btn la-btn-icon", "−");
  zoomOutBtn.title = "Zoom out";
  const fitBtn = el4("button", "la-btn la-btn-icon", "Fit");
  fitBtn.title = "Fit map";
  hudCorner.append(zoomOutBtn, zoomInBtn, fitBtn);
  const floorBar = el4("div", "la-hud-floors");
  floorBar.setAttribute("aria-label", "Map floors");
  const emptyOverlay = el4("div", "la-empty-overlay");
  const floorSelect = el4("select", "la-select la-floor-select");
  floorSelect.setAttribute("aria-label", "Map floor");
  floorSelect.hidden = true;
  const mapHud = el4("div", "la-map-hud");
  mapHud.append(floorBar, floorSelect, hudCorner);
  canvasWrap.append(svg, hudBadge, mapHud, emptyOverlay);
  const mapToolbar = el4("div", "la-map-toolbar");
  const pinsToggle = el4("button", "la-btn la-btn-active", "Pins");
  const roadsToggle = el4("button", "la-btn la-btn-active", "Roads");
  const labelsToggle = el4("button", "la-btn la-btn-active", "Labels");
  mapToolbar.append(pinsToggle, roadsToggle, labelsToggle);
  const inspector = el4("div", "la-inspector");
  const mapBody = el4("div", "la-section-body");
  mapBody.append(mapControls, canvasWrap, mapToolbar, inspector);
  mapSection.append(mapHead, mapBody);
  const statesSection = el4("div", "la-section la-states-section");
  const statesHead = el4("div", "la-section-head");
  const statesTitle = el4("div", "la-section-title");
  statesTitle.append(el4("span", "la-section-icon", "\uD83D\uDCCA"), el4("span", undefined, "Internal States"));
  statesHead.append(statesTitle);
  const statusBar = el4("div", "la-status-bar");
  const stateLayout = el4("div", "la-state-layout");
  const sidebar = el4("div", "la-sidebar");
  const stateContent = el4("div", "la-state-content");
  for (const category of CATEGORIES) {
    const sections = STATE_SECTIONS2.filter((s) => s.category === category);
    if (!sections.length)
      continue;
    sidebar.append(el4("div", "la-sidebar-category", category));
    for (const section of sections) {
      const item = el4("div", "la-sidebar-item");
      item.setAttribute("data-section", section.id);
      const icon = el4("span", "la-sidebar-icon", section.icon);
      icon.style.color = section.color;
      item.append(icon, el4("span", undefined, section.label));
      sidebar.append(item);
    }
  }
  if (!messageMount)
    stateLayout.append(sidebar);
  stateLayout.append(stateContent);
  const statesBody = el4("div", "la-section-body");
  statesBody.append(statusBar, stateLayout);
  statesSection.append(statesHead, statesBody);
  const ledgerSection = el4("div", "la-section");
  const ledgerHead = el4("div", "la-section-head");
  const ledgerTitle = el4("div", "la-section-title");
  ledgerTitle.append(el4("span", "la-section-icon", "\uD83D\uDCD2"), el4("span", undefined, "Ledger"));
  ledgerHead.append(ledgerTitle);
  const ledgerBody = el4("div", "la-section-body la-ledger-body");
  ledgerSection.append(ledgerHead, ledgerBody);
  const healthSection = el4("section", "la-section la-health");
  healthSection.append(el4("div", "la-section-head", "♥ Health & Conditions"));
  const healthBody = el4("div", "la-health-body");
  healthSection.append(healthBody);
  browser.append(mapSection, statesSection, ledgerSection);
  if (messageMount)
    browser.append(healthSection);
  const content = messageMount ? el4("div", "la-inline-content") : root;
  const viewControls = el4("div", "la-view-controls");
  const navigation = el4("nav", "la-section-grid");
  navigation.setAttribute("aria-label", "Atlas sections");
  const views = { map: mapSection, states: statesSection, ledger: ledgerSection, health: healthSection };
  let quickMode = false;
  let selectedView = "map";
  const viewButtons = new Map;
  const sectionPicker = el4("select", "la-select");
  sectionPicker.setAttribute("aria-label", "Atlas section");
  const pickerField = el4("label", "la-field la-section-field", "Section");
  pickerField.append(sectionPicker);
  const pickerRow = el4("div", "la-view-picker-row");
  const sectionOptions = new Map;
  if (messageMount) {
    const choices = [
      ...STATE_SECTIONS2.slice(0, 3),
      { id: "map", label: "Atlas Map", icon: "\uD83D\uDDFA" },
      ...STATE_SECTIONS2.slice(3),
      { id: "ledger", label: "Ledger", icon: "\uD83D\uDCD2" }
    ];
    for (const choice of choices) {
      const { id, label, icon } = choice;
      const button = el4("button", "la-btn la-section-pick");
      button.type = "button";
      button.dataset.view = id;
      if ("category" in choice)
        button.dataset.stateTone = stateTone(choice);
      const glyph = el4("span", "la-section-glyph", icon);
      glyph.setAttribute("aria-hidden", "true");
      button.append(glyph, el4("span", undefined, label));
      navigation.append(button);
      viewButtons.set(id, button);
      const option = el4("option", undefined, label);
      option.value = id;
      sectionOptions.set(id, option);
      if (id !== "ledger")
        sectionPicker.append(option);
    }
    pickerRow.append(pickerField);
    viewControls.append(pickerRow, navigation, mapControls);
    root.append(viewControls, content);
  }
  const settingsMenu = el4("section", "la-settings-menu");
  if (messageMount) {
    settingsMenu.setAttribute("aria-label", "LumiAtlas settings");
    settingsBtn.setAttribute("aria-label", "Atlas settings");
    settingsBtn.classList.add("la-settings-trigger");
    pickerRow.append(settingsBtn);
    settingsMenu.append(header, settingsBox);
    content.append(settingsMenu);
  } else {
    content.append(header, settingsBox);
  }
  content.append(errorBanner, staleBanner, thinkingBox, browser);
  let inline;
  const quick = el4("section", "la-quick");
  quick.setAttribute("aria-label", "Atlas quick status");
  const hudHead = el4("div", "la-hud-header");
  const hudCrest = el4("span", "la-hud-crest", "✧");
  hudCrest.setAttribute("aria-hidden", "true");
  const hudIdentity = el4("div", "la-hud-identity");
  const hudName = el4("strong", undefined, "Character Status");
  const hudSync = el4("span", "la-hud-sync");
  hudIdentity.append(hudName, hudSync);
  hudHead.append(hudCrest, hudIdentity, el4("span", "la-hud-brand", "LumiAtlas"));
  const hudPanels = el4("div", "la-hud-panels");
  const hudHealth = el4("div", "la-hud-panel");
  const hudCondition = el4("strong", "la-hud-condition");
  const hudResources = el4("div", "la-hud-resources");
  const hudConditionRow = el4("div", "la-hud-condition-row");
  hudConditionRow.append(el4("span", "la-hud-label", "Condition"), hudCondition);
  hudHealth.append(hudConditionRow, hudResources);
  const hudLocation = el4("section", "la-hud-panel");
  hudLocation.setAttribute("aria-label", "World status");
  const hudWorld = el4("dl", "la-hud-world-fields");
  const hudScene = el4("details", "la-hud-scene");
  const hudSceneFields = el4("dl", "la-hud-world-fields");
  hudScene.append(el4("summary", undefined, "Scene details"), hudSceneFields);
  hudScene.hidden = true;
  const worldFields = [
    ["loc", "Location"],
    ["time", "Time"],
    ["date", "Date"],
    ["ct", "Turn"],
    ["weather", "Weather"],
    ["room", "Scene"],
    ["user_pos", "Position"],
    ["pacing", "Pacing"],
    ["audio", "Ambience"],
    ["entries", "Entrances"],
    ["obstacles", "Obstacles"]
  ];
  const hudWorldValues = worldFields.map(([tag, label]) => {
    const row = el4("div");
    row.dataset.world = tag;
    const value = el4("dd");
    row.append(el4("dt", "la-hud-label", label), value);
    const scene = ["room", "pacing", "audio", "entries", "obstacles"].includes(tag);
    const grid = scene ? hudSceneFields : hudWorld;
    grid.append(row);
    return { tag, row, value, scene };
  });
  const hudMap = el4("button", "la-hud-minimap");
  hudMap.type = "button";
  hudMap.setAttribute("aria-label", "Open local map");
  hudLocation.append(el4("strong", undefined, "World Status"), hudWorld, hudScene);
  hudHead.append(hudMap);
  hudPanels.append(hudHealth, hudLocation);
  let hudMapLayer;
  function renderHudMap(layer) {
    if (hudMapLayer === layer)
      return;
    hudMapLayer = layer;
    hudMap.replaceChildren();
    const tiles = layer ? getVisibleTiles(layer, layer.activeFloor) : [];
    hudMap.hidden = !tiles.length;
    if (!tiles.length)
      return;
    const { x, y, w, h } = computeViewBox(tiles, 3);
    const preview = svgEl("svg", { viewBox: `${x} ${y} ${w} ${h}`, "aria-hidden": "true" });
    for (const tile of tiles) {
      const current = tile.id === layer?.currentTileId;
      preview.append(svgEl("rect", {
        x: tile.x,
        y: tile.y,
        width: tile.w,
        height: tile.h,
        rx: 0.8,
        fill: current ? "#eeadc9" : "#6b526e",
        stroke: current ? "#ffe5f2" : "#a68baa",
        "stroke-width": current ? 0.9 : 0.45
      }));
    }
    hudMap.append(preview);
  }
  const quickRecap = el4("div", "la-quick-line la-quick-recap");
  quickRecap.setAttribute("role", "status");
  const hudLog = el4("div", "la-hud-panel");
  hudLog.append(el4("span", "la-hud-label", "Last turn"), quickRecap);
  const quickActions = el4("div", "la-quick-actions");
  const quickButtons = new Map;
  for (const [id, label] of [["map", "◇ Map"], ["inv", "▣ Inventory"], ["health", "♥ Health"], ["ledger", "▤ Ledger"], ["full", "✦ Full Atlas"]]) {
    const button = el4("button", "la-btn");
    const [icon, ...words] = label.split(" ");
    const glyph = el4("span", "la-hud-action-icon", icon);
    glyph.setAttribute("aria-hidden", "true");
    button.append(glyph, el4("span", undefined, words.join(" ")));
    button.type = "button";
    button.dataset.quick = id;
    if (id !== "ledger")
      quickActions.append(button);
    quickButtons.set(id, button);
  }
  hudMap.hidden = true;
  quick.append(hudHead, hudPanels, hudLog, quickActions);
  if (messageMount) {
    inline = el4("section", "la-inline");
    inline.setAttribute("aria-label", "Atlas details");
    inline.hidden = true;
    inline.append(root);
  } else {
    tab?.root.replaceChildren(root);
  }
  let attachedId = null;
  let wrapper;
  function detachMessagePanel() {
    if (wrapper)
      ctx.dom.uninject(wrapper);
    wrapper = undefined;
    attachedId = null;
  }
  function syncMessagePanel() {
    if (!inline || state.destroyed)
      return;
    const latest = state.activeChatId && ctx.getActiveChat().chatId === state.activeChatId ? ctx.messages.getLatestMessageId() : null;
    if (latest === attachedId)
      return;
    detachMessagePanel();
    if (!latest)
      return;
    const bubble = ctx.dom.findMessageElement(latest);
    if (!bubble?.isConnected)
      return;
    const footer = bubble.querySelector('[data-spindle-mount="message_footer"]');
    wrapper = ctx.dom.inject(footer ?? bubble, "", "beforeend");
    wrapper.classList.add("la-message-panel");
    wrapper.append(quick, inline);
    attachedId = latest;
  }
  if (inline) {
    for (const event of ["MESSAGE_SENT", "USER_MESSAGE_RENDERED", "CHARACTER_MESSAGE_RENDERED", "MESSAGE_DELETED"]) {
      cleanups.push(ctx.events.on(event, syncMessagePanel));
    }
    const observer = new window.MutationObserver(syncMessagePanel);
    observer.observe(document.body, { childList: true, subtree: true });
    cleanups.push(() => observer.disconnect(), detachMessagePanel);
  }
  function send(msg) {
    if (state.destroyed)
      return;
    ctx.sendToBackend(msg);
  }
  function requestInit() {
    const reqId = makeRequestId(ctx, ++reqCounter);
    pendingRequestId = reqId;
    const active = ctx.getActiveChat();
    state.activeChatId = active.chatId;
    send({ type: "init", requestId: reqId, chatId: active.chatId });
  }
  function availableLayers(scale) {
    const result = [];
    const active = state.atlas?.maps?.[scale];
    if (active && active.tiles.length > 0)
      result.push(active);
    if (scale === "local")
      for (const plan of state.atlas?.chartedZones ?? []) {
        if (plan.tiles.length && !result.some((layer) => sameMapZone(layer, plan)))
          result.push(plan);
      }
    for (const archived of state.archives[scale] ?? []) {
      if (archived && archived.tiles.length > 0 && !result.some((layer) => sameMapZone(layer, archived)))
        result.push(archived);
    }
    return result;
  }
  function reconcileSelectedLayers() {
    for (const scale of ["local", "region", "world"]) {
      const id = state.selectedLayerId[scale];
      if (id && !availableLayers(scale).some((layer) => layer.id === id))
        state.selectedLayerId[scale] = null;
    }
  }
  function currentLayer() {
    const active = state.atlas?.maps?.[state.scale] ?? null;
    const pickedId = state.selectedLayerId[state.scale];
    if (pickedId) {
      const match = availableLayers(state.scale).find((l) => l.id === pickedId);
      if (match)
        return match;
    }
    return active;
  }
  function fitCamera(force = false) {
    const layer = currentLayer();
    const key = `${state.activeChatId ?? ""}:${state.scale}:${state.floor}:${layer?.id ?? ""}:${layer?.tiles.length ?? 0}`;
    if (!force && state.cameraScaleKey === key)
      return;
    const tiles = layer ? getVisibleTiles(layer, state.floor) : [];
    state.camera = computeViewBox(tiles, state.scale === "local" ? 6 : 8);
    state.cameraScaleKey = key;
    applyCamera();
  }
  function applyCamera() {
    const { x, y, w, h } = state.camera;
    svg.setAttribute("viewBox", `${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)}`);
  }
  function zoom(factor) {
    const { x, y, w, h } = state.camera;
    const nw = Math.max(18, Math.min(320, w * factor));
    const nh = Math.max(18, Math.min(320, h * factor));
    state.camera = { x: x + (w - nw) / 2, y: y + (h - nh) / 2, w: nw, h: nh };
    applyCamera();
  }
  function renderMapSvg() {
    svg.replaceChildren();
    const layer = currentLayer();
    const tiles = layer ? getVisibleTiles(layer, state.floor) : [];
    if (!state.activeChatId) {
      hudBadge.textContent = "No Chat";
      emptyOverlay.hidden = false;
      emptyOverlay.replaceChildren(el4("strong", undefined, "Open a roleplay chat"), el4("span", undefined, "LumiAtlas tracks states per chat."));
      return;
    }
    hudBadge.textContent = layer && layer.tiles.length > 0 ? `${layer.name}${state.scale === "local" ? ` · F${state.floor}` : ""} (${tiles.length})` : state.scale.toUpperCase();
    if (!layer || tiles.length === 0) {
      emptyOverlay.hidden = false;
      emptyOverlay.replaceChildren(el4("strong", undefined, `No ${state.scale} tiles yet`), el4("span", undefined, state.config.rebuildConnectionId ?? state.config.connectionId ? "Click Analyze to generate." : "Pick a model in Settings, then Analyze."));
      return;
    }
    emptyOverlay.hidden = true;
    fitCamera(false);
    const defs = svgEl("defs");
    const gridPat = svgEl("pattern", { id: "la-grid-pat", width: 5, height: 5, patternUnits: "userSpaceOnUse" });
    gridPat.append(svgEl("path", { d: "M 5 0 L 0 0 0 5", fill: "none", stroke: "rgba(255,255,255,0.045)", "stroke-width": 0.25 }));
    const fogPat = svgEl("pattern", { id: "la-fog-pat", width: 4, height: 4, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" });
    fogPat.append(svgEl("rect", { width: 4, height: 4, fill: "#262938" }));
    fogPat.append(svgEl("line", { x1: 0, y1: 0, x2: 0, y2: 4, stroke: "rgba(255,255,255,0.12)", "stroke-width": 1.2 }));
    defs.append(gridPat, fogPat);
    svg.append(defs);
    svg.append(svgEl("rect", { x: -300, y: -300, width: 600, height: 600, fill: "url(#la-grid-pat)" }));
    const tileById = new Map(tiles.map((t) => [t.id, t]));
    for (const tile of tiles) {
      const clip = svgEl("clipPath", { id: `la-clip-${tile.id}` });
      clip.append(svgEl("rect", { x: tile.x + 0.35, y: tile.y + 0.35, width: Math.max(0.5, tile.w - 0.7), height: Math.max(0.5, tile.h - 0.7), rx: state.scale === "local" ? 0.6 : 1 }));
      defs.append(clip);
    }
    const tilesLayer = svgEl("g", { class: "la-layer-tiles" });
    for (const tile of tiles) {
      const isCurrent = layer.currentTileId === tile.id || tile.status === "current";
      const isSelected = state.selectedTileId === tile.id;
      const isFog = tile.status === "locked" || tile.status === "unexplored";
      const isRumored = tile.status === "rumored";
      const g = svgEl("g", { class: `la-tile-group${isCurrent ? " la-tile-current" : ""}${isSelected ? " la-tile-selected" : ""}`, "data-tile-id": tile.id });
      const fillColor = isFog ? "url(#la-fog-pat)" : defaultTileColor(tile, state.scale);
      const rect = svgEl("rect", {
        class: "la-tile-rect",
        x: tile.x,
        y: tile.y,
        width: tile.w,
        height: tile.h,
        rx: state.scale === "local" ? 0.8 : 1.2,
        fill: fillColor,
        stroke: isFog ? "#6b7280" : "rgba(255,255,255,0.28)",
        "stroke-width": state.scale === "local" ? 0.35 : 0.4
      });
      if (isRumored)
        rect.setAttribute("stroke-dasharray", "1.4 1.1");
      g.append(rect);
      if (!isFog) {
        g.append(svgEl("rect", { x: tile.x + 0.25, y: tile.y + 0.25, width: Math.max(0, tile.w - 0.5), height: Math.max(0, tile.h * 0.28), rx: state.scale === "local" ? 0.6 : 0.9, fill: "rgba(255,255,255,0.06)", "pointer-events": "none" }));
      }
      const titleTag = svgEl("title");
      titleTag.textContent = `${tile.name}${tile.sizeLabel ? ` (${tile.sizeLabel})` : ""}${tile.summary ? `
${tile.summary}` : ""}`;
      g.append(titleTag);
      g.addEventListener("click", (ev) => {
        ev.stopPropagation();
        state.selectedTileId = tile.id;
        renderAll();
      });
      tilesLayer.append(g);
    }
    svg.append(tilesLayer);
    if (state.showRoads && layer.roads.length > 0) {
      const roadsLayer = svgEl("g", { class: "la-layer-roads", "pointer-events": "none", opacity: "0.82" });
      for (const road of layer.roads) {
        const a = tileById.get(road.from);
        const b = tileById.get(road.to);
        if (!a || !b)
          continue;
        const shared = findSharedEdge(a, b);
        if (state.scale === "local" && shared && road.kind === "door") {
          const doorLen = 2.2;
          const x1 = shared.orientation === "horizontal" ? shared.midX - doorLen / 2 : shared.midX;
          const y1 = shared.orientation === "vertical" ? shared.midY - doorLen / 2 : shared.midY;
          const x2 = shared.orientation === "horizontal" ? shared.midX + doorLen / 2 : shared.midX;
          const y2 = shared.orientation === "vertical" ? shared.midY + doorLen / 2 : shared.midY;
          roadsLayer.append(svgEl("line", { x1, y1, x2, y2, stroke: "#f5d08a", "stroke-width": 1.05, "stroke-linecap": "round" }));
        } else {
          const [x1, y1, x2, y2] = connectorSegment(a, b);
          const strokeColor = road.kind === "sea_route" ? "#60a5fa" : road.kind === "transit" ? "#c084fc" : road.kind === "stairs" ? "#fde047" : "#d4b47c";
          roadsLayer.append(svgEl("line", { x1, y1, x2, y2, stroke: "rgba(15,17,26,0.68)", "stroke-width": road.kind === "road" ? 1.2 : 0.88, "stroke-linecap": "round" }));
          const line = svgEl("line", { x1, y1, x2, y2, stroke: strokeColor, "stroke-width": road.kind === "road" ? 0.6 : 0.42, "stroke-linecap": "round" });
          if (road.basis === "charted" || road.kind === "path" || road.kind === "sea_route" || road.kind === "stairs")
            line.setAttribute("stroke-dasharray", "1.3 1.0");
          roadsLayer.append(line);
        }
      }
      svg.append(roadsLayer);
    }
    if (state.showLabels) {
      const labelsLayer = svgEl("g", { class: "la-layer-labels", "pointer-events": "none" });
      for (const tile of tiles) {
        const isFog = tile.status === "locked" || tile.status === "unexplored";
        const hasPins = state.showPins && tile.pins.length > 0;
        const labelZoneH = hasPins ? tile.h * 0.56 : tile.h * 0.86;
        const labelZoneTop = tile.y + (hasPins ? tile.h * 0.06 : tile.h * 0.07);
        const cx = tile.x + tile.w / 2;
        const usableW = Math.max(2.6, tile.w - 1.4);
        const baseFont = Math.max(0.95, Math.min(state.scale === "local" ? 1.95 : 2.35, usableW / 6.6, labelZoneH / (tile.sizeLabel && !isFog ? 3.8 : 2.6)));
        const maxChars = Math.max(4, Math.floor(usableW / (baseFont * 0.6)));
        const maxLines = labelZoneH >= baseFont * 4.2 ? 3 : labelZoneH >= baseFont * 2.5 ? 2 : 1;
        const rawLabel = isFog && (tile.basis !== "charted" || tile.status === "locked") ? `\uD83D\uDD12 ${tile.name}` : tile.name;
        const lines = wrapTextLines(rawLabel, maxChars, maxLines);
        const lineHeight = baseFont * 1.18;
        const sizeFont = baseFont * 0.72;
        const showSize = Boolean(tile.sizeLabel && !isFog && labelZoneH >= lines.length * lineHeight + sizeFont * 1.4);
        const totalTextH = lines.length * lineHeight + (showSize ? sizeFont * 1.35 : 0);
        const startY = labelZoneTop + (labelZoneH - totalTextH) / 2 + baseFont * 0.88;
        const clippedGroup = svgEl("g", { "clip-path": `url(#la-clip-${tile.id})` });
        const labelEl = svgEl("text", { class: "la-tile-label", x: cx, y: startY.toFixed(2), "text-anchor": "middle", "font-size": baseFont.toFixed(2) });
        lines.forEach((lineText, idx) => {
          const tspan = svgEl("tspan", { x: cx, dy: idx === 0 ? "0" : lineHeight.toFixed(2) });
          tspan.textContent = lineText;
          labelEl.append(tspan);
        });
        clippedGroup.append(labelEl);
        if (showSize) {
          const sizeY = startY + (lines.length - 1) * lineHeight + sizeFont * 1.45;
          const sizeText = svgEl("text", { class: "la-tile-size", x: cx, y: sizeY.toFixed(2), "text-anchor": "middle", "font-size": sizeFont.toFixed(2) });
          sizeText.textContent = tile.sizeLabel;
          clippedGroup.append(sizeText);
        }
        labelsLayer.append(clippedGroup);
      }
      svg.append(labelsLayer);
    }
    if (state.showPins) {
      const pinsLayer = svgEl("g", { class: "la-layer-pins" });
      for (const tile of tiles) {
        if (!tile.pins.length)
          continue;
        const placements = layoutTilePins(tile);
        const tilePinGroup = svgEl("g", { "clip-path": `url(#la-clip-${tile.id})` });
        const dotBase = Math.max(0.55, Math.min(0.92, Math.min(tile.w, tile.h) * 0.055));
        const pinFont = Math.max(0.85, Math.min(1.28, tile.w / (Math.max(1, placements[0]?.colsInRow ?? 1) * 6.4)));
        for (const { pin, px, py, colsInRow } of placements) {
          const color = defaultPinColor(pin);
          const pinGroup = svgEl("g", { style: "cursor:pointer" });
          const dotR = pin.isPlayer ? dotBase * 1.18 : dotBase;
          if (pin.isPlayer) {
            pinGroup.append(svgEl("circle", { cx: px.toFixed(2), cy: py.toFixed(2), r: (dotR * 1.75).toFixed(2), fill: "rgba(254,240,138,0.26)", stroke: "#fde047", "stroke-width": 0.24 }));
          }
          pinGroup.append(svgEl("circle", { cx: px.toFixed(2), cy: py.toFixed(2), r: dotR.toFixed(2), fill: color, stroke: "#0f111a", "stroke-width": 0.28 }));
          const slotW = Math.max(3, (tile.w - 1.2) / Math.max(1, colsInRow));
          const maxPinChars = Math.max(4, Math.floor(slotW / (pinFont * 0.6)));
          const pinLabel = svgEl("text", { class: "la-pin-label", x: px.toFixed(2), y: (py + dotR + pinFont * 1.05).toFixed(2), "text-anchor": "middle", "font-size": pinFont.toFixed(2) });
          pinLabel.textContent = shortPinLabel(pin.name, maxPinChars);
          pinGroup.append(pinLabel);
          const pinTitle = svgEl("title");
          pinTitle.textContent = pinLabelText(pin);
          pinGroup.append(pinTitle);
          pinGroup.addEventListener("click", (ev) => {
            ev.stopPropagation();
            state.selectedTileId = tile.id;
            renderAll();
          });
          tilePinGroup.append(pinGroup);
        }
        pinsLayer.append(tilePinGroup);
      }
      svg.append(pinsLayer);
    }
  }
  function pinLabelText(pin) {
    const presence = pin.presence === "simulated" ? " — Simulated" : pin.presence === "last_known" ? " — Last known" : pin.presence === "confirmed" ? " — Confirmed" : "";
    return `${pin.name}${presence}${pin.note ? ` (${pin.note})` : ""}`;
  }
  function renderInspector() {
    inspector.replaceChildren();
    const layer = currentLayer();
    if (!layer || !layer.tiles.length) {
      inspector.append(el4("div", "la-subtitle", "Select a tile to inspect."));
      return;
    }
    const visible = getVisibleTiles(layer, state.floor);
    const tile = visible.find((t) => t.id === state.selectedTileId) ?? visible.find((t) => t.id === layer.currentTileId) ?? visible[0];
    if (!tile)
      return;
    const head = el4("div", "la-insp-head");
    head.append(el4("div", "la-insp-title", tile.name));
    const pills = el4("div", "la-pill-row");
    const statusClass = tile.status === "current" || layer.currentTileId === tile.id ? "la-pill la-pill-current" : tile.status === "locked" || tile.status === "unexplored" ? "la-pill la-pill-locked" : "la-pill";
    pills.append(el4("span", statusClass, layer.currentTileId === tile.id ? "here" : tile.status));
    pills.append(el4("span", "la-pill", tile.kind));
    if (tile.basis === "charted")
      pills.append(el4("span", "la-pill", "Charted"));
    if (tile.sizeLabel)
      pills.append(el4("span", "la-pill", tile.sizeLabel));
    head.append(pills);
    inspector.append(head);
    if (tile.summary)
      inspector.append(el4("p", "la-insp-summary", tile.summary));
    if (tile.features.length > 0 && tile.status !== "locked" && tile.status !== "unexplored") {
      inspector.append(el4("div", "la-insp-section-label", "Features & Hooks"));
      const ul = el4("ul", "la-feature-list");
      for (const feat of tile.features)
        ul.append(el4("li", undefined, feat));
      inspector.append(ul);
    }
    if (tile.pins.length > 0) {
      inspector.append(el4("div", "la-insp-section-label", "Character Pins"));
      const row = el4("div", "la-chip-row");
      for (const pin of tile.pins) {
        const chip = el4("span", "la-pin-chip");
        const dot = el4("span", "la-pin-dot");
        dot.style.background = defaultPinColor(pin);
        chip.append(dot, document.createTextNode(pinLabelText(pin)));
        row.append(chip);
      }
      inspector.append(row);
    }
    const neighborIds = new Set(tile.connections);
    for (const road of layer.roads) {
      if (road.from === tile.id)
        neighborIds.add(road.to);
      if (road.to === tile.id)
        neighborIds.add(road.from);
    }
    const neighbors = Array.from(neighborIds).map((id) => layer.tiles.find((t) => t.id === id)).filter((t) => !!t);
    if (neighbors.length > 0) {
      inspector.append(el4("div", "la-insp-section-label", "Connected Routes"));
      const row = el4("div", "la-chip-row");
      for (const n of neighbors) {
        const btn = el4("button", "la-neighbor-btn", n.floor !== tile.floor ? `${n.name} (F${n.floor})` : n.name);
        btn.type = "button";
        btn.addEventListener("click", () => {
          state.floor = n.floor;
          state.selectedTileId = n.id;
          fitCamera(true);
          renderAll();
        });
        row.append(btn);
      }
      inspector.append(row);
    }
    if (state.atlas?.notes && state.atlas.notes.length > 0) {
      inspector.append(el4("div", "la-notes", state.atlas.notes.join(" · ")));
    }
  }
  function renderStatusBar() {
    statusBar.replaceChildren();
    if (!state.internalState)
      return;
    const world = state.internalState.sections.world ?? "";
    const extract = (tag) => {
      const match = world.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "i"));
      return (match?.[1] ?? "").replace(/\u2800+/g, " ").replace(/[ \t]+/g, " ").trim();
    };
    const time = extract("time");
    const date = extract("date");
    const loc = extract("loc");
    const weather = extract("weather");
    if (time)
      statusBar.append(el4("span", "la-status-badge", `\uD83D\uDD50 ${time}`));
    if (date)
      statusBar.append(el4("span", "la-status-badge", `\uD83D\uDCC5 ${date}`));
    if (loc)
      statusBar.append(el4("span", "la-status-badge", `\uD83D\uDCCD ${loc}`));
    if (weather)
      statusBar.append(el4("span", "la-status-badge", weather));
  }
  function renderStateContent() {
    const section = STATE_SECTIONS2.find((s) => s.id === state.stateSection);
    if (section)
      statesSection.dataset.stateTone = stateTone(section);
    const tree = stateContent.getRootNode();
    const priorSearch = section?.id === "inv" ? stateContent.querySelector(".la-pack-search") : null;
    const caret = priorSearch && tree.activeElement === priorSearch ? [priorSearch.selectionStart, priorSearch.selectionEnd] : null;
    stateContent.replaceChildren();
    if (!state.activeChatId) {
      stateContent.append(el4("p", "la-subtitle", "Open a chat to view states."));
      return;
    }
    if (state.internalLoading) {
      stateContent.append(el4("p", "la-subtitle", "Loading states…"));
      return;
    }
    if (state.internalInvalid || state.error && !state.internalState) {
      stateContent.append(el4("p", "la-subtitle", "Unable to load states."));
      return;
    }
    if (!state.internalState) {
      stateContent.append(el4("p", "la-subtitle", "No states available for this chat."));
      return;
    }
    if (!section)
      return;
    const raw = state.internalState.sections[section.id] ?? "";
    if (!raw.trim()) {
      stateContent.append(el4("p", "la-subtitle", `No ${section.label.toLowerCase()} data available.`));
      return;
    }
    renderStateSection({
      sectionId: section.id,
      sectionLabel: section.label,
      sectionColor: section.color,
      collapsible: section.collapsible,
      raw,
      container: stateContent,
      expandedCards: state.expandedCards,
      onToggle: renderStateContent
    });
    if (caret) {
      const input = stateContent.querySelector(".la-pack-search");
      input?.focus({ preventScroll: true });
      if (caret[0] !== null && caret[1] !== null)
        input?.setSelectionRange(caret[0], caret[1]);
    }
  }
  function renderSidebar() {
    const items = sidebar.querySelectorAll(".la-sidebar-item");
    items.forEach((item) => {
      const sectionId = item.getAttribute("data-section");
      item.classList.toggle("la-active", sectionId === state.stateSection);
    });
  }
  let ledgerSource;
  let ledgerChat = null;
  let ledgerRoot = null;
  function currentLedger() {
    const raw = state.activeChatId && !state.internalLoading && !state.internalInvalid && !state.atlas?.stale ? state.internalState?.ledger : undefined;
    if (raw !== ledgerSource || ledgerChat !== state.activeChatId) {
      ledgerSource = raw;
      ledgerChat = state.activeChatId;
      ledgerRoot = revealedLedger(raw);
      ledgerBody.replaceChildren();
    }
    return ledgerRoot;
  }
  function renderLedger() {
    const root = currentLedger();
    if (root) {
      if (!ledgerBody.firstElementChild)
        ledgerBody.append(renderLedgerMenu(root));
      return;
    }
    const message = !state.activeChatId ? "Open a chat to view the ledger." : state.internalLoading ? "Loading…" : "No revealed Ledger available.";
    if (ledgerBody.textContent !== message)
      ledgerBody.replaceChildren(el4("div", "la-ledger-empty", message));
  }
  function readSavedFields(sectionName) {
    const fields = new Map;
    const raw = state.internalState?.sections[sectionName];
    if (!raw || /<!\s*(?:DOCTYPE|ENTITY)/i.test(raw))
      return fields;
    const parsed = new window.DOMParser().parseFromString(`<root xmlns:state="urn:lumi-atlas:state">${raw}</root>`, "application/xml");
    if (parsed.querySelector("parsererror") || parsed.documentElement.children.length !== 1)
      return fields;
    const section = parsed.documentElement.firstElementChild;
    if (section?.tagName !== `state:${sectionName}`)
      return fields;
    const seen = new Set;
    for (const node of Array.from(section.children)) {
      if (seen.has(node.tagName))
        fields.delete(node.tagName);
      else if (!node.children.length)
        fields.set(node.tagName, (node.textContent ?? "").replace(/\u2800/g, " ").trim());
      seen.add(node.tagName);
    }
    return fields;
  }
  function updateQuickIndicators() {
    const active = !quickMode ? "full" : selectedView === "states" ? state.stateSection : selectedView;
    const expanded = Boolean(inline && !inline.hidden);
    for (const [id, button] of quickButtons)
      button.setAttribute("aria-expanded", String(expanded && id === active));
    hudMap.setAttribute("aria-expanded", String(expanded && active === "map"));
  }
  function renderAll() {
    if (state.destroyed)
      return;
    locationEl.textContent = state.atlas?.currentLocation && state.atlas.currentLocation !== "Unknown" ? state.atlas.currentLocation : "LumiAtlas";
    subtitleEl.textContent = state.statusMessage;
    if (inline) {
      const ledgerAvailable = Boolean(currentLedger());
      const ledgerButton = quickButtons.get("ledger");
      if (ledgerAvailable && !ledgerButton.parentElement)
        quickActions.insertBefore(ledgerButton, quickButtons.get("full"));
      if (!ledgerAvailable) {
        ledgerButton.remove();
        if (selectedView === "ledger")
          selectedView = "map";
      }
      const fullLedgerButton = viewButtons.get("ledger");
      if (fullLedgerButton)
        fullLedgerButton.hidden = !ledgerAvailable;
      const ledgerOption = sectionOptions.get("ledger");
      if (ledgerAvailable && !ledgerOption.parentElement)
        sectionPicker.append(ledgerOption);
      if (!ledgerAvailable)
        ledgerOption.remove();
      navigation.hidden = quickMode;
      pickerField.hidden = quickMode;
      settingsBtn.hidden = quickMode;
      const condition = readSavedFields("inv").get("status") || "";
      const world = readSavedFields("world");
      const local = state.atlas?.maps.local;
      const place = local?.tiles.find((tile) => tile.id === local.currentTileId)?.name || state.atlas?.currentLocation;
      const player = local?.tiles.find((tile) => tile.id === local.currentTileId)?.pins.find((pin) => pin.isPlayer) ?? local?.tiles.flatMap((tile) => tile.pins).find((pin) => pin.isPlayer);
      hudName.textContent = player?.name || "Character Status";
      hudCrest.textContent = player?.name ? Array.from(player.name)[0]?.toUpperCase() || "✧" : "✧";
      hudSync.textContent = state.atlas?.stale ? "Needs reconciliation" : state.busy ? "Updating" : state.error ? "Update failed" : state.atlas?.analyzedMessageId ? "Atlas synced" : "Awaiting analysis";
      for (const { tag, row, value } of hudWorldValues) {
        const recorded = world.get(tag);
        const text = recorded || (tag === "loc" && place !== "Unknown" ? place : "");
        row.hidden = !text && !["loc", "time", "date", "ct"].includes(tag);
        value.textContent = text || "Not recorded";
      }
      hudScene.hidden = !hudWorldValues.some((field) => field.scene && !field.row.hidden);
      if (hudScene.hidden)
        hudScene.open = false;
      hudCondition.textContent = condition || "Not recorded";
      const health = readHealth(condition);
      hudResources.replaceChildren();
      for (const reading of health.vitals.filter((r) => r.label === "Health" || r.label === "Mana" || r.label === "Stamina")) {
        const row = el4("div", "la-hud-resource");
        row.append(el4("span", undefined, `${reading.label} ${reading.display}`), healthMeter(row.ownerDocument, reading));
        hudResources.append(row);
      }
      hudResources.hidden = !hudResources.childElementCount;
      renderHudMap(local);
      const changes = state.atlas?.lastTurnChanges;
      const notice = state.atlas?.stale ? "Atlas needs reconciliation" : state.error ? "Atlas update failed" : state.busy ? "Checking the latest reply…" : null;
      if (!notice && changes?.length) {
        const log = el4("ul", "la-hud-turn-log");
        for (const change of changes)
          log.append(el4("li", undefined, change));
        quickRecap.replaceChildren(log);
      } else
        quickRecap.textContent = notice ?? (changes ? "No tracked changes" : "No turn recap yet");
      updateQuickIndicators();
      if (selectedView === "health")
        renderHealth(healthBody, health);
      quick.hidden = !state.activeChatId;
      if (!state.activeChatId)
        inline.hidden = true;
    }
    const hasChat = !!state.activeChatId;
    const hasConn = !!state.config.connectionId;
    const hasRebuildConn = !!(state.config.rebuildConnectionId ?? state.config.connectionId);
    analyzeBtn.disabled = !hasChat || !(state.atlas?.analyzedMessageId ? hasConn : hasRebuildConn) || state.busy;
    lightBtn.disabled = !hasChat || !hasConn || !state.atlas?.analyzedMessageId || state.busy;
    rebuildBtn.disabled = !hasChat || !hasRebuildConn || state.busy;
    editInput.disabled = !hasChat || !hasConn || state.busy;
    editBtn.disabled = editInput.disabled || !state.atlas?.analyzedMessageId || state.atlas.stale || !editInput.value.trim();
    cancelBtn.hidden = !state.busy;
    settingsBtn.classList.toggle("la-btn-active", state.settingsOpen);
    settingsBtn.setAttribute("aria-expanded", String(state.settingsOpen));
    if (!state.settingsOpen)
      fullRebuild.open = false;
    settingsBox.hidden = !messageMount && !state.settingsOpen;
    if (messageMount) {
      settingsMenu.hidden = !state.settingsOpen;
      browser.hidden = state.settingsOpen;
      settingsBtn.textContent = state.settingsOpen ? "Close Settings" : "⚙ Settings";
    }
    for (const [select, id, placeholder] of [
      [connSelect, state.config.connectionId, state.connections.length ? "— Select a connection —" : "No connections available"],
      [rebuildConnSelect, state.config.rebuildConnectionId, "Same as Updates"]
    ]) {
      select.replaceChildren();
      const blank = el4("option", undefined, placeholder);
      blank.value = "";
      select.append(blank);
      for (const c of state.connections) {
        const opt = el4("option", undefined, c.model ? `${c.name} (${c.model})` : c.name);
        opt.value = c.id;
        select.append(opt);
      }
      if (id && !state.connections.some((c) => c.id === id)) {
        const missing = el4("option", undefined, "Saved connection unavailable");
        missing.value = id;
        select.append(missing);
      }
      select.value = id ?? "";
      select.disabled = state.busy;
    }
    enabledInput.checked = state.config.enabled;
    enabledInput.disabled = !hasChat;
    autoInput.checked = state.config.autoUpdate;
    autoInput.disabled = !hasChat || !state.config.enabled;
    reasoningInput.checked = state.config.reasoningMode !== "off";
    errorBanner.hidden = !state.error;
    errorBanner.textContent = state.error ?? "";
    staleBanner.hidden = !state.atlas?.stale;
    staleBanner.textContent = state.atlas?.staleReason ?? "";
    const hasStream = state.busy || Boolean(state.stream && (state.stream.reasoning || state.stream.outputChars > 0));
    thinkingBox.hidden = !hasStream;
    if (hasStream) {
      const phase = state.stream?.phase ?? "thinking";
      const reasoningText = state.stream?.reasoning ?? "";
      const outChars = state.stream?.outputChars ?? 0;
      thinkingDot.classList.toggle("la-pulse", state.busy);
      if (state.busy) {
        thinkingLabel.textContent = phase === "writing" ? "Writing Atlas JSON…" : reasoningText ? "Model thinking…" : "Waiting for model…";
      } else {
        thinkingLabel.textContent = reasoningText ? "Last generation thoughts" : "Last generation output";
      }
      const metaParts = [];
      if (reasoningText)
        metaParts.push(`${reasoningText.length} thinking chars`);
      if (outChars > 0)
        metaParts.push(`${outChars} JSON chars`);
      metaParts.push(state.thinkingOpen ? "Hide" : "Show");
      thinkingMeta.textContent = metaParts.join(" · ");
      thinkingBody.hidden = !state.thinkingOpen;
      if (state.thinkingOpen) {
        if (reasoningText)
          thinkingBody.textContent = reasoningText;
        else if (state.stream?.outputTail)
          thinkingBody.textContent = `Atlas JSON (${outChars} chars)…
${state.stream.outputTail}`;
        else if (state.busy)
          thinkingBody.textContent = state.config.reasoningMode === "off" ? "Streaming JSON directly…" : "Waiting for reasoning tokens…";
        else
          thinkingBody.textContent = "";
        thinkingBody.scrollTop = thinkingBody.scrollHeight;
      }
    }
    scaleSelect.value = state.scale;
    const layers = availableLayers(state.scale);
    zoneSelect.disabled = layers.length === 0;
    zoneSelect.replaceChildren();
    if (!layers.length) {
      const empty = el4("option", undefined, "No maps available");
      empty.value = "";
      zoneSelect.append(empty);
    } else {
      const activeId = state.atlas?.maps?.[state.scale]?.id ?? null;
      for (const l of layers) {
        const isCurrent = l.id === activeId;
        const opt = el4("option", undefined, `${l.name} (${l.tiles.length} ${l.tiles.length === 1 ? "tile" : "tiles"})${isCurrent ? " · Current" : ""}`);
        opt.value = l.id;
        zoneSelect.append(opt);
      }
      zoneSelect.value = currentLayer()?.id ?? layers[0]?.id ?? "";
    }
    floorBar.replaceChildren();
    const layer = currentLayer();
    const floors = layer && state.scale === "local" ? getFloors(layer) : [];
    floorSelect.hidden = floors.length < 2;
    if (floors.length > 1) {
      for (const f of floors) {
        const btn = el4("button", `la-btn${state.floor === f ? " la-btn-active" : ""}`, `F${f}`);
        btn.type = "button";
        btn.setAttribute("aria-pressed", String(state.floor === f));
        btn.addEventListener("click", () => selectFloor(f));
        floorBar.append(btn);
      }
    }
    if (floorSelect.options.length !== floors.length || floors.some((f, index) => floorSelect.options[index].value !== String(f))) {
      floorSelect.replaceChildren(...floors.map((f) => {
        const option = el4("option", undefined, `Floor ${f}`);
        option.value = String(f);
        return option;
      }));
    }
    if (floors.includes(state.floor))
      floorSelect.value = String(state.floor);
    pinsToggle.classList.toggle("la-btn-active", state.showPins);
    roadsToggle.classList.toggle("la-btn-active", state.showRoads);
    labelsToggle.classList.toggle("la-btn-active", state.showLabels);
    if (messageMount) {
      const active = selectedView === "states" ? state.stateSection : selectedView;
      for (const [id, button] of viewButtons)
        button.setAttribute("aria-pressed", String(id === active));
      if (!quickMode && active !== "health" && sectionPicker.value !== active)
        sectionPicker.value = active;
      mapControls.hidden = state.settingsOpen || selectedView !== "map";
      for (const [key, panel] of Object.entries(views))
        panel.hidden = key !== selectedView;
    }
    if (!messageMount || selectedView === "map") {
      renderMapSvg();
      renderInspector();
    }
    if (!messageMount || selectedView === "states") {
      renderStatusBar();
      if (!messageMount)
        renderSidebar();
      renderStateContent();
    }
    if (!messageMount || selectedView === "ledger")
      renderLedger();
  }
  const on = (target, type, handler) => {
    target.addEventListener(type, handler);
    cleanups.push(() => target.removeEventListener(type, handler));
  };
  on(settingsBtn, "click", () => {
    state.settingsOpen = !state.settingsOpen;
    if (messageMount)
      content.scrollTop = 0;
    renderAll();
  });
  on(connSelect, "change", () => {
    const val = connSelect.value || null;
    state.config.connectionId = val;
    state.error = null;
    send({ type: "set_connection", connectionId: val });
    renderAll();
  });
  on(rebuildConnSelect, "change", () => {
    state.error = null;
    send({ type: "set_connection", target: "rebuild", connectionId: rebuildConnSelect.value || null });
  });
  on(enabledInput, "change", () => {
    if (!state.activeChatId)
      return;
    state.config.enabled = enabledInput.checked;
    send({ type: "set_chat_config", chatId: state.activeChatId, enabled: state.config.enabled, autoUpdate: state.config.autoUpdate });
    renderAll();
  });
  on(autoInput, "change", () => {
    if (!state.activeChatId)
      return;
    state.config.autoUpdate = autoInput.checked;
    send({ type: "set_chat_config", chatId: state.activeChatId, enabled: state.config.enabled, autoUpdate: state.config.autoUpdate });
    renderAll();
  });
  on(reasoningInput, "change", () => {
    const reasoningMode = reasoningInput.checked ? "inherit" : "off";
    state.config.reasoningMode = reasoningMode;
    send({ type: "set_reasoning_mode", reasoningMode });
    renderAll();
  });
  on(thinkingHead, "click", () => {
    state.thinkingOpen = !state.thinkingOpen;
    renderAll();
  });
  sidebar.addEventListener("click", (ev) => {
    const item = ev.target.closest(".la-sidebar-item");
    if (!item)
      return;
    const sectionId = item.getAttribute("data-section");
    if (!sectionId)
      return;
    state.stateSection = sectionId;
    renderSidebar();
    renderStateContent();
  });
  if (inline) {
    const disclosure = inline;
    on(hudMap, "click", () => quickButtons.get("map")?.click());
    for (const [id, button] of quickButtons)
      on(button, "click", () => {
        const current = !quickMode ? "full" : selectedView === "states" ? state.stateSection : selectedView;
        if (!disclosure.hidden && current === id) {
          disclosure.hidden = true;
          updateQuickIndicators();
          return;
        }
        state.settingsOpen = false;
        quickMode = id !== "full";
        if (id === "inv") {
          selectedView = "states";
          state.stateSection = "inv";
        } else if (id !== "full")
          selectedView = id;
        else if (selectedView === "health")
          selectedView = "map";
        disclosure.hidden = false;
        content.scrollTop = 0;
        renderAll();
      });
  }
  function selectSection(id) {
    const button = viewButtons.get(id);
    if (!button || button.hidden)
      return;
    state.settingsOpen = false;
    if (id === "map" || id === "ledger")
      selectedView = id;
    else {
      selectedView = "states";
      state.stateSection = id;
    }
    content.scrollTop = 0;
    renderAll();
  }
  for (const [id, button] of viewButtons)
    on(button, "click", () => selectSection(id));
  on(sectionPicker, "change", () => selectSection(sectionPicker.value));
  function selectFloor(floor) {
    const layer = currentLayer();
    if (state.scale !== "local" || !layer || !getFloors(layer).includes(floor))
      return;
    state.floor = floor;
    fitCamera(true);
    renderAll();
  }
  on(floorSelect, "change", () => {
    if (floorSelect.value)
      selectFloor(Number(floorSelect.value));
  });
  on(zoneSelect, "change", () => {
    const picked = zoneSelect.value || null;
    if (!picked || !availableLayers(state.scale).some((layer) => layer.id === picked))
      return;
    const activeId = state.atlas?.maps?.[state.scale]?.id ?? null;
    state.selectedLayerId[state.scale] = picked === activeId ? null : picked;
    const layer = currentLayer();
    state.floor = layer?.activeFloor ?? 0;
    state.selectedTileId = layer?.currentTileId ?? null;
    fitCamera(true);
    renderAll();
  });
  on(refreshBtn, "click", () => {
    state.error = null;
    requestInit();
  });
  on(analyzeBtn, "click", () => {
    if (!state.activeChatId || state.busy)
      return;
    state.error = null;
    state.busy = true;
    state.stream = { phase: "thinking", reasoning: "", outputChars: 0, outputTail: "" };
    state.thinkingOpen = true;
    state.statusMessage = "Requesting Atlas update…";
    send({ type: "analyze", chatId: state.activeChatId, mode: "update" });
    renderAll();
  });
  on(editInput, "input", () => {
    editBtn.disabled = editInput.disabled || !state.atlas?.analyzedMessageId || state.atlas.stale || !editInput.value.trim();
  });
  on(editForm, "submit", (ev) => {
    ev.preventDefault();
    if (editBtn.disabled || !state.activeChatId)
      return;
    state.busy = true;
    state.error = null;
    state.statusMessage = "Requesting Atlas edit…";
    state.stream = null;
    send({ type: "analyze", chatId: state.activeChatId, mode: "edit", instruction: editInput.value.trim() });
    renderAll();
  });
  const requestRebuild = (mode) => {
    const control = mode === "light" ? lightBtn : rebuildBtn;
    if (!state.activeChatId || state.busy || control.disabled)
      return;
    state.error = null;
    state.busy = true;
    state.stream = { phase: "thinking", reasoning: "", outputChars: 0, outputTail: "" };
    state.thinkingOpen = true;
    state.statusMessage = mode === "light" ? "Comparing recent context…" : "Requesting Full Rebuild…";
    send({ type: "analyze", chatId: state.activeChatId, mode });
    renderAll();
  };
  on(lightBtn, "click", () => requestRebuild("light"));
  on(rebuildBtn, "click", () => {
    if (!fullRebuild.open)
      return;
    fullRebuild.open = false;
    requestRebuild("rebuild");
  });
  on(cancelBtn, "click", () => {
    if (!state.activeChatId)
      return;
    send({ type: "cancel", chatId: state.activeChatId });
  });
  on(scaleSelect, "change", () => {
    const scale = scaleSelect.value;
    if (scale !== "local" && scale !== "region" && scale !== "world" || state.scale === scale)
      return;
    state.scale = scale;
    const layer = currentLayer();
    state.selectedTileId = layer?.currentTileId ?? null;
    state.floor = layer?.activeFloor ?? 0;
    fitCamera(true);
    renderAll();
  });
  on(pinsToggle, "click", () => {
    state.showPins = !state.showPins;
    renderAll();
  });
  on(roadsToggle, "click", () => {
    state.showRoads = !state.showRoads;
    renderAll();
  });
  on(labelsToggle, "click", () => {
    state.showLabels = !state.showLabels;
    renderAll();
  });
  on(zoomInBtn, "click", () => zoom(0.78));
  on(zoomOutBtn, "click", () => zoom(1.28));
  on(fitBtn, "click", () => fitCamera(true));
  let pointer = null;
  let dragging = false;
  let dragStartX = 0, dragStartY = 0, camStartX = 0, camStartY = 0;
  on(canvasWrap, "pointerdown", (ev) => {
    if (pointer !== null || ev.button !== 0 || ev.target?.closest("button, select, .la-hud-floors"))
      return;
    pointer = ev.pointerId;
    dragStartX = ev.clientX;
    dragStartY = ev.clientY;
    camStartX = state.camera.x;
    camStartY = state.camera.y;
  });
  on(canvasWrap, "pointermove", (ev) => {
    if (ev.pointerId !== pointer)
      return;
    if (!dragging) {
      if (Math.hypot(ev.clientX - dragStartX, ev.clientY - dragStartY) < 6)
        return;
      dragging = true;
      canvasWrap.classList.add("la-dragging");
      try {
        canvasWrap.setPointerCapture(ev.pointerId);
      } catch {}
    }
    const rect = canvasWrap.getBoundingClientRect();
    if (!rect.width || !rect.height)
      return;
    const scaleX = state.camera.w / rect.width;
    const scaleY = state.camera.h / rect.height;
    state.camera.x = camStartX - (ev.clientX - dragStartX) * scaleX;
    state.camera.y = camStartY - (ev.clientY - dragStartY) * scaleY;
    applyCamera();
  });
  const endDrag = (ev) => {
    if (ev.pointerId !== pointer)
      return;
    pointer = null;
    dragging = false;
    canvasWrap.classList.remove("la-dragging");
  };
  on(canvasWrap, "pointerup", endDrag);
  on(canvasWrap, "pointercancel", endDrag);
  on(canvasWrap, "lostpointercapture", endDrag);
  on(canvasWrap, "pointerleave", (ev) => {
    if (!dragging)
      endDrag(ev);
  });
  on(canvasWrap, "wheel", (ev) => {
    ev.preventDefault();
    zoom(ev.deltaY > 0 ? 1.14 : 0.88);
  });
  const unsubBackend = ctx.onBackendMessage((raw) => {
    if (state.destroyed || !raw || typeof raw !== "object")
      return;
    const msg = raw;
    if (msg.type === "init") {
      if (pendingRequestId && msg.requestId && msg.requestId !== pendingRequestId)
        return;
      if (msg.activeChatId !== state.activeChatId)
        return;
      pendingRequestId = null;
      state.activeChatId = msg.activeChatId;
      state.config = msg.config;
      state.connections = msg.connections;
      state.atlas = msg.state;
      if (msg.internalState !== undefined) {
        state.internalState = readInternalSnapshot(msg.internalState);
        state.internalInvalid = msg.internalState !== null && !state.internalState;
      }
      state.internalLoading = false;
      state.archives = msg.archives ?? { local: [], region: [], world: [] };
      reconcileSelectedLayers();
      state.busy = msg.busy;
      if (!msg.busy)
        state.stream = null;
      state.statusMessage = msg.statusMessage;
      state.error = msg.error;
      if (!messageMount && !msg.config.connectionId)
        state.settingsOpen = true;
      const layer = currentLayer();
      const validFloors = layer ? getFloors(layer) : [];
      if (!validFloors.includes(state.floor))
        state.floor = layer?.activeFloor ?? 0;
      if (!layer?.tiles.some((tile) => tile.id === state.selectedTileId))
        state.selectedTileId = layer?.currentTileId ?? null;
      fitCamera(false);
      renderAll();
      return;
    }
    if (msg.type === "stream") {
      if (!state.activeChatId || msg.chatId !== state.activeChatId)
        return;
      state.busy = true;
      state.stream = { phase: msg.phase, reasoning: msg.reasoning, outputChars: msg.outputChars, outputTail: msg.outputTail };
      renderAll();
      return;
    }
    if (msg.type === "status") {
      if (msg.chatId && msg.chatId !== state.activeChatId)
        return;
      if (msg.internalState !== undefined) {
        state.internalState = readInternalSnapshot(msg.internalState);
        state.internalInvalid = msg.internalState !== null && !state.internalState;
        state.internalLoading = false;
      }
      if (msg.status === "error")
        state.internalLoading = false;
      if (msg.config)
        state.config = msg.config;
      if (msg.archives)
        state.archives = msg.archives;
      if (msg.state !== undefined) {
        state.atlas = msg.state;
        reconcileSelectedLayers();
        const layer = currentLayer();
        if (!layer?.tiles.some((tile) => tile.id === state.selectedTileId))
          state.selectedTileId = layer?.currentTileId ?? null;
      }
      if (msg.archives && msg.state === undefined)
        reconcileSelectedLayers();
      state.busy = msg.status === "updating";
      state.statusMessage = msg.message;
      state.error = msg.status === "error" ? msg.message : null;
      if (msg.status === "ready") {
        if (msg.message.startsWith("Atlas edit saved"))
          editInput.value = "";
        tab?.setBadge(null);
        if (state.stream && !state.stream.reasoning)
          state.stream = null;
        else if (state.stream)
          state.thinkingOpen = false;
        fitCamera(false);
      } else if (msg.status === "updating") {
        tab?.setBadge("…");
      } else if (msg.status === "stale") {
        tab?.setBadge("!");
      } else if (msg.status === "idle" || msg.status === "error") {
        tab?.setBadge(null);
      }
      renderAll();
    }
  });
  const unsubChat = ctx.events.on("CHAT_SWITCHED", (payload) => {
    const nextId = payload && typeof payload === "object" && typeof payload.chatId === "string" ? payload.chatId : null;
    if (inline && state.activeChatId !== nextId) {
      inline.hidden = true;
      hudScene.open = false;
      quickMode = false;
      selectedView = "map";
      state.settingsOpen = false;
      detachMessagePanel();
    }
    if (state.activeChatId !== nextId) {
      state.expandedCards.clear();
      editInput.value = "";
    }
    state.activeChatId = nextId;
    state.atlas = null;
    state.internalState = null;
    state.internalLoading = !!nextId;
    state.internalInvalid = false;
    state.archives = { local: [], region: [], world: [] };
    state.selectedLayerId = { local: null, region: null, world: null };
    state.selectedTileId = null;
    state.busy = false;
    state.stream = null;
    thinkingBody.textContent = "";
    state.floor = 0;
    tab?.setBadge(null);
    state.error = null;
    state.statusMessage = nextId ? "Loading Atlas…" : "Open a chat to view its Atlas.";
    state.cameraScaleKey = "";
    renderAll();
    requestInit();
  });
  const unsubActivate = tab?.onActivate(() => {
    requestInit();
  });
  renderAll();
  requestInit();
  syncMessagePanel();
  return () => {
    state.destroyed = true;
    for (const off of cleanups)
      off();
    unsubActivate?.();
    unsubChat();
    unsubBackend();
    removeStyle();
    inline?.remove();
    tab?.destroy();
  };
}
export {
  setup
};
