/*
 * 3Dmol.js 渲染层。
 * 负责坐标转换、晶胞线框、元素图例、模型样式和移动端三指平移。
 */
(function () {
  const COLORS = {
    P: "#e6eef1",
    N: "#f0b44c",
    E: "#53c5d0",
    H: "#f7f7f2",
    X: "#8fa3ad",
    M: "#d7b66f",
    S: "#d95d50",
    I: "#53c5d0",
    Na: "#4f83d1",
    Cl: "#62b36f",
    Cs: "#9b72cf",
    Ca: "#f0b44c",
    F: "#64c6c0",
    A: "#d49b38",
    B: "#7865d6",
    O: "#d95d50",
    Zn: "#4f9ac8",
    Su: "#e5c34f",
    Ti: "#7180d8",
    Mg: "#e7a44c",
    Al: "#9b87d5",
    C: "#59636d",
    TET: "#00d9ff",
    OCT: "#ff3d71"
  };

  const RADII = {
    P: 0.105,
    N: 0.26,
    E: 0.055,
    H: 0.09,
    X: 0.22,
    M: 0.15,
    S: 0.14,
    I: 0.075,
    Na: 0.12,
    Cl: 0.17,
    Cs: 0.18,
    Ca: 0.16,
    F: 0.1,
    A: 0.15,
    B: 0.13,
    O: 0.105,
    Zn: 0.13,
    Su: 0.165,
    Ti: 0.13,
    Mg: 0.145,
    Al: 0.12,
    C: 0.12,
    TET: 0.07,
    OCT: 0.082
  };

  const INTERSTITIAL_CAGE_COLORS = {
    tetra: "#a99bff",
    octa: "#54d6a0"
  };

  const ELEMENT_NAMES = {
    P: "点阵点",
    N: "原子核",
    E: "电子",
    H: "H",
    X: "分子 / 原子团",
    M: "金属原子",
    S: "置换溶质原子",
    I: "间隙溶质原子",
    Na: "Na+",
    Cl: "Cl-",
    Cs: "Cs+",
    Ca: "Ca2+",
    F: "F-",
    A: "A 位离子",
    B: "B 位离子",
    O: "O2-",
    Zn: "Zn2+",
    Su: "S2-",
    Ti: "Ti4+",
    Mg: "Mg2+",
    Al: "Al3+",
    C: "C / Si / Ge",
    TET: "四面体间隙原子",
    OCT: "八面体间隙原子"
  };

  const EDGE_LABEL_BG = "rgba(41,111,126,0.88)";
  const ANGLE_LABEL_BG = "rgba(121,77,17,0.9)";
  const USE_IPAD_WEBGL_COMPATIBILITY = isIPadOS();

  // 3Dmol 2.5.5 directly references OffscreenCanvas during viewer creation.
  // Older iPadOS releases do not define it, while newer Safari builds may not
  // provide the bitmap renderer used by 3Dmol. Use the regular canvas path.
  if (USE_IPAD_WEBGL_COMPATIBILITY || typeof window.OffscreenCanvas === "undefined") {
    try {
      Object.defineProperty(window, "OffscreenCanvas", {
        configurable: true,
        writable: true,
        value: null
      });
    } catch (error) {
      console.warn("Unable to disable OffscreenCanvas compatibility path", error);
      window.OffscreenCanvas = null;
    }
  }

  class CrystalRenderer {
    constructor(containerId, statusElement, legendElement) {
      this.container = document.getElementById(containerId);
      this.statusElement = statusElement;
      this.legendElement = legendElement;
      this.viewer = null;
      this.currentAtoms = [];
      this.currentCrystal = null;
      this.interstitialSelectionHandler = null;
      this.options = {
        showUnitCell: true,
        showLabels: true,
        modelStyle: "stick",
        supercell: 1,
        showTetraSites: false,
        showOctaSites: false,
        selectedInterstitialKey: ""
      };
    }

    init() {
      try {
        this.viewer = window.$3Dmol.createViewer(this.container, {
          backgroundColor: "#132a2e",
          antialias: !USE_IPAD_WEBGL_COMPATIBILITY
        });
        if (!USE_IPAD_WEBGL_COMPATIBILITY) {
          this.viewer.setViewStyle({ style: "outline", color: "#0b1719", width: 0.035 });
        }
      } catch (error) {
        console.warn("3D unavailable; using the projected crystal geometry.", error);
        this.viewer = null;
        this.projection = new window.CrystalProjection(this.container);
        this.container.dataset.renderMode = "projection";
        this.container.setAttribute("role", "group");
        this.container.setAttribute("aria-label", "晶体结构二维投影");
        return false;
      }
      this.container.dataset.renderMode = USE_IPAD_WEBGL_COMPATIBILITY ? "ipad-compatibility" : "standard";
      this.bindWebGLRecovery();
      this.bindTouchGestures();
      this.setStatus("拖动旋转，捏合缩放。");
      return true;
    }

    setInterstitialSelectionHandler(handler) {
      this.interstitialSelectionHandler = handler;
    }

    get drawing() {
      return this.viewer || this.projection;
    }

    render(crystal, nextOptions = {}, refit = true) {
      if (!this.drawing) return;

      this.currentCrystal = crystal;
      this.options = { ...this.options, ...nextOptions };
      this.drawing.clear();
      const effectiveSupercell = crystal.kind === "concept" ? 1 : this.options.supercell;
      this.currentAtoms = this.buildAtoms(crystal, effectiveSupercell);

      this.addAtoms();
      const showAtomicBonds = ![
        "fcc", "bcc", "hcp",
        "substitutional-solid-solution", "interstitial-solid-solution"
      ].includes(crystal.id);
      if (showAtomicBonds && this.options.modelStyle === "stick" && crystal.bondDistance > 0) {
        this.addBonds(crystal);
      }
      if (this.options.showUnitCell && crystal.lattice) {
        this.addUnitCells(crystal, effectiveSupercell);
      }
      this.addInterstitialSites(crystal, effectiveSupercell);
      if (this.options.showLabels && crystal.kind === "bravais" && effectiveSupercell === 1) {
        this.addLatticeAnnotations(crystal);
      }

      this.updateLegend();
      if (this.viewer && refit) this.fitView();
      this.drawing.render();

      const cellText = crystal.lattice?.type === "hex-prism"
        ? (this.options.supercell === 1 ? "六棱柱示意 · 含 3 个原胞" : "2×2×2 六棱柱 · 含 24 个原胞")
        : (crystal.kind === "concept" ? "概念示意" : (this.options.supercell === 1 ? "1 个晶胞" : "2×2×2 晶胞"));
      const hasSelectedSite = Boolean(this.options.selectedInterstitialKey);
      const siteName = crystal.interstitialSites && this.options.showTetraSites
        ? "四面体间隙"
        : (crystal.interstitialSites && this.options.showOctaSites ? "八面体间隙" : "");
      const selectedText = siteName && hasSelectedSite ? " · 已选中" : "";
      const actionText = siteName ? (hasSelectedSite ? "再次点按恢复" : "点按小球查看") : "";
      const projectionNote = this.projection ? "二维投影（3D 不可用） · " : "";
      this.setStatus(`${projectionNote}${crystal.chineseName} · ${cellText}${siteName ? ` · ${siteName}` : ""}${selectedText}`, actionText);
    }

    updateOptions(nextOptions) {
      if (!this.currentCrystal) return;
      this.render(this.currentCrystal, nextOptions);
    }

    resize() {
      if (!this.viewer) return;
      this.viewer.resize();
      if (this.currentCrystal && (this.fitWidth !== this.container.clientWidth || this.fitHeight !== this.container.clientHeight
        || this.fitSupercell !== this.options.supercell)) {
        this.fitView();
      }
      this.viewer.render();
    }

    fitView() {
      this.fitWidth = this.container.clientWidth;
      this.fitHeight = this.container.clientHeight;
      this.fitSupercell = this.options.supercell;
      const widthFactor = Math.min(1, (this.fitWidth || 1) / (this.fitHeight || 1));
      const factor = this.currentCrystal.interstitialSites
        ? metalCrystalZoom(this.currentCrystal, this.options)
        : teachingStructureZoom(this.currentCrystal, this.options.supercell);
      this.viewer.zoomTo();
      this.viewer.zoom(factor * widthFactor);
    }

    resetView() {
      if (!this.viewer || !this.currentCrystal) return;
      this.fitView();
      this.viewer.setView([...this.viewer.getView().slice(0, 4), 0, 0, 0, 1]);
      if (this.currentCrystal?.lattice?.type === "hex-prism") {
        this.viewer.rotate(-65, { x: 1, y: 0, z: 0 });
        this.viewer.rotate(-15, { x: 0, y: 1, z: 0 });
        this.viewer.render();
        return;
      }
      const bccOctaView = this.currentCrystal?.id === "bcc" && this.options.showOctaSites;
      this.viewer.rotate(bccOctaView ? 48 : 18, { x: 1, y: 0, z: 0 });
      this.viewer.rotate(bccOctaView ? -18 : -28, { x: 0, y: 1, z: 0 });
      this.viewer.render();
    }

    buildAtoms(crystal, supercell) {
      if (crystal.lattice?.type === "hex-prism") {
        return buildSimpleHexagonalAtoms(crystal.lattice, supercell);
      }
      if (crystal.lattice?.type === "hex-primitive") {
        return buildHexPrimitiveAtoms(crystal.lattice, supercell);
      }
      if (crystal.lattice?.type === "hcp-honeycomb") {
        return buildHcpHoneycombAtoms(crystal.lattice, supercell);
      }
      if (crystal.lattice?.type === "wurtzite-honeycomb") {
        return buildWurtziteHoneycombAtoms(crystal.lattice, supercell);
      }

      const atoms = [];
      const seen = new Set();
      const transform = getLatticeTransform(crystal.lattice || {});

      for (let i = 0; i < supercell; i += 1) {
        for (let j = 0; j < supercell; j += 1) {
          for (let k = 0; k < supercell; k += 1) {
            crystal.atoms.forEach((atom) => {
              const cart = atom.coord === "cart"
                ? offsetCartesian(atom, crystal.lattice, i, j, k)
                : transform(atom.x + i, atom.y + j, atom.z + k);

              const key = pointKey(cart);
              if (seen.has(key)) return;
              seen.add(key);

              atoms.push({
                ...atom,
                elem: crystal.elementAt ? crystal.elementAt(atom.x + i, atom.y + j, atom.z + k) : atom.elem,
                cell: [i, j, k],
                x: cart.x,
                y: cart.y,
                z: cart.z
              });
            });
          }
        }
      }
      return atoms;
    }

    addAtoms() {
      const exposingSites = this.currentCrystal?.interstitialSites && this.options.modelStyle === "spacefill"
        && (this.options.showTetraSites || this.options.showOctaSites);
      this.currentAtoms.forEach((atom) => {
        const base = RADII[atom.elem] || 0.13;
        const radius = this.options.modelStyle === "spacefill"
          ? (atom.elem === "M" && this.currentCrystal.interstitialSites ? contactRadius(this.currentCrystal) : base * 1.58)
          : base;
        this.drawing.addSphere({
          center: { x: atom.x, y: atom.y, z: atom.z },
          radius,
          color: COLORS[atom.elem] || COLORS.P,
          opacity: exposingSites && atom.elem === "M" ? 0.38 : 1
        });
      });
    }

    addInterstitialSites(crystal, supercell) {
      if (!crystal.interstitialSites) return;

      const siteType = this.options.showTetraSites ? "tetra" : (this.options.showOctaSites ? "octa" : "");
      if (!siteType) return;

      const candidates = buildInterstitialAtoms(crystal, siteType, supercell);
      const detail = crystal.interstitialDetails?.[siteType];
      const color = COLORS[siteType === "tetra" ? "TET" : "OCT"];
      const cageColor = INTERSTITIAL_CAGE_COLORS[siteType];
      const spacefill = this.options.modelStyle === "spacefill";
      const metalRadius = spacefill ? contactRadius(crystal) : RADII.M;
      const gapRadius = metalRadius * detail.ratioValue;
      const radius = spacefill ? gapRadius : Math.max(gapRadius, 0.045);
      const selectedSite = candidates.find((site) => pointKey(site) === this.options.selectedInterstitialKey);

      if (this.options.selectedInterstitialKey && !selectedSite) {
        this.options.selectedInterstitialKey = "";
      }

      candidates.forEach((site) => {
        const isSelected = selectedSite && samePoint(site, selectedSite);
        this.drawing.addSphere({
          center: pointFrom(site),
          radius: isSelected && !spacefill ? radius * 1.12 : radius,
          color,
          opacity: isSelected ? 1 : 0.9,
          clickable: true,
          callback: () => this.selectInterstitialSite(siteType, site)
        });
      });

      if (!selectedSite) return;

      const neighbors = representativeNeighborAtoms(crystal, siteType, selectedSite);

      neighbors.forEach((atom) => {
        const isExistingAtom = this.currentAtoms.some((current) => current.elem === "M" && samePoint(current, atom));
        if (!isExistingAtom) {
          this.drawing.addSphere({ center: pointFrom(atom), radius: metalRadius, color: COLORS.M, opacity: spacefill ? 0.38 : 1 });
        }
        drawGuide(this.drawing, pointFrom(selectedSite), pointFrom(atom), cageColor, 0.012);
      });
      drawCageEdges(this.drawing, neighbors, cageColor, 0.014, crystal.id === "bcc" ? selectedSite : null);

      if (!spacefill) this.drawing.addSphere({ center: pointFrom(selectedSite), radius: radius * 1.62, color, opacity: 0.2 });
      if (this.options.showLabels) {
        this.drawing.addLabel("间隙原子 r", {
          position: { x: selectedSite.x + 0.16, y: selectedSite.y + 0.14, z: selectedSite.z + 0.14 },
          fontColor: "#ffffff",
          backgroundColor: siteType === "tetra" ? "rgba(0,113,143,0.94)" : "rgba(176,27,70,0.94)",
          fontSize: 11,
          inFront: true
        });
      }
    }

    selectInterstitialSite(siteType, site) {
      if (!this.currentCrystal) return;
      const key = pointKey(site);
      const nextKey = this.options.selectedInterstitialKey === key ? "" : key;
      this.options.selectedInterstitialKey = nextKey;
      // Keep interior FCC markers under the pointer; only a boundary cage needs more room.
      const interior = this.currentCrystal.id === "fcc" && representativeNeighborAtoms(this.currentCrystal, siteType, site)
        .every(p => this.currentAtoms.some(atom => samePoint(atom, p)));
      this.render(this.currentCrystal, {}, !interior);
      if (this.interstitialSelectionHandler) {
        this.interstitialSelectionHandler({ crystal: this.currentCrystal, siteType, key: nextKey, site });
      }
    }

    addBonds(crystal) {
      this.currentAtoms.forEach((a, firstIndex) => {
        this.currentAtoms.slice(firstIndex + 1).forEach((b) => {
          if (!shouldBond(crystal, a, b)) return;
          this.drawing.addCylinder({
            start: { x: a.x, y: a.y, z: a.z },
            end: { x: b.x, y: b.y, z: b.z },
            radius: 0.025,
            color: "#d9e3df",
            fromCap: 1,
            toCap: 1
          });
        });
      });
    }

    addUnitCells(crystal, supercell) {
      if (crystal.lattice?.type === "hex-prism") {
        drawHcpHoneycombSupercell(this.drawing, { ...crystal.lattice, radius: crystal.lattice.a }, supercell);
        return;
      }
      if (crystal.lattice?.type === "hex-primitive") {
        drawGridSupercell(this.drawing, (i, j, k) => hexPrimitivePoint(crystal.lattice, i, j, k), supercell);
        return;
      }
      if (["hcp-honeycomb", "wurtzite-honeycomb"].includes(crystal.lattice?.type)) {
        drawHcpHoneycombSupercell(this.drawing, crystal.lattice, supercell);
        return;
      }

      if (crystal.lattice?.type !== "hex") {
        drawGridSupercell(this.drawing, getLatticeTransform(crystal.lattice), supercell);
        return;
      }
      for (let i = 0; i < supercell; i += 1) {
        for (let j = 0; j < supercell; j += 1) {
          for (let k = 0; k < supercell; k += 1) {
            drawHexCell(this.drawing, crystal.lattice, i, j, k);
          }
        }
      }
    }

    addLatticeAnnotations(crystal) {
      if (crystal.lattice?.type === "hex-prism") {
        const { a, c } = crystal.lattice;
        const origin = { x: 0, y: 0, z: 0 };
        // Two basal radii enclose 120 degrees; c joins the two basal centers.
        const aAxis = { x: -a / 2, y: -Math.sqrt(3) * a / 2, z: 0 };
        const bAxis = { x: a, y: 0, z: 0 };
        const cAxis = { x: 0, y: 0, z: c };
        drawGuide(this.drawing, origin, aAxis, "#54c6b8", 0.018);
        drawGuide(this.drawing, origin, bAxis, "#7aa4ff", 0.018);
        drawGuide(this.drawing, origin, cAxis, "#efc66b", 0.018);
        [
          { text: "a", position: add(scale(aAxis, 0.5), { x: -0.12 * a, y: 0.08 * a, z: 0 }) },
          { text: "b", position: add(scale(bAxis, 0.55), { x: 0, y: 0.2 * a, z: 0 }) },
          { text: "c", position: add(scale(cAxis, 0.55), { x: -0.12 * a, y: 0, z: 0 }) }
        ].forEach(({ text, position }) => {
          this.drawing.addLabel(text, { position, fontColor: "#ffffff", backgroundColor: EDGE_LABEL_BG, fontSize: 12, inFront: true });
        });
        drawAngleArcBetween(this.drawing, origin, aAxis, bAxis, 0.36 * a, "γ", "#f3a546");
        return;
      }
      if (crystal.lattice?.type === "hex-primitive") {
        const origin = hexPrimitivePoint(crystal.lattice, 0, 0, 0);
        const aAxis = subtract(hexPrimitivePoint(crystal.lattice, 1, 0, 0), origin);
        const bAxis = subtract(hexPrimitivePoint(crystal.lattice, 0, 1, 0), origin);
        const cAxis = subtract(hexPrimitivePoint(crystal.lattice, 0, 0, 1), origin);
        drawGuide(this.drawing, origin, add(origin, aAxis), "#54c6b8");
        drawGuide(this.drawing, origin, add(origin, bAxis), "#7aa4ff");
        drawGuide(this.drawing, origin, add(origin, cAxis), "#efc66b");
        this.drawing.addLabel("a=b", {
          position: add(origin, scale(add(normalize(aAxis), normalize(bAxis)), 0.38)),
          fontColor: "#ffffff",
          backgroundColor: EDGE_LABEL_BG,
          fontSize: 12,
          inFront: true
        });
        this.drawing.addLabel("c", {
          position: add(origin, scale(cAxis, 0.5)),
          fontColor: "#ffffff",
          backgroundColor: EDGE_LABEL_BG,
          fontSize: 12,
          inFront: true
        });
        drawAngleArcBetween(this.drawing, origin, aAxis, bAxis, 0.32, "γ", "#f3a546");
        return;
      }

      if (crystal.lattice?.type === "hex") {
        const origin = { x: 0, y: 0, z: -0.72 };
        const aAxis = { x: 0.86, y: 0.5, z: 0 };
        const bAxis = { x: -0.86, y: 0.5, z: 0 };
        drawGuide(this.drawing, origin, add(origin, aAxis), "#54c6b8");
        drawGuide(this.drawing, origin, add(origin, bAxis), "#7aa4ff");
        drawGuide(this.drawing, origin, { x: 0, y: 0, z: 0.72 }, "#efc66b");
        this.drawing.addLabel("a=b", {
          position: { x: 0.55, y: 0.12, z: -0.95 },
          fontColor: "#ffffff",
          backgroundColor: EDGE_LABEL_BG,
          fontSize: 12,
          inFront: true
        });
        this.drawing.addLabel("c", {
          position: { x: 0.1, y: 0.08, z: 0 },
          fontColor: "#ffffff",
          backgroundColor: EDGE_LABEL_BG,
          fontSize: 12,
          inFront: true
        });
        if (crystal.kind === "bravais") {
          drawAngleArcBetween(this.drawing, origin, aAxis, bAxis, 0.32, "γ", "#f3a546");
        }
        return;
      }

      const transform = getLatticeTransform(crystal.lattice || {});
      const origin = { x: 0, y: 0, z: 0 };
      const a = transform(1, 0, 0);
      const b = transform(0, 1, 0);
      const c = transform(0, 0, 1);
      drawGuide(this.drawing, origin, a, "#54c6b8");
      drawGuide(this.drawing, origin, b, "#7aa4ff");
      drawGuide(this.drawing, origin, c, "#efc66b");
      const labels = [
        { text: "a", position: midpoint({ x: 0, y: 0, z: 0 }, a) },
        { text: "b", position: midpoint({ x: 0, y: 0, z: 0 }, b) },
        { text: "c", position: midpoint({ x: 0, y: 0, z: 0 }, c) }
      ];

      labels.forEach((item) => {
        this.drawing.addLabel(item.text, {
          position: item.position,
          fontColor: "#ffffff",
          backgroundColor: EDGE_LABEL_BG,
          fontSize: 12,
          inFront: true
        });
      });

      if (crystal.kind === "bravais") {
        drawAngleArcBetween(this.drawing, origin, subtract(b, origin), subtract(c, origin), 0.22, "α", "#62b36f");
        drawAngleArcBetween(this.drawing, origin, subtract(a, origin), subtract(c, origin), 0.3, "β", "#7865d6");
        drawAngleArcBetween(this.drawing, origin, subtract(a, origin), subtract(b, origin), 0.38, "γ", "#f3a546");
      }
    }

    updateLegend() {
      if (!this.legendElement) return;
      this.legendElement.classList.toggle("is-hidden", !this.options.showLabels);

      const elements = [...new Set(this.currentAtoms.map((atom) => atom.elem))];
      if (this.currentCrystal?.interstitialSites && this.options.showTetraSites) elements.push("TET");
      if (this.currentCrystal?.interstitialSites && this.options.showOctaSites) elements.push("OCT");
      const atomLegend = elements.map((elem) => {
        const color = COLORS[elem] || COLORS.P;
        const name = ELEMENT_NAMES[elem] || elem;
        return `<div class="legend-item"><span class="legend-swatch" style="background:${color}"></span><span>${window.formatScientificText(name)}</span></div>`;
      }).join("");
      const siteType = this.options.showTetraSites ? "tetra" : (this.options.showOctaSites ? "octa" : "");
      const cageLegend = siteType && this.options.selectedInterstitialKey
        ? `<div class="legend-item"><span class="legend-line" style="background:${INTERSTITIAL_CAGE_COLORS[siteType]}"></span><span>配位多面体边</span></div>`
        : "";
      this.legendElement.innerHTML = atomLegend + cageLegend;
    }

    bindTouchGestures() {
      let lastThreeFingerCenter = null;

      this.container.addEventListener("touchstart", (event) => {
        if (event.touches.length === 3) {
          lastThreeFingerCenter = getTouchCenter(event.touches);
          event.preventDefault();
        }
      }, { passive: false });

      this.container.addEventListener("touchmove", (event) => {
        if (event.touches.length === 3 && lastThreeFingerCenter) {
          const center = getTouchCenter(event.touches);
          const dx = center.x - lastThreeFingerCenter.x;
          const dy = center.y - lastThreeFingerCenter.y;
          this.viewer.translateScene(dx * 0.32, -dy * 0.32);
          this.viewer.render();
          lastThreeFingerCenter = center;
          event.preventDefault();
        }
      }, { passive: false });

      this.container.addEventListener("touchend", () => {
        lastThreeFingerCenter = null;
      });
    }

    bindWebGLRecovery() {
      const canvas = this.container.querySelector("canvas");
      if (!canvas) return;

      canvas.addEventListener("webglcontextlost", (event) => {
        event.preventDefault();
        this.setStatus("3D 图形暂时中断，正在恢复...");
      });
      canvas.addEventListener("webglcontextrestored", () => {
        if (this.currentCrystal) this.render(this.currentCrystal);
      });
    }

    setStatus(text, actionText = "") {
      if (!this.statusElement) return;
      this.statusElement.innerHTML = window.formatScientificText(text);
      if (!actionText) return;
      const action = document.createElement("strong");
      action.className = "viewer-status-action";
      action.textContent = actionText;
      this.statusElement.appendChild(document.createTextNode(" "));
      this.statusElement.appendChild(action);
    }
  }

  class InterstitialRenderer {
    constructor(containerId) {
      this.container = document.getElementById(containerId);
      this.viewer = null;
    }

    init(useWebGL) {
      if (useWebGL) {
        try {
          this.viewer = window.$3Dmol.createViewer(this.container, {
            backgroundColor: "#f5f9f8", antialias: !USE_IPAD_WEBGL_COMPATIBILITY
          });
          if (!USE_IPAD_WEBGL_COMPATIBILITY) {
            this.viewer.setViewStyle({ style: "outline", color: "#213b38", width: 0.035 });
          }
          this.viewer.rotate(16, { x: 1, y: 0, z: 0 });
          this.viewer.rotate(-24, { x: 0, y: 1, z: 0 });
          return true;
        } catch (error) {
          console.warn("Local 3D view unavailable.", error);
          this.viewer = null;
        }
      }
      this.projection = new window.CrystalProjection(this.container);
      this.container.setAttribute("aria-label", "间隙局部二维投影");
      return false;
    }

    clear() {
      const drawing = this.viewer || this.projection;
      if (!drawing) return;
      drawing.clear();
      drawing.render();
    }

    resize() {
      if (!this.viewer) return;
      this.viewer.resize();
      this.viewer.render();
    }

    render(crystal, siteType, selectedSite = null) {
      const drawing = this.viewer || this.projection;
      if (!drawing) return;
      const cluster = buildInterstitialCluster(crystal, siteType, selectedSite);
      const detail = crystal.interstitialDetails?.[siteType];
      if (!cluster || !detail) return;

      drawing.clear();
      const cageColor = INTERSTITIAL_CAGE_COLORS[siteType];
      drawCageEdges(drawing, cluster.metals, cageColor, 0.012, crystal.id === "bcc" ? cluster.center : null);

      cluster.metals.forEach((atom) => {
        drawing.addSphere({
          center: pointFrom(atom),
          radius: cluster.metalRadius,
          color: COLORS.M,
          opacity: 0.62
        });
        drawGuide(drawing, cluster.center, pointFrom(atom), cageColor, 0.009);
      });

      drawing.addSphere({
        center: cluster.center,
        radius: cluster.gapRadius,
        color: COLORS[cluster.elem],
        opacity: 1
      });
      drawing.addSphere({
        center: cluster.center,
        radius: cluster.gapRadius * 1.18,
        color: COLORS[cluster.elem],
        opacity: 0.18
      });

      const nearestMetal = [...cluster.metals].sort((a, b) => distance(cluster.center, a) - distance(cluster.center, b))[0];
      drawGuide(drawing, cluster.center, pointFrom(nearestMetal), "#244f49", 0.015);
      drawing.addLabel("d=R+r", {
        position: add(midpoint(cluster.center, nearestMetal), { x: 0, y: -cluster.metalRadius * 0.48, z: cluster.metalRadius * 0.42 }),
        fontColor: "#ffffff",
        backgroundColor: "rgba(36,79,73,0.9)",
        fontSize: 10,
        inFront: true
      });
      if (this.viewer) {
        this.viewer.resize();
        this.viewer.zoomTo();
        this.viewer.zoom(2.15);
      }
      drawing.render();
    }
  }

  class InterstitialDiagramRenderer {
    constructor(canvasId) {
      this.canvas = document.getElementById(canvasId);
      this.context = this.canvas?.getContext("2d") || null;
      this.currentCrystal = null;
      this.currentSiteType = "";
    }

    init() {
      if (!this.canvas || !this.context) return false;
      this.clear();
      return true;
    }

    clear() {
      if (!this.context || !this.canvas) return;
      this.currentCrystal = null;
      this.currentSiteType = "";
      this.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }

    resize() {
      if (this.currentCrystal && this.currentSiteType) {
        this.render(this.currentCrystal, this.currentSiteType);
      }
    }

    render(crystal, siteType) {
      const derivation = crystal.interstitialDetails?.[siteType]?.derivation;
      if (!this.context || !derivation) return;

      this.currentCrystal = crystal;
      this.currentSiteType = siteType;
      const { width, height } = this.prepareCanvas();
      const palette = {
        metal: "#d7b66f",
        metalDark: "#8f6c2e",
        gap: siteType === "tetra" ? COLORS.TET : COLORS.OCT,
        cage: INTERSTITIAL_CAGE_COLORS[siteType],
        dimension: "#244f49",
        guide: "#8aa09c",
        text: "#20312e",
        background: "#f7faf9"
      };

      this.context.fillStyle = palette.background;
      this.context.fillRect(0, 0, width, height);
      this.drawLegend(width, palette, siteType);

      if (derivation.diagram.includes("tetra")) {
        this.drawTetrahedron(width, height, palette, derivation, derivation.diagram === "distorted-tetra");
      } else {
        this.drawOctahedron(width, height, palette, derivation, derivation.diagram === "distorted-octa");
      }
    }

    prepareCanvas() {
      const cssWidth = Math.max(280, Math.round(this.canvas.getBoundingClientRect().width || 640));
      const cssHeight = Math.round(cssWidth * 5 / 8);
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      this.canvas.width = Math.round(cssWidth * pixelRatio);
      this.canvas.height = Math.round(cssHeight * pixelRatio);
      this.context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      this.context.lineCap = "round";
      this.context.lineJoin = "round";
      return { width: cssWidth, height: cssHeight };
    }

    drawLegend(width, palette, siteType) {
      const ctx = this.context;
      const radius = Math.max(5, Math.min(8, width * 0.018));
      const fontSize = Math.max(10, Math.min(12, width * 0.026));
      ctx.font = `700 ${fontSize}px system-ui, sans-serif`;
      ctx.fillStyle = palette.metal;
      ctx.beginPath();
      ctx.arc(18, 18, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = palette.text;
      ctx.fillText("金属原子 R", 18 + radius + 7, 22);

      const secondX = Math.min(width * 0.54, 132);
      ctx.fillStyle = palette.gap;
      ctx.beginPath();
      ctx.arc(secondX, 18, radius * 0.72, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = palette.text;
      ctx.fillText(siteType === "tetra" ? "四面体间隙 r" : "八面体间隙 r", secondX + radius + 5, 22);
    }

    drawTetrahedron(width, height, palette, derivation, distorted) {
      // Slice through one edge and the midpoint M of the opposite edge.
      const heightPerEdge = distorted ? 0.5 : 1 / Math.sqrt(2);
      const baseY = height * 0.76;
      const length = Math.min(width * 0.58, (baseY - 38) / heightPerEdge);
      const cx = width * 0.43;
      const left = { x: cx - length / 2, y: baseY }, right = { x: cx + length / 2, y: baseY };
      const m = { x: cx, y: baseY - length * heightPerEdge };
      const center = { x: cx, y: (m.y + baseY) / 2 };
      this.drawLine(left, right, palette.cage, 2.4);
      this.drawLine(left, m, palette.guide, 1.5);
      this.drawLine(right, m, palette.guide, 1.5);
      this.drawLine(m, { x: cx, y: baseY }, palette.guide, 1, [4, 4]);
      this.drawCenterDistance(center, right, "d=R+r", palette, width, -1);
      this.drawDimension(left, right, derivation.edgeLabel, { x: 0, y: height * 0.15 }, palette.dimension, width);
      const radius = Math.max(5, Math.min(10, width * 0.022));
      for (const p of [left, right]) this.drawAtom(p, radius, palette.metal, palette.metalDark);
      this.drawAtom(center, radius * 0.65, palette.gap, palette.gap);
      this.drawLine({ x: cx - 3, y: m.y }, { x: cx + 3, y: m.y }, palette.dimension, 1.5);
      this.drawShortLabel(m, "M：对棱中点", palette.dimension, width, { x: 44, y: 0 });
    }

    drawOctahedron(width, height, palette, derivation, distorted) {
      // An axial plane contains four vertices; the other two are outside this plane.
      const ratio = distorted ? 1 / Math.sqrt(2) : 1;
      const topY = Math.max(36, height * 0.20), bottomY = height * 0.87;
      const center = { x: width * 0.43, y: (topY + bottomY) / 2 };
      const rx = Math.min(width * 0.30, (bottomY - topY) / (2 * ratio)), ry = ratio * rx;
      const top = { x: center.x, y: center.y - ry }, bottom = { x: center.x, y: center.y + ry };
      const left = { x: center.x - rx, y: center.y }, right = { x: center.x + rx, y: center.y };
      const ring = [top, right, bottom, left];
      ring.forEach((p, i) => this.drawLine(p, ring[(i + 1) % 4], palette.cage, 2.2));
      if (distorted) {
        this.drawCenterDistance(center, top, "短：a/2", palette, width, -1);
        this.drawCenterDistance(center, right, "长：a/√2", palette, width, 1);
      } else {
        this.drawCenterDistance(center, right, "d=R+r", palette, width, -1);
        this.drawShortLabel(this.midpoint(right, bottom), derivation.edgeLabel, palette.dimension, width, { x: 28, y: 8 });
      }
      const radius = Math.max(5, Math.min(10, width * 0.022));
      ring.forEach(p => this.drawAtom(p, radius, palette.metal, palette.metalDark));
      this.drawAtom(center, radius * 0.65, palette.gap, palette.gap);
    }

    drawCenterDistance(start, end, label, palette, width, side = 1, dashed = false, labelPoint = null) {
      this.drawLine(start, end, palette.dimension, 1.7, dashed ? [5, 4] : []);
      this.drawArrowHead(start, end, palette.dimension, 6);
      this.drawArrowHead(end, start, palette.dimension, 6);
      const a = labelPoint || this.midpoint(start, end);
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const length = Math.hypot(dx, dy) || 1;
      const offset = labelPoint ? { x: 0, y: 0 } : { x: (-dy / length) * 13 * side, y: (dx / length) * 13 * side };
      this.drawShortLabel(a, label, palette.dimension, width, offset);
    }

    drawDimension(start, end, label, offset, color, width) {
      const shiftedStart = { x: start.x + offset.x, y: start.y + offset.y };
      const shiftedEnd = { x: end.x + offset.x, y: end.y + offset.y };
      this.drawLine(start, shiftedStart, "#9aaba7", 1, [3, 4]);
      this.drawLine(end, shiftedEnd, "#9aaba7", 1, [3, 4]);
      this.drawLine(shiftedStart, shiftedEnd, color, 1.5);
      this.drawArrowHead(shiftedStart, shiftedEnd, color, 6);
      this.drawArrowHead(shiftedEnd, shiftedStart, color, 6);
      this.drawShortLabel(this.midpoint(shiftedStart, shiftedEnd), label, color, width, { x: 0, y: -10 });
    }

    drawLine(start, end, color, lineWidth, dash = []) {
      const ctx = this.context;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();
      ctx.restore();
    }

    drawArrowHead(tip, tail, color, size) {
      const ctx = this.context;
      const angle = Math.atan2(tip.y - tail.y, tip.x - tail.x);
      ctx.save();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(tip.x - size * Math.cos(angle - Math.PI / 6), tip.y - size * Math.sin(angle - Math.PI / 6));
      ctx.lineTo(tip.x - size * Math.cos(angle + Math.PI / 6), tip.y - size * Math.sin(angle + Math.PI / 6));
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    drawAtom(point, radius, color, shadowColor) {
      const ctx = this.context;
      const gradient = ctx.createRadialGradient(point.x - radius * 0.35, point.y - radius * 0.4, radius * 0.12, point.x, point.y, radius);
      gradient.addColorStop(0, "#fff6d4");
      gradient.addColorStop(0.34, color);
      gradient.addColorStop(1, shadowColor);
      ctx.save();
      ctx.shadowColor = "rgba(15,42,39,0.18)";
      ctx.shadowBlur = radius * 0.5;
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    drawShortLabel(point, text, color, width, offset = { x: 0, y: 0 }) {
      if (!text) return;
      const ctx = this.context;
      const fontSize = Math.max(9, Math.min(12, width * 0.025));
      ctx.save();
      ctx.font = `700 ${fontSize}px system-ui, sans-serif`;
      const maxWidth = width * 0.47;
      const label = this.fitLabel(text, maxWidth);
      const metrics = ctx.measureText(label);
      const boxWidth = metrics.width + 12;
      const boxHeight = fontSize + 9;
      let x = point.x + offset.x - boxWidth / 2;
      let y = point.y + offset.y - boxHeight / 2;
      x = Math.max(4, Math.min(width - boxWidth - 4, x));
      y = Math.max(34, y);
      this.roundedRect(x, y, boxWidth, boxHeight, 5);
      ctx.fillStyle = "rgba(255,255,255,0.94)";
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, x + boxWidth / 2, y + boxHeight / 2 + 0.5);
      ctx.restore();
    }

    fitLabel(text, maxWidth) {
      let compact = text
        .replace(/^棱长\s*/, "")
        .replace(/^中心距\s*/, "")
        .replace(/^轴向中心距\s*/, "")
        .replace(/^侧向中心距\s*/, "")
        .replace(/^四条接触棱\s*/, "")
        .replace(/^两条相对长棱=/, "长棱 ")
        .replace(/^最大间隙由\s*/, "")
        .replace(/\s控制$/, " 控制");
      if (this.context.measureText(compact).width <= maxWidth) return compact;
      while (compact.length > 4 && this.context.measureText(`${compact}…`).width > maxWidth) {
        compact = compact.slice(0, -1);
      }
      return `${compact}…`;
    }

    roundedRect(x, y, width, height, radius) {
      const ctx = this.context;
      const r = Math.min(radius, width / 2, height / 2);
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + width - r, y);
      ctx.quadraticCurveTo(x + width, y, x + width, y + r);
      ctx.lineTo(x + width, y + height - r);
      ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
      ctx.lineTo(x + r, y + height);
      ctx.quadraticCurveTo(x, y + height, x, y + height - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.closePath();
    }

    midpoint(a, b) {
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }

  }

  function representativeNeighborAtoms(crystal, siteType, site) {
    if (crystal.id === "hcp") {
      return hcpNeighborAtoms(crystal.lattice, siteType, site);
    }
    const a = crystal.lattice.a;
    const basis = crystal.atoms.filter(p => p.elem === "M" && p.x < 1 && p.y < 1 && p.z < 1);
    const origin = [site.x, site.y, site.z].map(value => Math.floor(value / a));
    const atoms = [];
    // Use the periodic metal basis, including neighbors beyond the teaching cell.
    for (let i = origin[0] - 1; i <= origin[0] + 1; i += 1) {
      for (let j = origin[1] - 1; j <= origin[1] + 1; j += 1) {
        for (let k = origin[2] - 1; k <= origin[2] + 1; k += 1) {
          for (const p of basis) {
            atoms.push({ elem: "M", x: (i + p.x) * a, y: (j + p.y) * a, z: (k + p.z) * a });
          }
        }
      }
    }
    return findNearestMetalAtoms(site, atoms, siteType === "tetra" ? 4 : 6);
  }

  function metalCrystalZoom(crystal, { supercell, selectedInterstitialKey, modelStyle }) {
    if (crystal.id === "hcp") return supercell === 2 ? 1.15 : 2.6;
    if (selectedInterstitialKey || modelStyle === "spacefill") return supercell === 2 ? 1.15 : 2.5;
    if (supercell === 2) return 1.28;
    if (crystal?.id === "bcc") return 4.2;
    return 3;
  }

  function teachingStructureZoom(crystal, supercell) {
    if (crystal?.lattice?.type === "hex-prism") {
      return supercell === 1 ? 2.6 : 1.15;
    }
    const singleCellZoom = {
      zincblende: 3.1,
      wurtzite: 2.7,
      rutile: 3.5,
      spinel: 2.45,
      "substitutional-solid-solution": 3.2,
      "interstitial-solid-solution": 3.2
    };
    const expandedZoom = {
      zincblende: 1.65,
      wurtzite: 1.5,
      rutile: 1.8,
      spinel: 1.35,
      "substitutional-solid-solution": 1.7,
      "interstitial-solid-solution": 1.7
    };
    return (supercell === 2 ? expandedZoom : singleCellZoom)[crystal?.id] || 1;
  }

  function contactRadius(crystal) {
    if (crystal.id === "hcp") return crystal.lattice.radius / 2;
    return crystal.lattice.a * Math.sqrt(crystal.id === "bcc" ? 3 : 2) / 4;
  }

  function buildInterstitialCluster(crystal, siteType, selectedSite) {
    if (!crystal.interstitialSites) return null;
    const lattice = crystal.lattice;
    const site = selectedSite || (crystal.id === "hcp"
      ? hcpPoint(lattice, ...(siteType === "tetra" ? HCP_TETRA_BASIS[2] : HCP_OCTA_BASIS[0]))
      : scale(crystal.interstitialSites[siteType][0], lattice.a));
    const center = { x: 0, y: 0, z: 0 };
    const metals = representativeNeighborAtoms(crystal, siteType, site).map(atom => subtract(atom, site));
    const metalRadius = contactRadius(crystal);
    const gapRadius = Math.min(...metals.map(atom => distance(center, atom))) - metalRadius;
    return { center, metals, metalRadius, gapRadius, elem: siteType === "tetra" ? "TET" : "OCT" };
  }

  function findNearestMetalAtoms(site, atoms, count) {
    return atoms
      .filter((atom) => atom.elem === "M")
      .map((atom) => ({ atom, gap: distance(site, atom) }))
      .sort((a, b) => a.gap - b.gap)
      .slice(0, count)
      .map((item) => item.atom);
  }

  function drawCageEdges(viewer, atoms, color, radius, oppositeCenter = null) {
    const pairs = [];
    for (let i = 0; i < atoms.length; i += 1) {
      for (let j = i + 1; j < atoms.length; j += 1) {
        pairs.push({ start: atoms[i], end: atoms[j], length: distance(atoms[i], atoms[j]) });
      }
    }
    const shortest = Math.min(...pairs.map((pair) => pair.length));
    pairs
      // In a distorted BCC octahedron, the short axial diagonal is not an edge.
      .filter((pair) => !oppositeCenter || !samePoint(midpoint(pair.start, pair.end), oppositeCenter))
      .filter((pair) => pair.length <= shortest * 1.22)
      .forEach((pair) => drawGuide(viewer, pointFrom(pair.start), pointFrom(pair.end), color, radius));
  }

  function pointFrom(point) {
    return { x: point.x, y: point.y, z: point.z };
  }

  function shouldBond(crystal, a, b) {
    if (samePoint(a, b)) return false;
    if (distance(a, b) > crystal.bondDistance) return false;
    if (["nacl", "cscl", "caf2", "perovskite", "zincblende", "wurtzite", "rutile", "spinel"].includes(crystal.id) && a.elem === b.elem) return false;
    if (crystal.id === "perovskite" && ![a.elem, b.elem].includes("B")) return false;
    if (["zincblende", "wurtzite"].includes(crystal.id) && !isElementPair(a, b, "Zn", "Su")) return false;
    if (crystal.id === "rutile" && !isElementPair(a, b, "Ti", "O")) return false;
    if (crystal.id === "spinel" && !(isElementPair(a, b, "Mg", "O") || isElementPair(a, b, "Al", "O"))) return false;
    if (crystal.id === "diamond" && a.elem !== b.elem) return false;
    return true;
  }

  function isElementPair(a, b, first, second) {
    return (a.elem === first && b.elem === second) || (a.elem === second && b.elem === first);
  }

  function buildInterstitialAtoms(crystal, siteType, supercell) {
    if (crystal.interstitialSites?.type === "hcp-honeycomb") {
      return buildHcpInterstitialSites(crystal.lattice, siteType, supercell);
    }

    const source = crystal.interstitialSites?.[siteType] || [];
    const atoms = [];
    const seen = new Set();
    const transform = getLatticeTransform(crystal.lattice || {});
    const elem = siteType === "tetra" ? "TET" : "OCT";

    for (let i = 0; i < supercell; i += 1) {
      for (let j = 0; j < supercell; j += 1) {
        for (let k = 0; k < supercell; k += 1) {
          source.forEach((site) => {
            const point = transform(site.x + i, site.y + j, site.z + k);
            const key = `${elem}:${pointKey(point)}`;
            if (seen.has(key)) return;
            seen.add(key);
            atoms.push({ elem, x: point.x, y: point.y, z: point.z });
          });
        }
      }
    }

    return atoms;
  }

  function getLatticeTransform({ a = 1, b = 1, c = 1, alpha = 90, beta = 90, gamma = 90 } = {}) {
    // a lies along x and b lies in xy. The dot products reproduce all three angles.
    const cos = angle => angle === 90 ? 0 : Math.cos(angle * Math.PI / 180);
    const cg = cos(gamma), sg = Math.sqrt(1 - cg * cg), cb = cos(beta);
    const cy = (cos(alpha) - cb * cg) / sg;
    const cz = Math.sqrt(1 - cb * cb - cy * cy);
    return (u, v, w) => ({
      x: a * u + b * cg * v + c * cb * w,
      y: b * sg * v + c * cy * w,
      z: c * cz * w
    });
  }

  function buildHexPrimitiveAtoms(lattice, supercell) {
    const atoms = [];
    const seen = new Set();
    for (let i = 0; i <= supercell; i += 1) {
      for (let j = 0; j <= supercell; j += 1) {
        for (let k = 0; k <= supercell; k += 1) {
          const point = hexPrimitivePoint(lattice, i, j, k);
          const key = pointKey(point);
          if (seen.has(key)) continue;
          seen.add(key);
          atoms.push({ elem: "P", cell: [i, j, k], x: point.x, y: point.y, z: point.z });
        }
      }
    }
    return atoms;
  }

  function buildSimpleHexagonalAtoms(lattice, supercell) {
    const atoms = [];
    const seen = new Set();
    const prism = { ...lattice, radius: lattice.a };
    // The textbook prism groups three primitive cells; only AA layers belong to hP.
    hcpHoneycombCenters(prism, supercell).forEach((center) => {
      for (let k = 0; k <= supercell; k += 1) {
        const z = k * lattice.c;
        hcpHexVertices(prism, center, z).forEach((point) => addUniqueAtom(atoms, seen, "P", point));
        addUniqueAtom(atoms, seen, "P", { x: center.x, y: center.y, z });
      }
    });
    return atoms;
  }

  function buildHcpHoneycombAtoms(lattice, supercell) {
    return hcpPointsInPrisms(lattice, supercell, HCP_METAL_BASIS, "M");
  }

  function buildWurtziteHoneycombAtoms(lattice, supercell) {
    const sulfurBasis = HCP_METAL_BASIS.map(([u, v, w]) => [u, v, w + lattice.u]);
    return [...hcpPointsInPrisms(lattice, supercell, HCP_METAL_BASIS, "Zn"),
      ...hcpPointsInPrisms(lattice, supercell, sulfurBasis, "Su")];
  }

  function buildHcpInterstitialSites(lattice, siteType, supercell) {
    return hcpPointsInPrisms(lattice, supercell,
      siteType === "tetra" ? HCP_TETRA_BASIS : HCP_OCTA_BASIS,
      siteType === "tetra" ? "TET" : "OCT");
  }

  // Fractional coordinates in a1=(a,0,0), a2=(-a/2,sqrt(3)*a/2,0), a3=(0,0,c).
  // The ideal ABAB lattice has two metals, four tetrahedral and two octahedral sites per primitive cell.
  const HCP_METAL_BASIS = [[0, 0, 0], [1 / 3, 2 / 3, 1 / 2]];
  const HCP_TETRA_BASIS = [[0, 0, 3 / 8], [0, 0, 5 / 8], [1 / 3, 2 / 3, 1 / 8], [1 / 3, 2 / 3, 7 / 8]];
  const HCP_OCTA_BASIS = [[2 / 3, 1 / 3, 1 / 4], [2 / 3, 1 / 3, 3 / 4]];

  function hcpPoint(lattice, u, v, w) {
    const a = lattice.radius || 1;
    const c = lattice.c || a * Math.sqrt(8 / 3);
    return { x: a * (u - v / 2), y: Math.sqrt(3) * a * v / 2, z: c * w };
  }

  function hcpFractional(lattice, point) {
    const a = lattice.radius || 1;
    const c = lattice.c || a * Math.sqrt(8 / 3);
    const v = 2 * point.y / (Math.sqrt(3) * a);
    return [point.x / a + v / 2, v, point.z / c];
  }

  function hcpPointsInPrisms(lattice, supercell, basis, elem) {
    const atoms = [];
    const seen = new Set();
    const centers = hcpHoneycombCenters(lattice, supercell);
    const a = lattice.radius || 1;
    const c = lattice.c || a * Math.sqrt(8 / 3);
    const corners = centers.flatMap(center => hcpHexVertices(lattice, center, 0).map(point => hcpFractional(lattice, point)));
    const lower = [0, 1].map(axis => Math.floor(Math.min(...corners.map(p => p[axis]))) - 1);
    const upper = [0, 1].map(axis => Math.ceil(Math.max(...corners.map(p => p[axis]))) + 1);
    const epsilon = 1e-7 * a;

    // Clip one periodic lattice to the union of the teaching prisms, not to independent cells.
    for (let i = lower[0]; i <= upper[0]; i += 1) {
      for (let j = lower[1]; j <= upper[1]; j += 1) {
        for (let k = 0; k <= supercell; k += 1) {
          for (const [u, v, w] of basis) {
            const point = hcpPoint(lattice, i + u, j + v, k + w);
            if (point.z > supercell * c + epsilon) continue;
            const inside = centers.some(center => {
              const dx = Math.abs(point.x - center.x), dy = Math.abs(point.y - center.y);
              return dy <= Math.sqrt(3) * a / 2 + epsilon && Math.sqrt(3) * dx + dy <= Math.sqrt(3) * a + epsilon;
            });
            if (inside) addUniqueAtom(atoms, seen, elem, point);
          }
        }
      }
    }
    return atoms;
  }

  function hcpNeighborAtoms(lattice, siteType, site) {
    const origin = hcpFractional(lattice, site).map(Math.floor);
    const atoms = [];
    // Boundary holes need real neighbors from the infinite ABAB lattice outside the visible frame.
    for (let i = origin[0] - 1; i <= origin[0] + 1; i += 1) {
      for (let j = origin[1] - 1; j <= origin[1] + 1; j += 1) {
        for (let k = origin[2] - 1; k <= origin[2] + 1; k += 1) {
          for (const [u, v, w] of HCP_METAL_BASIS) {
            atoms.push({ elem: "M", ...hcpPoint(lattice, i + u, j + v, k + w) });
          }
        }
      }
    }
    return findNearestMetalAtoms(site, atoms, siteType === "tetra" ? 4 : 6);
  }

  function drawHcpHoneycombSupercell(viewer, lattice, supercell) {
    const seen = new Set();
    const centers = hcpHoneycombCenters(lattice, supercell);
    const c = lattice.c || 1.55;

    centers.forEach((center) => {
      for (let k = 0; k <= supercell; k += 1) {
        drawHcpHexEdges(viewer, lattice, seen, center, k * c);
      }
      for (let k = 0; k < supercell; k += 1) {
        drawHcpVerticalEdges(viewer, lattice, seen, center, k * c, (k + 1) * c);
      }
    });
  }

  function hcpHoneycombCenters(lattice, supercell) {
    const s = lattice.radius || 1;
    const centers = [];
    for (let i = 0; i < supercell; i += 1) {
      for (let j = 0; j < supercell; j += 1) {
        centers.push({
          x: i * 1.5 * s,
          y: j * Math.sqrt(3) * s + i * Math.sqrt(3) * s / 2
        });
      }
    }
    return centers;
  }

  function hcpHexVertices(lattice, center, z) {
    const s = lattice.radius || 1;
    const vertices = [];
    for (let n = 0; n < 6; n += 1) {
      const angle = n * Math.PI / 3;
      vertices.push({
        x: center.x + Math.cos(angle) * s,
        y: center.y + Math.sin(angle) * s,
        z
      });
    }
    return vertices;
  }

  function drawHcpHexEdges(viewer, lattice, seen, center, z) {
    const vertices = hcpHexVertices(lattice, center, z);
    for (let i = 0; i < 6; i += 1) {
      drawUniqueEdge(viewer, seen, vertices[i], vertices[(i + 1) % 6]);
    }
  }

  function drawHcpVerticalEdges(viewer, lattice, seen, center, z1, z2) {
    const bottom = hcpHexVertices(lattice, center, z1);
    const top = hcpHexVertices(lattice, center, z2);
    for (let i = 0; i < 6; i += 1) {
      drawUniqueEdge(viewer, seen, bottom[i], top[i]);
    }
  }

  function addUniqueAtom(atoms, seen, elem, point) {
    const key = pointKey(point);
    if (seen.has(key)) return;
    seen.add(key);
    atoms.push({ elem, cell: [0, 0, 0], x: point.x, y: point.y, z: point.z });
  }

  function drawUniqueEdge(viewer, seen, start, end) {
    const edgeKey = [pointKey(start), pointKey(end)].sort().join("|");
    if (seen.has(edgeKey)) return;
    seen.add(edgeKey);
    drawEdges(viewer, [start, end], [[0, 1]]);
  }

  function drawGridSupercell(viewer, transform, supercell) {
    // A grid edge belongs to its lower endpoint in exactly one positive direction.
    for (let i = 0; i <= supercell; i += 1) {
      for (let j = 0; j <= supercell; j += 1) {
        for (let k = 0; k <= supercell; k += 1) {
          const start = transform(i, j, k);
          if (i < supercell) drawEdges(viewer, [start, transform(i + 1, j, k)], [[0, 1]]);
          if (j < supercell) drawEdges(viewer, [start, transform(i, j + 1, k)], [[0, 1]]);
          if (k < supercell) drawEdges(viewer, [start, transform(i, j, k + 1)], [[0, 1]]);
        }
      }
    }
  }

  function hexPrimitivePoint(lattice, i, j, k) {
    const a = lattice.a || 1;
    const c = lattice.c || 1.45;
    return {
      x: a * i - (a / 2) * j,
      y: (Math.sqrt(3) * a / 2) * j,
      z: c * k
    };
  }

  function pointKey(point) {
    return `${round6(point.x)}*${round6(point.y)}*${round6(point.z)}`;
  }

  function round6(value) {
    return Math.round(value * 1000000) / 1000000;
  }

  function offsetCartesian(atom, lattice, i, j, k) {
    const radius = lattice?.radius || 1;
    const c = lattice?.c || 1.5;
    return {
      x: atom.x + i * radius * 2.25,
      y: atom.y + j * radius * 2.0,
      z: atom.z * c + k * c
    };
  }

  function midpoint(a, b) {
    return {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      z: (a.z + b.z) / 2
    };
  }

  function drawHexCell(viewer, lattice, i, j, k) {
    const radius = lattice?.radius || 1;
    const c = lattice?.c || 1.5;
    const cx = i * radius * 2.25;
    const cy = j * radius * 2.0;
    const cz = k * c;
    const bottom = [];
    const top = [];

    for (let n = 0; n < 6; n += 1) {
      const angle = Math.PI / 6 + n * Math.PI / 3;
      bottom.push({ x: cx + Math.cos(angle), y: cy + Math.sin(angle), z: cz - c / 2 });
      top.push({ x: cx + Math.cos(angle), y: cy + Math.sin(angle), z: cz + c / 2 });
    }

    drawEdges(viewer, [...bottom, ...top], [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0], [6, 7], [7, 8], [8, 9], [9, 10], [10, 11], [11, 6], [0, 6], [1, 7], [2, 8], [3, 9], [4, 10], [5, 11]]);
  }

  function drawEdges(viewer, points, edges) {
    edges.forEach(([from, to]) => {
      viewer.addCylinder({
        start: points[from],
        end: points[to],
        radius: 0.016,
        color: "#efc66b",
        fromCap: 1,
        toCap: 1
      });
    });
  }

  function drawGuide(viewer, start, end, color, radius = 0.026) {
    viewer.addCylinder({
      start,
      end,
      radius,
      color,
      fromCap: 1,
      toCap: 1
    });
  }

  function drawAngleArcBetween(viewer, origin, firstVector, secondVector, radius, symbol, color) {
    const first = normalize(firstVector);
    const second = normalize(secondVector);
    const dotValue = Math.max(-1, Math.min(1, dot(first, second)));
    const angle = Math.acos(dotValue);
    const segments = 24;
    let previous = add(origin, scale(first, radius));

    for (let i = 1; i <= segments; i += 1) {
      const t = i / segments;
      const current = add(origin, scale(slerpUnit(first, second, angle, t), radius));
      drawGuide(viewer, previous, current, color, 0.008);
      previous = current;
    }

    const midDirection = slerpUnit(first, second, angle, 0.5);
    const mid = add(origin, scale(midDirection, radius + 0.075));
    viewer.addLabel(symbol, {
      position: mid,
      fontColor: "#ffffff",
      backgroundColor: ANGLE_LABEL_BG,
      fontSize: 11,
      inFront: true
    });
  }

  function slerpUnit(first, second, angle, t) {
    if (angle < 0.001) return first;
    const sinAngle = Math.sin(angle);
    return normalize(add(
      scale(first, Math.sin((1 - t) * angle) / sinAngle),
      scale(second, Math.sin(t * angle) / sinAngle)
    ));
  }

  function add(a, b) {
    return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
  }

  function subtract(a, b) {
    return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
  }

  function scale(vector, amount) {
    return { x: vector.x * amount, y: vector.y * amount, z: vector.z * amount };
  }

  function dot(a, b) {
    return a.x * b.x + a.y * b.y + a.z * b.z;
  }

  function normalize(vector) {
    const length = Math.sqrt(dot(vector, vector)) || 1;
    return scale(vector, 1 / length);
  }

  function getTouchCenter(touches) {
    const list = Array.from(touches);
    return {
      x: list.reduce((sum, touch) => sum + touch.clientX, 0) / list.length,
      y: list.reduce((sum, touch) => sum + touch.clientY, 0) / list.length
    };
  }

  function isIPadOS() {
    const userAgent = navigator.userAgent || "";
    const platform = navigator.platform || "";
    return /iPad/i.test(userAgent)
      || (/Macintosh/i.test(userAgent) && platform === "MacIntel" && navigator.maxTouchPoints > 1);
  }

  function samePoint(a, b) {
    return Math.abs(a.x - b.x) < 0.001 && Math.abs(a.y - b.y) < 0.001 && Math.abs(a.z - b.z) < 0.001;
  }

  function distance(a, b) {
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    const dz = a.z - b.z;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  window.CrystalRenderer = CrystalRenderer;
  window.InterstitialRenderer = InterstitialRenderer;
  window.InterstitialDiagramRenderer = InterstitialDiagramRenderer;
})();
