// A fixed orthographic view of the same spheres, edges and labels when WebGL is unavailable.
(function () {
  const NS = "http://www.w3.org/2000/svg";
  const az = 0.59, el = 0.39;
  function project({ x, y, z }) {
    const depth = x * Math.sin(az) + y * Math.cos(az);
    return { x: x * Math.cos(az) - y * Math.sin(az),
      y: depth * Math.sin(el) - z * Math.cos(el), z: depth * Math.cos(el) + z * Math.sin(el) };
  }
  function element(name, attributes) {
    const node = document.createElementNS(NS, name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  }

  class CrystalProjection {
    constructor(container) {
      this.svg = element("svg", { width: "100%", height: "100%", preserveAspectRatio: "xMidYMid meet" });
      container.replaceChildren(this.svg);
      this.clear();
    }
    clear() {
      this.items = [];
      this.bounds = [Infinity, Infinity, -Infinity, -Infinity];
    }
    include(p, r) {
      const b = this.bounds;
      b[0] = Math.min(b[0], p.x - r); b[1] = Math.min(b[1], p.y - r);
      b[2] = Math.max(b[2], p.x + r); b[3] = Math.max(b[3], p.y + r);
    }
    addSphere({ center, radius, color, opacity = 1, clickable, callback }) {
      const p = project(center);
      this.include(p, radius);
      const node = element("circle", { cx: p.x, cy: p.y, r: radius, fill: color, opacity,
        stroke: "#293b3a", "stroke-width": 0.007, "pointer-events": clickable ? "all" : "none" });
      if (clickable) {
        node.setAttribute("tabindex", "0");
        node.setAttribute("role", "button");
        node.setAttribute("aria-label", `间隙位置 ${[center.x, center.y, center.z].map(v => +v.toFixed(3)).join(", ")}`);
        node.addEventListener("click", callback);
        node.addEventListener("keydown", e => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); callback(); }
        });
      }
      this.items.push({ depth: p.z, node });
    }
    addCylinder({ start, end, radius, color }) {
      const a = project(start), b = project(end);
      this.include(a, radius); this.include(b, radius);
      this.items.push({ depth: (a.z + b.z) / 2, node: element("line", {
        x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: color, "stroke-width": 2 * radius,
        "stroke-linecap": "round", "pointer-events": "none"
      }) });
    }
    addLabel(text, { position, backgroundColor }) {
      const p = project(position);
      this.include(p, 0.10);
      const node = element("text", { x: p.x, y: p.y, fill: "white", stroke: backgroundColor,
        "paint-order": "stroke", "stroke-width": 0.04, "text-anchor": "middle",
        "font-size": 0.09, "font-weight": "bold", "pointer-events": "none" });
      node.textContent = text;
      this.items.push({ depth: Infinity, node });
    }
    render() {
      this.svg.replaceChildren(...this.items.sort((a, b) => a.depth - b.depth).map(item => item.node));
      if (!this.items.length) return;
      const [x, y, right, bottom] = this.bounds, w = right - x, h = bottom - y;
      const pad = Math.max(w, h) * 0.18;
      this.svg.setAttribute("viewBox", [x - pad, y - pad, w + 2 * pad, h + 2 * pad].join(" "));
    }
  }
  window.CrystalProjection = CrystalProjection;
})();
