(() => {
  const NONCE = "__CC_ANNOTATION_NONCE__";
  const THEME = __CC_ANNOTATION_THEME__;

  if (typeof window.__ccAnnotationTeardown === "function") {
    try { window.__ccAnnotationTeardown({ silent: true }); } catch {}
  }

  const MAX_HTML_CHARS = 4000;
  const MAX_STYLES_CHARS = 3000;
  const MAX_TARGETS = 24;
  const MAX_STROKES = 40;
  const MIN_MARQUEE = 8;
  const DEFAULT_STROKE_COLOR = "#3b82f6";
  const STROKE_COLORS = ["#3b82f6", "#ef4444", "#f59e0b", "#10b981", "#a855f7"];

  const STYLE_PROPERTIES = [
    { key: "font-family", label: "字体", group: "type", kind: "text", placeholder: "inherit" },
    { key: "font-size", label: "字号", group: "type", kind: "length", placeholder: "14px" },
    { key: "font-weight", label: "字重", group: "type", kind: "select", options: ["", "300", "400", "500", "600", "700", "800"] },
    { key: "line-height", label: "行高", group: "type", kind: "text", placeholder: "1.5" },
    { key: "color", label: "文字色", group: "type", kind: "color" },
    { key: "background-color", label: "背景色", group: "surface", kind: "color" },
    { key: "opacity", label: "不透明度", group: "surface", kind: "number", placeholder: "1" },
    { key: "border-radius", label: "圆角", group: "surface", kind: "length", placeholder: "8px" },
    { key: "border-width", label: "边框宽", group: "border", kind: "length", placeholder: "1px" },
    { key: "border-color", label: "边框色", group: "border", kind: "color" },
    { key: "width", label: "宽度", group: "box", kind: "length", placeholder: "auto" },
    { key: "height", label: "高度", group: "box", kind: "length", placeholder: "auto" },
    { key: "padding", label: "内边距", group: "spacing", kind: "text", placeholder: "8px 12px" },
    { key: "margin", label: "外边距", group: "spacing", kind: "text", placeholder: "0" },
    { key: "gap", label: "间距", group: "spacing", kind: "length", placeholder: "8px" },
  ];

  const COMPUTED_SUMMARY_KEYS = [
    "display", "position", "flex-direction", "justify-content", "align-items", "gap",
    "width", "height", "padding", "margin", "border-radius", "border",
    "color", "background-color", "font-family", "font-size", "font-weight", "line-height",
    "opacity", "box-shadow", "transform", "transition", "z-index",
  ];

  let nextId = 1;
  const uid = (prefix) => `${prefix}-${nextId++}`;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const round = (v) => Math.round(v * 10) / 10;

  function post(eventName, extra) {
    try {
      window.chrome?.webview?.postMessage({ ccPreview: eventName, nonce: NONCE, ...extra });
    } catch {}
  }

  function truncate(str, limit) {
    if (typeof str !== "string") return "";
    return str.length <= limit ? str : str.slice(0, Math.max(0, limit - 1)) + "…";
  }

  function isOverlayNode(node) {
    return node === host || (node && host.contains(node));
  }

  function elementAtPoint(x, y) {
    let root = document;
    let best = null;
    for (let depth = 0; depth < 12; depth++) {
      let list;
      try {
        list = typeof root.elementsFromPoint === "function"
          ? root.elementsFromPoint(x, y)
          : [root.elementFromPoint(x, y)].filter(Boolean);
      } catch {
        break;
      }
      const hit = list.find((el) => el && el.nodeType === 1 && !isOverlayNode(el));
      if (!hit || hit === best) break;
      best = hit;
      if (hit.shadowRoot && hit.shadowRoot !== root) {
        root = hit.shadowRoot;
      } else {
        break;
      }
    }
    if (!best || best === document.documentElement || best === document.body) return best;
    return best;
  }

  function visibleElementRect(el) {
    if (!el || !el.isConnected) return null;
    const raw = el.getBoundingClientRect();
    let left = raw.left;
    let top = raw.top;
    let right = raw.right;
    let bottom = raw.bottom;

    let cur = el.parentElement;
    while (cur && cur !== document.documentElement) {
      const style = getComputedStyle(cur);
      const ox = style.overflowX;
      const oy = style.overflowY;
      if (ox === "hidden" || ox === "clip" || ox === "scroll" || ox === "auto" ||
          oy === "hidden" || oy === "clip" || oy === "scroll" || oy === "auto") {
        const cr = cur.getBoundingClientRect();
        if (ox !== "visible") {
          left = Math.max(left, cr.left);
          right = Math.min(right, cr.right);
        }
        if (oy !== "visible") {
          top = Math.max(top, cr.top);
          bottom = Math.min(bottom, cr.bottom);
        }
      }
      cur = cur.parentElement;
    }

    left = clamp(left, 0, window.innerWidth);
    top = clamp(top, 0, window.innerHeight);
    right = clamp(right, 0, window.innerWidth);
    bottom = clamp(bottom, 0, window.innerHeight);
    const width = Math.max(0, right - left);
    const height = Math.max(0, bottom - top);
    if (width < 1 || height < 1) {
      if (raw.width >= 1 && raw.height >= 1) {
        return {
          x: clamp(raw.left, 0, window.innerWidth),
          y: clamp(raw.top, 0, window.innerHeight),
          width: clamp(raw.width, 0, window.innerWidth),
          height: clamp(raw.height, 0, window.innerHeight),
        };
      }
      return null;
    }
    return { x: round(left), y: round(top), width: round(width), height: round(height) };
  }

  function buildSelector(el) {
    if (!el || el.nodeType !== 1) return "";
    if (el.id) return "#" + CSS.escape(el.id);
    const testId = el.getAttribute?.("data-testid") || el.getAttribute?.("data-test-id");
    if (testId) return `[data-testid="${CSS.escape(testId)}"]`;

    const parts = [];
    let cur = el;
    for (let depth = 0; cur && cur.nodeType === 1 && depth < 7; depth++) {
      if (cur.id) {
        parts.unshift("#" + CSS.escape(cur.id));
        break;
      }
      const tag = cur.localName || cur.tagName.toLowerCase();
      let part = tag;
      const classes = typeof cur.className === "string"
        ? cur.className.trim().split(/\s+/).filter((c) => c && !/[:[\]()]/.test(c)).slice(0, 2)
        : [];
      if (classes.length) {
        part += "." + classes.map((c) => CSS.escape(c)).join(".");
      }
      const parent = cur.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter((s) => s.localName === cur.localName);
        if (siblings.length > 1) {
          const idx = Array.prototype.indexOf.call(parent.children, cur) + 1;
          part += `:nth-child(${idx})`;
        }
      }
      parts.unshift(part);
      cur = parent;
    }
    return parts.join(" > ").slice(0, 512);
  }

  function shortBadgeLabel(el) {
    const tag = (el.localName || el.tagName || "element").toLowerCase();
    if (el.id) return `${tag}#${el.id.slice(0, 24)}`;
    const classes = typeof el.className === "string"
      ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2)
      : [];
    if (classes.length) return `${tag}.${classes.join(".").slice(0, 32)}`;
    return tag;
  }

  function readReactInfo(el) {
    try {
      const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"));
      if (!key) return { componentName: null, source: null };
      let fiber = el[key];
      let componentName = null;
      let source = null;
      for (let i = 0; fiber && i < 40; i++, fiber = fiber.return) {
        if (!source && fiber._debugSource) {
          const s = fiber._debugSource;
          if (typeof s.fileName === "string" && s.fileName) {
            source = {
              fileName: s.fileName.slice(0, 512),
              lineNumber: Number.isInteger(s.lineNumber) ? s.lineNumber : null,
              columnNumber: Number.isInteger(s.columnNumber) ? s.columnNumber : null,
            };
          }
        }
        const type = fiber.type;
        if (!componentName && (typeof type === "function" || (typeof type === "object" && type !== null))) {
          const name = type.displayName || type.name || type.render?.displayName || type.render?.name || type.type?.displayName || type.type?.name;
          if (typeof name === "string" && name && /^[A-Z]/.test(name)) {
            componentName = name.slice(0, 120);
          }
        }
        if (componentName && source) break;
      }
      return { componentName, source };
    } catch {
      return { componentName: null, source: null };
    }
  }

  function captureElementContext(el) {
    const computed = getComputedStyle(el);
    const styleLines = [];
    for (const key of COMPUTED_SUMMARY_KEYS) {
      const val = computed.getPropertyValue(key)?.trim();
      if (val && val !== "none" && val !== "normal" && val !== "auto" && val !== "0px" && val !== "rgba(0, 0, 0, 0)") {
        styleLines.push(`${key}: ${val}`);
      }
    }
    const reactInfo = readReactInfo(el);
    let htmlPreview = "";
    try {
      const clone = el.cloneNode(true);
      if (clone.querySelectorAll) {
        for (const s of clone.querySelectorAll("script,style,noscript")) s.remove();
      }
      htmlPreview = truncate(clone.outerHTML || "", MAX_HTML_CHARS);
    } catch {
      htmlPreview = truncate(el.outerHTML || "", MAX_HTML_CHARS);
    }
    const textSnippet = truncate((el.innerText || el.textContent || "").replace(/\s+/g, " ").trim(), 180);
    const rect = visibleElementRect(el) || { x: 0, y: 0, width: 0, height: 0 };
    return {
      pageUrl: location.href.slice(0, 1024),
      pageTitle: (document.title || "").slice(0, 256),
      tagName: (el.localName || el.tagName || "div").toLowerCase(),
      selector: buildSelector(el),
      label: shortBadgeLabel(el),
      textSnippet,
      htmlPreview,
      componentName: reactInfo.componentName,
      source: reactInfo.source,
      styles: truncate(styleLines.join("; "), MAX_STYLES_CHARS),
      rect,
    };
  }

  function rgbToHex(raw) {
    if (!raw) return "#000000";
    const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(raw.trim());
    if (!m) return raw.startsWith("#") && (raw.length === 7 || raw.length === 4) ? raw : "#000000";
    const h = (n) => clamp(Number(n), 0, 255).toString(16).padStart(2, "0");
    return `#${h(m[1])}${h(m[2])}${h(m[3])}`;
  }

  function smoothPath(points) {
    if (!points.length) return "";
    if (points.length === 1) return `M ${points[0].x} ${points[0].y} L ${points[0].x + 0.1} ${points[0].y}`;
    let d = `M ${points[0].x} ${points[0].y}`;
    for (let i = 1; i < points.length - 1; i++) {
      const mx = round((points[i].x + points[i + 1].x) / 2);
      const my = round((points[i].y + points[i + 1].y) / 2);
      d += ` Q ${points[i].x} ${points[i].y} ${mx} ${my}`;
    }
    const last = points[points.length - 1];
    d += ` L ${last.x} ${last.y}`;
    return d;
  }

  // ---------- Shadow DOM Top-Layer Host ----------
  const host = document.createElement("div");
  host.setAttribute("data-cc-annotation-host", "true");
  host.style.cssText = "position:fixed;inset:0;z-index:2147483647;pointer-events:none;background:transparent;border:0;margin:0;padding:0;overflow:visible;";
  const supportsPopover = typeof host.showPopover === "function";
  if (supportsPopover) {
    host.setAttribute("popover", "manual");
  }
  const shadow = host.attachShadow({ mode: "closed" });

  const sheet = new CSSStyleSheet();
  const isDark = THEME.dark === true;
  const accent = THEME.accent || "#3b82f6";
  sheet.replaceSync(`
    :host {
      --bg: ${isDark ? "rgba(24, 25, 28, 0.94)" : "rgba(255, 255, 255, 0.95)"};
      --bg-solid: ${isDark ? "#18191c" : "#ffffff"};
      --bg-muted: ${isDark ? "rgba(255, 255, 255, 0.06)" : "rgba(0, 0, 0, 0.045)"};
      --bg-hover: ${isDark ? "rgba(255, 255, 255, 0.1)" : "rgba(0, 0, 0, 0.07)"};
      --fg: ${isDark ? "#f3f4f6" : "#18181b"};
      --fg-muted: ${isDark ? "#9ca3af" : "#6b7280"};
      --border: ${isDark ? "rgba(255, 255, 255, 0.12)" : "rgba(0, 0, 0, 0.1)"};
      --border-strong: ${isDark ? "rgba(255, 255, 255, 0.2)" : "rgba(0, 0, 0, 0.18)"};
      --accent: ${accent};
      --accent-soft: color-mix(in srgb, ${accent} 14%, transparent);
      --danger: #ef4444;
      --shadow: ${isDark ? "0 12px 32px rgba(0,0,0,0.52), 0 0 0 1px rgba(255,255,255,0.08)" : "0 10px 28px rgba(15,23,42,0.14), 0 0 0 1px rgba(15,23,42,0.06)"};
      font-family: "Microsoft YaHei UI", "Segoe UI", -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
      color: var(--fg);
      font-size: 12px;
      line-height: 1.4;
      box-sizing: border-box;
    }
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    .layer { position: fixed; inset: 0; pointer-events: none; overflow: hidden; }
    .surface { position: fixed; inset: 0; pointer-events: auto; cursor: crosshair; }
    .surface[data-tool="select"] { cursor: default; }
    .surface[data-tool="erase"] { cursor: not-allowed; }
    .svg-layer { position: fixed; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible; }
    .hover-box {
      position: fixed; pointer-events: none; border: 1.5px solid var(--accent);
      background: var(--accent-soft); border-radius: 3px; transition: none;
    }
    .hover-badge {
      position: fixed; pointer-events: none; padding: 2px 7px; border-radius: 5px;
      background: var(--accent); color: #fff; font-size: 11px; font-weight: 600;
      font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
      white-space: nowrap; max-width: 280px; overflow: hidden; text-overflow: ellipsis;
      box-shadow: 0 2px 8px rgba(0,0,0,0.22);
    }
    .sel-box {
      position: fixed; pointer-events: none; border: 2px solid var(--accent);
      background: color-mix(in srgb, var(--accent) 10%, transparent); border-radius: 3px;
    }
    .sel-box.active {
      box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 32%, transparent);
    }
    .sel-box.erase-hover {
      border-color: var(--danger); border-style: dashed;
      background: rgba(239, 68, 68, 0.14);
    }
    .sel-tag {
      position: absolute; top: -21px; left: -2px; display: inline-flex; align-items: center; gap: 4px;
      padding: 1px 6px; border-radius: 4px; background: var(--accent); color: #fff;
      font-size: 10.5px; font-weight: 600; white-space: nowrap; max-width: 240px;
      overflow: hidden; text-overflow: ellipsis;
      font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
      box-shadow: 0 2px 6px rgba(0,0,0,0.2);
    }
    .sel-tag .num {
      display: inline-grid; place-items: center; min-width: 14px; height: 14px;
      border-radius: 99px; background: rgba(255,255,255,0.24); font-size: 10px; padding: 0 3px;
    }
    .region-box {
      position: fixed; pointer-events: none; border: 2px dashed var(--accent);
      background: color-mix(in srgb, var(--accent) 9%, transparent); border-radius: 4px;
    }
    .region-box.erase-hover { border-color: var(--danger); background: rgba(239,68,68,0.14); }
    .marquee {
      position: fixed; pointer-events: none; border: 1.5px solid var(--accent);
      background: color-mix(in srgb, var(--accent) 14%, transparent); border-radius: 3px;
    }

    /* Floating T3-style top pill toolbar */
    .toolbar {
      position: fixed; top: 12px; left: 50%; transform: translateX(-50%);
      display: inline-flex; align-items: center; gap: 3px; padding: 4px 6px;
      border-radius: 999px; background: var(--bg); backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px); box-shadow: var(--shadow);
      pointer-events: auto; user-select: none; max-width: calc(100vw - 24px);
    }
    .tb-btn {
      display: inline-flex; align-items: center; gap: 5px; height: 28px; padding: 0 9px;
      border: 0; border-radius: 999px; background: transparent; color: var(--fg);
      font: inherit; font-weight: 500; cursor: pointer; white-space: nowrap;
      transition: background 120ms ease, color 120ms ease;
    }
    .tb-btn:hover { background: var(--bg-hover); }
    .tb-btn[aria-pressed="true"] { background: var(--accent); color: #fff; }
    .tb-btn svg { width: 14px; height: 14px; flex: none; }
    .tb-key {
      font-size: 10px; opacity: 0.65; font-family: ui-monospace, Consolas, monospace;
    }
    .tb-btn[aria-pressed="true"] .tb-key { opacity: 0.9; }
    .tb-sep { width: 1px; height: 16px; background: var(--border); margin: 0 3px; flex: none; }
    .tb-icon { width: 28px; padding: 0; justify-content: center; }
    .color-dots { display: inline-flex; align-items: center; gap: 4px; padding: 0 4px; }
    .color-dot {
      width: 14px; height: 14px; border-radius: 50%; border: 1.5px solid transparent;
      padding: 0; cursor: pointer; background: var(--dot);
    }
    .color-dot[aria-pressed="true"] { border-color: var(--fg); transform: scale(1.15); }

    /* Floating T3-style annotation editor card */
    .editor {
      position: fixed; width: 320px; max-width: calc(100vw - 16px);
      border-radius: 12px; background: var(--bg); backdrop-filter: blur(16px);
      -webkit-backdrop-filter: blur(16px); box-shadow: var(--shadow);
      pointer-events: auto; display: flex; flex-direction: column; overflow: hidden;
    }
    .editor.expanded { width: 356px; }
    .ed-head {
      display: flex; align-items: center; justify-content: space-between; gap: 6px;
      padding: 8px 10px 6px; border-bottom: 1px solid var(--border); cursor: grab; user-select: none;
    }
    .ed-head:active { cursor: grabbing; }
    .ed-title {
      display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 11.5px; font-weight: 600;
    }
    .ed-pill {
      display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: 6px;
      background: var(--accent-soft); color: var(--accent); font-family: ui-monospace, Consolas, monospace;
      font-size: 11px; max-width: 190px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .ed-head-actions { display: inline-flex; align-items: center; gap: 3px; flex: none; }
    .mini-btn {
      display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 8px;
      border: 1px solid var(--border); border-radius: 6px; background: transparent; color: var(--fg);
      font: inherit; font-size: 11px; cursor: pointer;
    }
    .mini-btn:hover { background: var(--bg-hover); }
    .mini-btn[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); }
    .ed-body { padding: 8px 10px; display: flex; flex-direction: column; gap: 8px; }
    .ed-targets {
      display: flex; flex-wrap: wrap; gap: 4px; max-height: 54px; overflow-y: auto;
    }
    .ed-chip {
      display: inline-flex; align-items: center; gap: 4px; padding: 2px 6px; border-radius: 5px;
      border: 1px solid var(--border); background: var(--bg-muted); color: var(--fg);
      font-size: 10.5px; font-family: ui-monospace, Consolas, monospace; cursor: pointer; max-width: 100%;
    }
    .ed-chip[data-active="true"] { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); }
    .ed-chip span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 150px; }
    .ed-chip button {
      border: 0; background: transparent; color: inherit; opacity: 0.65; cursor: pointer;
      padding: 0 1px; font-size: 12px; line-height: 1;
    }
    .ed-chip button:hover { opacity: 1; color: var(--danger); }
    .ed-note {
      width: 100%; min-height: 56px; max-height: 140px; resize: none; padding: 7px 9px;
      border-radius: 8px; border: 1px solid var(--border); background: var(--bg-muted);
      color: var(--fg); font: inherit; font-size: 12.5px; outline: none;
    }
    .ed-note:focus { border-color: var(--accent); background: var(--bg-solid); }
    .ed-note::placeholder { color: var(--fg-muted); }

    /* Expandable CSS Style Editor */
    .styles-panel {
      border-top: 1px solid var(--border); padding-top: 8px;
      max-height: 230px; overflow-y: auto; display: flex; flex-direction: column; gap: 6px;
    }
    .styles-bar {
      display: flex; align-items: center; justify-content: space-between; font-size: 11px; color: var(--fg-muted);
    }
    .styles-grid {
      display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px;
    }
    .st-field { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .st-field.wide { grid-column: 1 / -1; }
    .st-field label {
      display: flex; align-items: center; justify-content: space-between;
      font-size: 10.5px; color: var(--fg-muted);
    }
    .st-field.dirty label { color: var(--accent); font-weight: 600; }
    .st-row { display: flex; align-items: center; gap: 4px; }
    .st-input, .st-select {
      width: 100%; height: 24px; padding: 0 6px; border-radius: 5px;
      border: 1px solid var(--border); background: var(--bg-muted); color: var(--fg);
      font-family: ui-monospace, Consolas, monospace; font-size: 11px; outline: none; min-width: 0;
    }
    .st-input:focus, .st-select:focus { border-color: var(--accent); background: var(--bg-solid); }
    .st-color {
      width: 24px; height: 24px; padding: 1px; border-radius: 5px;
      border: 1px solid var(--border); background: transparent; cursor: pointer; flex: none;
    }
    .ed-foot {
      display: flex; align-items: center; justify-content: space-between; gap: 6px;
      padding: 7px 10px; border-top: 1px solid var(--border); background: var(--bg-muted);
    }
    .ed-hint { font-size: 10.5px; color: var(--fg-muted); }
    .ed-actions { display: inline-flex; align-items: center; gap: 6px; }
    .btn {
      height: 26px; padding: 0 10px; border-radius: 7px; border: 1px solid var(--border);
      background: var(--bg-solid); color: var(--fg); font: inherit; font-size: 11.5px; font-weight: 500;
      cursor: pointer; display: inline-flex; align-items: center; gap: 4px;
    }
    .btn:hover { background: var(--bg-hover); }
    .btn.primary { border-color: var(--accent); background: var(--accent); color: #fff; }
    .btn.primary:hover { filter: brightness(1.08); }
    .btn:disabled { opacity: 0.5; cursor: default; }

    .hint-toast {
      position: fixed; bottom: 14px; left: 50%; transform: translateX(-50%);
      padding: 5px 12px; border-radius: 999px; background: var(--bg); backdrop-filter: blur(12px);
      box-shadow: var(--shadow); color: var(--fg-muted); font-size: 11.5px; pointer-events: none;
      white-space: nowrap;
    }
  `);
  shadow.adoptedStyleSheets = [sheet];

  // ---------- State ----------
  let tool = "select"; // "select" | "region" | "draw" | "erase"
  let strokeColor = DEFAULT_STROKE_COLOR;
  let hoveredEl = null;
  let hoverEraseTarget = null;
  const targets = []; // { id, element, context, baseline: Map<prop, {value, priority, computed}>, edits: Map<prop, string> }
  const regions = []; // { id, rect }
  const strokes = []; // { id, color, width, points, bounds }
  let activeTargetId = null;
  let stylesExpanded = false;
  let editorMoved = false;
  let editorPos = null;
  let submitting = false;
  let dragState = null;

  // ---------- DOM Construction ----------
  const layer = document.createElement("div");
  layer.className = "layer";
  const surface = document.createElement("div");
  surface.className = "surface";
  surface.dataset.tool = tool;
  const marksLayer = document.createElement("div");
  marksLayer.className = "layer";
  const svgLayer = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svgLayer.setAttribute("class", "svg-layer");

  const hoverBox = document.createElement("div");
  hoverBox.className = "hover-box";
  hoverBox.hidden = true;
  const hoverBadge = document.createElement("div");
  hoverBadge.className = "hover-badge";
  hoverBadge.hidden = true;
  const marqueeBox = document.createElement("div");
  marqueeBox.className = "marquee";
  marqueeBox.hidden = true;

  const hintToast = document.createElement("div");
  hintToast.className = "hint-toast";
  hintToast.textContent = "点击页面元素开始批注 · Shift 多选 · V 选择 / R 框选 / D 画笔 / E 擦除 · Esc 退出";

  // Toolbar
  const toolbar = document.createElement("div");
  toolbar.className = "toolbar";
  toolbar.setAttribute("role", "toolbar");
  toolbar.setAttribute("aria-label", "网页批注工具栏");

  function svgIcon(pathD) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.5");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
    p.setAttribute("d", pathD);
    svg.append(p);
    return svg;
  }

  const toolButtons = new Map();
  const toolDefs = [
    ["select", "选择", "V", "M3 2.5l9 5.5-4.3 1.2L6.2 13.5 3 2.5z"],
    ["region", "框选", "R", "M3 5V3h2M11 3h2v2M13 11v2h-2M5 13H3v-2M6 6h4v4H6z"],
    ["draw", "画笔", "D", "M11.5 2.5l2 2-7.5 7.5-3 .8.8-3 7.7-7.3z"],
    ["erase", "擦除", "E", "M9.5 3.5l3.5 3.5-5.5 5.5H4L2.5 11l7-7.5zM7 12.5h6.5"],
  ];
  for (const [id, label, shortcut, iconPath] of toolDefs) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tb-btn";
    btn.setAttribute("aria-pressed", String(id === tool));
    btn.title = `${label} (${shortcut})`;
    const txt = document.createElement("span");
    txt.textContent = label;
    const key = document.createElement("span");
    key.className = "tb-key";
    key.textContent = shortcut;
    btn.append(svgIcon(iconPath), txt, key);
    btn.addEventListener("click", () => setTool(id));
    toolButtons.set(id, btn);
    toolbar.append(btn);
  }

  const colorSep = document.createElement("span");
  colorSep.className = "tb-sep";
  colorSep.hidden = true;
  const colorDots = document.createElement("div");
  colorDots.className = "color-dots";
  colorDots.hidden = true;
  const dotButtons = STROKE_COLORS.map((c) => {
    const dot = document.createElement("button");
    dot.type = "button";
    dot.className = "color-dot";
    dot.style.setProperty("--dot", c);
    dot.setAttribute("aria-pressed", String(c === strokeColor));
    dot.title = c;
    dot.addEventListener("click", () => {
      strokeColor = c;
      for (const b of dotButtons) b.setAttribute("aria-pressed", String(b === dot));
    });
    colorDots.append(dot);
    return dot;
  });

  const sep2 = document.createElement("span");
  sep2.className = "tb-sep";
  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "tb-btn";
  clearBtn.textContent = "清空";
  clearBtn.hidden = true;
  clearBtn.addEventListener("click", clearAll);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "tb-btn tb-icon";
  closeBtn.title = "退出批注 (Esc)";
  closeBtn.append(svgIcon("M4 4l8 8M12 4l-8 8"));
  closeBtn.addEventListener("click", () => teardown({ notifyCancel: true }));

  toolbar.append(colorSep, colorDots, sep2, clearBtn, closeBtn);

  // Floating Editor Card
  const editor = document.createElement("section");
  editor.className = "editor";
  editor.hidden = true;

  const edHead = document.createElement("div");
  edHead.className = "ed-head";
  const edTitle = document.createElement("div");
  edTitle.className = "ed-title";
  const edPill = document.createElement("span");
  edPill.className = "ed-pill";
  const edCount = document.createElement("span");
  edCount.style.color = "var(--fg-muted)";
  edTitle.append(edPill, edCount);

  const edHeadActions = document.createElement("div");
  edHeadActions.className = "ed-head-actions";
  const styleToggle = document.createElement("button");
  styleToggle.type = "button";
  styleToggle.className = "mini-btn";
  styleToggle.textContent = "样式";
  styleToggle.setAttribute("aria-pressed", "false");
  styleToggle.addEventListener("click", () => {
    stylesExpanded = !stylesExpanded;
    styleToggle.setAttribute("aria-pressed", String(stylesExpanded));
    editor.classList.toggle("expanded", stylesExpanded);
    stylesPanel.hidden = !stylesExpanded;
    if (stylesExpanded) renderStyleEditor();
    clampEditorToViewport();
  });
  edHeadActions.append(styleToggle);
  edHead.append(edTitle, edHeadActions);

  // Draggable editor header
  edHead.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.target.closest("button")) return;
    e.preventDefault();
    const r = editor.getBoundingClientRect();
    const ox = e.clientX - r.left;
    const oy = e.clientY - r.top;
    const onMove = (ev) => {
      editorMoved = true;
      editorPos = {
        x: clamp(ev.clientX - ox, 8, Math.max(8, window.innerWidth - editor.offsetWidth - 8)),
        y: clamp(ev.clientY - oy, 52, Math.max(52, window.innerHeight - editor.offsetHeight - 8)),
      };
      editor.style.left = editorPos.x + "px";
      editor.style.top = editorPos.y + "px";
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
    };
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
  });

  const edBody = document.createElement("div");
  edBody.className = "ed-body";
  const edTargets = document.createElement("div");
  edTargets.className = "ed-targets";
  const edNote = document.createElement("textarea");
  edNote.className = "ed-note";
  edNote.placeholder = "描述需要修改的内容…（Enter 添加到对话，Ctrl+Enter 直接发送）";
  edNote.rows = 2;
  edNote.addEventListener("input", () => {
    edNote.style.height = "auto";
    edNote.style.height = clamp(edNote.scrollHeight, 56, 140) + "px";
    syncSubmitState();
  });
  edNote.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      teardown({ notifyCancel: true });
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      commitAnnotation(e.ctrlKey || e.metaKey ? "send" : "attach");
    }
  });

  const stylesPanel = document.createElement("div");
  stylesPanel.className = "styles-panel";
  stylesPanel.hidden = true;

  edBody.append(edTargets, edNote, stylesPanel);

  const edFoot = document.createElement("div");
  edFoot.className = "ed-foot";
  const edHint = document.createElement("span");
  edHint.className = "ed-hint";
  edHint.textContent = "将附带标注截图";
  const edActions = document.createElement("div");
  edActions.className = "ed-actions";
  const attachBtn = document.createElement("button");
  attachBtn.type = "button";
  attachBtn.className = "btn";
  attachBtn.textContent = "添加到对话";
  attachBtn.addEventListener("click", () => commitAnnotation("attach"));
  const sendBtn = document.createElement("button");
  sendBtn.type = "button";
  sendBtn.className = "btn primary";
  sendBtn.textContent = "直接发送";
  sendBtn.addEventListener("click", () => commitAnnotation("send"));
  edActions.append(attachBtn, sendBtn);
  edFoot.append(edHint, edActions);

  editor.append(edHead, edBody, edFoot);

  layer.append(surface, marksLayer, svgLayer, hoverBox, hoverBadge, marqueeBox, toolbar, editor, hintToast);
  shadow.append(layer);
  (document.documentElement || document.body).append(host);
  if (supportsPopover) {
    try { host.showPopover(); } catch {}
  }

  // ---------- Style Baseline & Live Preview ----------
  function ensureBaseline(target, prop) {
    if (target.baseline.has(prop)) return target.baseline.get(prop);
    const el = target.element;
    const prevInline = el.style.getPropertyValue(prop);
    const prevPriority = el.style.getPropertyPriority(prop);
    const prevComputed = getComputedStyle(el).getPropertyValue(prop).trim();
    const record = { value: prevInline, priority: prevPriority, computed: prevComputed };
    target.baseline.set(prop, record);
    return record;
  }

  function applyStyleEdit(target, prop, value) {
    const base = ensureBaseline(target, prop);
    const trimmed = String(value ?? "").trim();
    if (!trimmed || trimmed === base.computed) {
      target.edits.delete(prop);
      if (base.value) target.element.style.setProperty(prop, base.value, base.priority);
      else target.element.style.removeProperty(prop);
    } else {
      target.edits.set(prop, trimmed);
      target.element.style.setProperty(prop, trimmed, "important");
    }
    renderMarks();
    syncEditorHeader();
    syncSubmitState();
  }

  function restoreTargetBaseline(target) {
    for (const [prop, base] of target.baseline) {
      try {
        if (base.value) target.element.style.setProperty(prop, base.value, base.priority);
        else target.element.style.removeProperty(prop);
      } catch {}
    }
    target.edits.clear();
  }

  function allStyleChanges() {
    const list = [];
    for (const t of targets) {
      for (const [prop, val] of t.edits) {
        const base = t.baseline.get(prop);
        list.push({
          targetId: t.id,
          selector: t.context.selector,
          property: prop,
          previousValue: base?.computed || base?.value || "",
          value: val,
        });
      }
    }
    return list;
  }

  // ---------- Rendering ----------
  function setTool(next) {
    tool = next;
    surface.dataset.tool = next;
    for (const [id, btn] of toolButtons) {
      btn.setAttribute("aria-pressed", String(id === next));
    }
    const drawing = next === "draw";
    colorSep.hidden = !drawing;
    colorDots.hidden = !drawing;
    hoveredEl = null;
    hoverEraseTarget = null;
    hoverBox.hidden = true;
    hoverBadge.hidden = true;
    renderMarks();
  }

  function hasAnnotations() {
    return targets.length > 0 || regions.length > 0 || strokes.length > 0;
  }

  function syncSubmitState() {
    const ready = hasAnnotations() && !submitting;
    attachBtn.disabled = !ready;
    sendBtn.disabled = !ready;
    clearBtn.hidden = !hasAnnotations();
    hintToast.hidden = hasAnnotations() || submitting;
  }

  function unionBounds() {
    const rects = [];
    for (const t of targets) {
      const r = visibleElementRect(t.element);
      if (r && r.width > 0 && r.height > 0) rects.push(r);
    }
    for (const reg of regions) {
      if (reg.rect.width > 0 && reg.rect.height > 0) rects.push(reg.rect);
    }
    for (const st of strokes) {
      if (st.bounds.width > 0 || st.bounds.height > 0) rects.push(st.bounds);
    }
    if (!rects.length) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const r of rects) {
      minX = Math.min(minX, r.x);
      minY = Math.min(minY, r.y);
      maxX = Math.max(maxX, r.x + r.width);
      maxY = Math.max(maxY, r.y + r.height);
    }
    return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
  }

  function renderMarks() {
    marksLayer.replaceChildren();
    let idx = 1;
    for (const t of targets) {
      const r = visibleElementRect(t.element);
      if (!r) continue;
      t.rect = r;
      const box = document.createElement("div");
      box.className = "sel-box"
        + (t.id === activeTargetId ? " active" : "")
        + (hoverEraseTarget?.id === t.id ? " erase-hover" : "");
      Object.assign(box.style, { left: r.x + "px", top: r.y + "px", width: r.width + "px", height: r.height + "px" });
      const tag = document.createElement("span");
      tag.className = "sel-tag";
      const num = document.createElement("span");
      num.className = "num";
      num.textContent = String(idx++);
      const txt = document.createElement("span");
      txt.textContent = t.context.label + (t.edits.size ? ` · ${t.edits.size}项样式` : "");
      tag.append(num, txt);
      if (r.y < 24) tag.style.top = "2px";
      box.append(tag);
      marksLayer.append(box);
    }

    for (const reg of regions) {
      const r = reg.rect;
      const box = document.createElement("div");
      box.className = "region-box" + (hoverEraseTarget?.id === reg.id ? " erase-hover" : "");
      Object.assign(box.style, { left: r.x + "px", top: r.y + "px", width: r.width + "px", height: r.height + "px" });
      const tag = document.createElement("span");
      tag.className = "sel-tag";
      tag.textContent = `区域 ${idx++}`;
      if (r.y < 24) tag.style.top = "2px";
      box.append(tag);
      marksLayer.append(box);
    }

    svgLayer.replaceChildren();
    for (const st of strokes) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", smoothPath(st.points));
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", hoverEraseTarget?.id === st.id ? "#ef4444" : st.color);
      path.setAttribute("stroke-width", String(st.width));
      path.setAttribute("stroke-linecap", "round");
      path.setAttribute("stroke-linejoin", "round");
      if (hoverEraseTarget?.id === st.id) path.setAttribute("stroke-dasharray", "4 4");
      svgLayer.append(path);
    }
  }

  function syncEditorHeader() {
    const active = targets.find((t) => t.id === activeTargetId) || targets[0] || null;
    if (active) {
      edPill.textContent = active.context.componentName
        ? `<${active.context.componentName}>`
        : active.context.label;
    } else if (regions.length) {
      edPill.textContent = `框选区域 (${regions.length})`;
    } else if (strokes.length) {
      edPill.textContent = `手绘批注 (${strokes.length})`;
    } else {
      edPill.textContent = "网页批注";
    }
    const parts = [];
    if (targets.length > 1) parts.push(`${targets.length} 个元素`);
    if (regions.length) parts.push(`${regions.length} 个区域`);
    if (strokes.length) parts.push(`${strokes.length} 笔涂鸦`);
    const sc = allStyleChanges().length;
    if (sc) parts.push(`${sc} 项样式`);
    edCount.textContent = parts.join(" · ");
    styleToggle.hidden = targets.length === 0;
    if (!targets.length && stylesExpanded) {
      stylesExpanded = false;
      styleToggle.setAttribute("aria-pressed", "false");
      editor.classList.remove("expanded");
      stylesPanel.hidden = true;
    }
  }

  function renderTargetChips() {
    edTargets.replaceChildren();
    const showChips = targets.length + regions.length > 1 || (targets.length === 1 && targets[0].edits.size > 0);
    edTargets.hidden = !showChips;
    if (!showChips) return;

    for (const t of targets) {
      const chip = document.createElement("div");
      chip.className = "ed-chip";
      chip.dataset.active = String(t.id === activeTargetId);
      const label = document.createElement("span");
      label.textContent = t.context.label + (t.edits.size ? ` (${t.edits.size})` : "");
      const del = document.createElement("button");
      del.type = "button";
      del.textContent = "×";
      del.title = "移除元素";
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        removeTarget(t.id);
      });
      chip.addEventListener("click", () => {
        activeTargetId = t.id;
        renderMarks();
        renderTargetChips();
        syncEditorHeader();
        if (stylesExpanded) renderStyleEditor();
      });
      chip.append(label, del);
      edTargets.append(chip);
    }

    for (let i = 0; i < regions.length; i++) {
      const reg = regions[i];
      const chip = document.createElement("div");
      chip.className = "ed-chip";
      const label = document.createElement("span");
      label.textContent = `区域 #${i + 1}`;
      const del = document.createElement("button");
      del.type = "button";
      del.textContent = "×";
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        removeRegion(reg.id);
      });
      chip.append(label, del);
      edTargets.append(chip);
    }
  }

  function renderStyleEditor() {
    stylesPanel.replaceChildren();
    const target = targets.find((t) => t.id === activeTargetId) || targets[0];
    if (!target) return;

    const bar = document.createElement("div");
    bar.className = "styles-bar";
    const info = document.createElement("span");
    info.textContent = `实时编辑：${target.context.label}`;
    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "mini-btn";
    resetBtn.textContent = "重置样式";
    resetBtn.disabled = target.edits.size === 0;
    resetBtn.addEventListener("click", () => {
      restoreTargetBaseline(target);
      renderMarks();
      syncEditorHeader();
      renderTargetChips();
      renderStyleEditor();
    });
    bar.append(info, resetBtn);

    const grid = document.createElement("div");
    grid.className = "styles-grid";
    const computed = getComputedStyle(target.element);

    for (const def of STYLE_PROPERTIES) {
      const field = document.createElement("div");
      field.className = "st-field" + (def.key === "font-family" || def.key === "padding" || def.key === "margin" ? " wide" : "");
      const edited = target.edits.has(def.key);
      if (edited) field.classList.add("dirty");

      const lbl = document.createElement("label");
      lbl.textContent = def.label;
      const currentVal = edited ? target.edits.get(def.key) : computed.getPropertyValue(def.key).trim();

      if (def.kind === "select") {
        const sel = document.createElement("select");
        sel.className = "st-select";
        for (const opt of def.options) {
          const o = document.createElement("option");
          o.value = opt;
          o.textContent = opt || `默认 (${currentVal || "400"})`;
          sel.append(o);
        }
        sel.value = def.options.includes(currentVal) ? currentVal : "";
        sel.addEventListener("change", () => {
          applyStyleEdit(target, def.key, sel.value);
          field.classList.toggle("dirty", target.edits.has(def.key));
          resetBtn.disabled = target.edits.size === 0;
        });
        field.append(lbl, sel);
      } else if (def.kind === "color") {
        const row = document.createElement("div");
        row.className = "st-row";
        const picker = document.createElement("input");
        picker.type = "color";
        picker.className = "st-color";
        picker.value = rgbToHex(currentVal);
        const text = document.createElement("input");
        text.type = "text";
        text.className = "st-input";
        text.value = currentVal;
        picker.addEventListener("input", () => {
          text.value = picker.value;
          applyStyleEdit(target, def.key, picker.value);
          field.classList.toggle("dirty", target.edits.has(def.key));
          resetBtn.disabled = target.edits.size === 0;
        });
        text.addEventListener("change", () => {
          applyStyleEdit(target, def.key, text.value);
          picker.value = rgbToHex(text.value);
          field.classList.toggle("dirty", target.edits.has(def.key));
          resetBtn.disabled = target.edits.size === 0;
        });
        row.append(picker, text);
        field.append(lbl, row);
      } else {
        const input = document.createElement("input");
        input.type = "text";
        input.className = "st-input";
        input.placeholder = def.placeholder || "";
        input.value = currentVal;
        input.addEventListener("input", () => {
          applyStyleEdit(target, def.key, input.value);
          field.classList.toggle("dirty", target.edits.has(def.key));
          resetBtn.disabled = target.edits.size === 0;
        });
        field.append(lbl, input);
      }
      grid.append(field);
    }

    stylesPanel.append(bar, grid);
  }

  function clampEditorToViewport() {
    if (editor.hidden) return;
    const w = editor.offsetWidth || 320;
    const h = editor.offsetHeight || 160;
    const curX = editorPos ? editorPos.x : parseFloat(editor.style.left) || 12;
    const curY = editorPos ? editorPos.y : parseFloat(editor.style.top) || 64;
    const x = clamp(curX, 8, Math.max(8, window.innerWidth - w - 8));
    const y = clamp(curY, 52, Math.max(52, window.innerHeight - h - 8));
    editor.style.left = x + "px";
    editor.style.top = y + "px";
  }

  function positionEditor(focusNote = false) {
    if (!hasAnnotations()) {
      editor.hidden = true;
      editorMoved = false;
      editorPos = null;
      return;
    }
    const wasHidden = editor.hidden;
    editor.hidden = false;
    syncEditorHeader();
    renderTargetChips();
    if (stylesExpanded) renderStyleEditor();

    if (!editorMoved) {
      const b = unionBounds();
      const w = editor.offsetWidth || 320;
      const h = editor.offsetHeight || 170;
      const margin = 12;
      let x = window.innerWidth - w - margin;
      let y = 60;
      if (b) {
        // Prefer below, then above, then right, then left
        if (b.y + b.height + h + margin <= window.innerHeight) {
          x = clamp(b.x, margin, window.innerWidth - w - margin);
          y = b.y + b.height + 10;
        } else if (b.y - h - 10 >= 54) {
          x = clamp(b.x, margin, window.innerWidth - w - margin);
          y = b.y - h - 10;
        } else if (b.x + b.width + w + margin <= window.innerWidth) {
          x = b.x + b.width + 10;
          y = clamp(b.y, 54, window.innerHeight - h - margin);
        } else {
          x = clamp(b.x - w - 10, margin, window.innerWidth - w - margin);
          y = clamp(b.y, 54, window.innerHeight - h - margin);
        }
      }
      editorPos = { x: round(x), y: round(y) };
      editor.style.left = editorPos.x + "px";
      editor.style.top = editorPos.y + "px";
    } else {
      clampEditorToViewport();
    }
    if (focusNote && wasHidden) {
      requestAnimationFrame(() => { try { edNote.focus(); } catch {} });
    }
  }

  // ---------- Mutation Helpers ----------
  function toggleElement(el, multi) {
    if (!el || el.nodeType !== 1 || isOverlayNode(el)) return;
    const existingIdx = targets.findIndex((t) => t.element === el);
    if (existingIdx >= 0) {
      if (multi || targets.length > 1) {
        removeTarget(targets[existingIdx].id);
      } else {
        activeTargetId = targets[existingIdx].id;
        positionEditor(true);
      }
      return;
    }
    if (!multi && targets.length === 1 && !regions.length && !strokes.length && targets[0].edits.size === 0 && !edNote.value.trim()) {
      restoreTargetBaseline(targets[0]);
      targets.length = 0;
    }
    if (targets.length >= MAX_TARGETS) return;
    const id = uid("el");
    const entry = {
      id,
      element: el,
      context: captureElementContext(el),
      rect: visibleElementRect(el),
      baseline: new Map(),
      edits: new Map(),
    };
    targets.push(entry);
    activeTargetId = id;
    renderMarks();
    syncSubmitState();
    positionEditor(true);
  }

  function removeTarget(id) {
    const idx = targets.findIndex((t) => t.id === id);
    if (idx < 0) return;
    restoreTargetBaseline(targets[idx]);
    targets.splice(idx, 1);
    if (activeTargetId === id) activeTargetId = targets[0]?.id || null;
    renderMarks();
    syncSubmitState();
    positionEditor(false);
  }

  function removeRegion(id) {
    const idx = regions.findIndex((r) => r.id === id);
    if (idx < 0) return;
    regions.splice(idx, 1);
    renderMarks();
    syncSubmitState();
    positionEditor(false);
  }

  function removeStroke(id) {
    const idx = strokes.findIndex((s) => s.id === id);
    if (idx < 0) return;
    strokes.splice(idx, 1);
    renderMarks();
    syncSubmitState();
    positionEditor(false);
  }

  function clearAll() {
    for (const t of targets) restoreTargetBaseline(t);
    targets.length = 0;
    regions.length = 0;
    strokes.length = 0;
    activeTargetId = null;
    hoverEraseTarget = null;
    edNote.value = "";
    renderMarks();
    syncSubmitState();
    positionEditor(false);
  }

  function hitTestErasable(x, y) {
    for (let i = targets.length - 1; i >= 0; i--) {
      const r = targets[i].rect || visibleElementRect(targets[i].element);
      if (r && x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height) {
        return { kind: "target", id: targets[i].id };
      }
    }
    for (let i = regions.length - 1; i >= 0; i--) {
      const r = regions[i].rect;
      if (x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height) {
        return { kind: "region", id: regions[i].id };
      }
    }
    for (let i = strokes.length - 1; i >= 0; i--) {
      const st = strokes[i];
      for (const p of st.points) {
        if (Math.hypot(p.x - x, p.y - y) <= 12) return { kind: "stroke", id: st.id };
      }
    }
    return null;
  }

  // ---------- Pointer & Keyboard Interactions ----------
  surface.addEventListener("pointermove", (e) => {
    if (submitting) return;
    if (dragState) {
      if (dragState.kind === "region") {
        const x = Math.min(dragState.startX, e.clientX);
        const y = Math.min(dragState.startY, e.clientY);
        const w = Math.abs(e.clientX - dragState.startX);
        const h = Math.abs(e.clientY - dragState.startY);
        marqueeBox.hidden = false;
        Object.assign(marqueeBox.style, { left: x + "px", top: y + "px", width: w + "px", height: h + "px" });
      } else if (dragState.kind === "draw") {
        const pt = { x: round(e.clientX), y: round(e.clientY) };
        const pts = dragState.stroke.points;
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 2.5) {
          pts.push(pt);
          const b = dragState.stroke.bounds;
          const minX = Math.min(b.x, pt.x - 4);
          const minY = Math.min(b.y, pt.y - 4);
          const maxX = Math.max(b.x + b.width, pt.x + 4);
          const maxY = Math.max(b.y + b.height, pt.y + 4);
          dragState.stroke.bounds = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
          renderMarks();
        }
      }
      return;
    }

    if (tool === "select") {
      surface.style.pointerEvents = "none";
      const el = elementAtPoint(e.clientX, e.clientY);
      surface.style.pointerEvents = "auto";
      hoveredEl = el;
      const r = el ? visibleElementRect(el) : null;
      if (r && r.width > 0 && r.height > 0) {
        hoverBox.hidden = false;
        Object.assign(hoverBox.style, { left: r.x + "px", top: r.y + "px", width: r.width + "px", height: r.height + "px" });
        hoverBadge.hidden = false;
        hoverBadge.textContent = `${shortBadgeLabel(el)}  ${Math.round(r.width)}×${Math.round(r.height)}`;
        const bx = clamp(r.x, 6, Math.max(6, window.innerWidth - 220));
        const by = r.y >= 26 ? r.y - 24 : Math.min(window.innerHeight - 24, r.y + r.height + 4);
        Object.assign(hoverBadge.style, { left: bx + "px", top: by + "px" });
      } else {
        hoverBox.hidden = true;
        hoverBadge.hidden = true;
      }
    } else if (tool === "erase") {
      const hit = hitTestErasable(e.clientX, e.clientY);
      if (hit?.id !== hoverEraseTarget?.id) {
        hoverEraseTarget = hit;
        renderMarks();
      }
    }
  });

  surface.addEventListener("pointerdown", (e) => {
    if (!e.isTrusted || e.button !== 0 || submitting) return;
    e.preventDefault();
    e.stopPropagation();

    if (tool === "select") {
      surface.style.pointerEvents = "none";
      const el = elementAtPoint(e.clientX, e.clientY);
      surface.style.pointerEvents = "auto";
      if (el) toggleElement(el, e.shiftKey || targets.length > 0 && (e.ctrlKey || e.metaKey));
      return;
    }
    if (tool === "erase") {
      const hit = hitTestErasable(e.clientX, e.clientY);
      if (hit) {
        hoverEraseTarget = null;
        if (hit.kind === "target") removeTarget(hit.id);
        else if (hit.kind === "region") removeRegion(hit.id);
        else if (hit.kind === "stroke") removeStroke(hit.id);
      }
      return;
    }
    if (tool === "region") {
      dragState = { kind: "region", startX: e.clientX, startY: e.clientY };
      surface.setPointerCapture?.(e.pointerId);
      return;
    }
    if (tool === "draw") {
      if (strokes.length >= MAX_STROKES) return;
      const pt = { x: round(e.clientX), y: round(e.clientY) };
      const stroke = {
        id: uid("stroke"),
        color: strokeColor,
        width: 3,
        points: [pt],
        bounds: { x: pt.x - 4, y: pt.y - 4, width: 8, height: 8 },
      };
      strokes.push(stroke);
      dragState = { kind: "draw", stroke };
      surface.setPointerCapture?.(e.pointerId);
      renderMarks();
    }
  });

  surface.addEventListener("pointerup", (e) => {
    if (!dragState) return;
    const active = dragState;
    dragState = null;
    marqueeBox.hidden = true;
    try { surface.releasePointerCapture?.(e.pointerId); } catch {}

    if (active.kind === "region") {
      const x = round(Math.min(active.startX, e.clientX));
      const y = round(Math.min(active.startY, e.clientY));
      const width = round(Math.abs(e.clientX - active.startX));
      const height = round(Math.abs(e.clientY - active.startY));
      if (width >= MIN_MARQUEE && height >= MIN_MARQUEE) {
        regions.push({ id: uid("region"), rect: { x, y, width, height } });
        renderMarks();
        syncSubmitState();
        positionEditor(true);
      }
    } else if (active.kind === "draw") {
      renderMarks();
      syncSubmitState();
      positionEditor(false);
    }
  });

  function onKeyDown(e) {
    if (submitting) return;
    const inInput = shadow.activeElement && (shadow.activeElement.tagName === "TEXTAREA" || shadow.activeElement.tagName === "INPUT" || shadow.activeElement.tagName === "SELECT");
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      teardown({ notifyCancel: true });
      return;
    }
    if (inInput || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === "v") { e.preventDefault(); setTool("select"); }
    else if (k === "r") { e.preventDefault(); setTool("region"); }
    else if (k === "d") { e.preventDefault(); setTool("draw"); }
    else if (k === "e") { e.preventDefault(); setTool("erase"); }
  }

  function onViewportChange() {
    if (submitting) return;
    renderMarks();
    clampEditorToViewport();
  }

  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("scroll", onViewportChange, true);
  window.addEventListener("resize", onViewportChange, true);

  // ---------- Commit & Teardown ----------
  function commitAnnotation(submitMode) {
    if (submitting || !hasAnnotations()) return;
    submitting = true;
    syncSubmitState();

    // Hide interactive chrome (toolbar, editor, hover, toast) while keeping marks/strokes visible for capture!
    toolbar.hidden = true;
    editor.hidden = true;
    hoverBox.hidden = true;
    hoverBadge.hidden = true;
    hintToast.hidden = true;
    hoverEraseTarget = null;
    renderMarks();

    const bounds = unionBounds();
    const pad = 28;
    const cropRect = bounds ? {
      x: clamp(Math.floor(bounds.x - pad), 0, window.innerWidth),
      y: clamp(Math.floor(bounds.y - pad), 0, window.innerHeight),
      width: clamp(Math.ceil(bounds.width + pad * 2), 1, window.innerWidth),
      height: clamp(Math.ceil(bounds.height + pad * 2), 1, window.innerHeight),
    } : { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
    // Clamp right/bottom edge
    cropRect.width = Math.max(1, Math.min(cropRect.width, window.innerWidth - cropRect.x));
    cropRect.height = Math.max(1, Math.min(cropRect.height, window.innerHeight - cropRect.y));

    const payload = {
      id: uid("ann") + "-" + Date.now().toString(36),
      pageUrl: location.href.slice(0, 1024),
      pageTitle: (document.title || "").slice(0, 256),
      comment: edNote.value.trim().slice(0, 4000),
      elements: targets.map((t) => ({
        id: t.id,
        rect: t.rect || visibleElementRect(t.element) || { x: 0, y: 0, width: 0, height: 0 },
        element: {
          ...t.context,
          rect: t.rect || t.context.rect,
        },
      })),
      regions: regions.map((r) => ({ id: r.id, rect: r.rect })),
      strokes: strokes.map((s) => ({ id: s.id, color: s.color, bounds: s.bounds, pointCount: s.points.length })),
      styleChanges: allStyleChanges(),
      viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio || 1 },
      createdAt: new Date().toISOString(),
    };

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        post("annotationCommit", {
          submitMode: submitMode === "send" ? "send" : "attach",
          cropRect,
          viewport: payload.viewport,
          payload,
        });
      });
    });
  }

  function teardown({ notifyCancel = false, silent = false } = {}) {
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("scroll", onViewportChange, true);
    window.removeEventListener("resize", onViewportChange, true);
    for (const t of targets) restoreTargetBaseline(t);
    targets.length = 0;
    regions.length = 0;
    strokes.length = 0;
    if (supportsPopover) {
      try { host.hidePopover(); } catch {}
    }
    host.remove();
    delete window.__ccAnnotationTeardown;
    delete window.__ccAnnotationFinish;
    if (notifyCancel && !silent) post("annotationCancel", {});
  }

  window.__ccAnnotationTeardown = teardown;
  window.__ccAnnotationFinish = () => teardown({ silent: true });
  return true;
})();
