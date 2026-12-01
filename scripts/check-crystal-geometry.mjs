import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const env = vm.createContext({ window: {}, navigator: {}, console, document: { getElementById: () => ({}) } });
for (const file of ["crystalData", "renderer"]) {
  vm.runInContext(readFileSync(new URL(`../js/${file}.js`, import.meta.url), "utf8"), env);
}
const { CRYSTAL_LIBRARY: lib, CrystalRenderer, InterstitialRenderer, InterstitialDiagramRenderer, formatScientificText } = env.window;
const xyz = p => [p.x, p.y, p.z];
const key = p => xyz(p).map(v => Math.round(v * 1e6) / 1e6).join("*");
const dist = (a, b) => Math.hypot(...xyz(a).map((v, i) => v - xyz(b)[i]));
const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-7, `${x} != ${y}`);
function view(renderer) {
  const edges = [], spheres = [];
  renderer.viewer = {
    addCylinder: e => edges.push(e), addSphere: s => spheres.push(s), addLabel() {},
    resize() {}, clear() {}, zoomTo() {}, zoom() {}, render() {}
  };
  return { edges, spheres };
}

let fccSites = 0;
for (const a of [1, 2]) {
  const crystal = { ...lib.fcc, lattice: { a, b: a, c: a } };
  for (const n of [1, 2]) for (const type of ["tetra", "octa"]) {
    const r = new CrystalRenderer(), mini = new InterstitialRenderer();
    r.currentAtoms = r.buildAtoms(crystal, n);
    Object.assign(r.options, { showTetraSites: type === "tetra", showOctaSites: type === "octa" });
    const dots = view(r).spheres;
    r.addInterstitialSites(crystal, n);
    assert.equal(dots.length, type === "tetra" ? 8 * n ** 3 : (n === 1 ? 13 : 62));
    for (const { center: site } of dots) {
      const { edges } = view(r);
      r.options.selectedInterstitialKey = key(site);
      r.addInterstitialSites(crystal, n);
      const metals = edges.filter(e => e.radius === 0.012).map(e => e.end);
      const count = type === "tetra" ? 4 : 6;
      assert.equal(new Set(metals.map(key)).size, count);
      for (const p of metals) {
        const halves = xyz(p).map(v => 2 * v / a);
        halves.forEach(v => near(v, Math.round(v)));
        near((halves.reduce((s, v) => s + v, 0) / 2) % 1, 0); // FCC parity, also outside the cell
        near(dist(p, site) / a, type === "tetra" ? Math.sqrt(3) / 4 : 0.5);
      }
      const cage = edges.filter(e => e.radius === 0.014);
      assert.equal(cage.length, type === "tetra" ? 6 : 12);
      cage.forEach(e => near(dist(e.start, e.end), a / Math.sqrt(2)));
      const local = view(mini).spheres;
      mini.render(crystal, type, site);
      const extracted = local.filter(s => s.opacity === 0.62).map(({ center: p }) =>
        key({ x: p.x + site.x, y: p.y + site.y, z: p.z + site.z }));
      assert.deepEqual(extracted.sort(), metals.map(key).sort());
      const R = local.find(s => s.opacity === 0.62).radius, gap = local.find(s => s.opacity === 1).radius;
      near(R, a / Math.sqrt(8));
      near(gap / R, type === "tetra" ? Math.sqrt(1.5) - 1 : Math.SQRT2 - 1);
      fccSites++;
    }
  }
}

for (const [id, lengths, angles] of [
  ["triclinic-p", [1, 1.25, 1.45], [77, 72, 81]], ["rhombohedral-r", [1, 1, 1], [75, 75, 75]],
  ["monoclinic-p", [1, 1.35, 1.45], [90, 76, 90]], ["monoclinic-c", [1, 1.35, 1.45], [90, 76, 90]]
]) {
  const r = new CrystalRenderer(), { edges } = view(r);
  r.addLatticeAnnotations(lib[id]);
  const axes = edges.slice(0, 3).map(e => xyz(e.end));
  axes.forEach((p, i) => near(Math.hypot(...p), lengths[i]));
  [[1, 2], [0, 2], [0, 1]].forEach(([i, j], k) => {
    const dot = axes[i].reduce((s, v, n) => s + v * axes[j][n], 0);
    near(Math.acos(dot / (lengths[i] * lengths[j])) * 180 / Math.PI, angles[k]);
  });
}
for (const crystal of Object.values(lib)) for (const n of [1, 2]) {
  const r = new CrystalRenderer(), { edges } = view(r);
  r.addUnitCells(crystal, n);
  assert.equal(new Set(edges.map(e => [key(e.start), key(e.end)].sort().join("|"))).size, edges.length, crystal.id);
  if (!["hexagonal-p", "hcp", "wurtzite"].includes(crystal.id)) assert.equal(edges.length, 3 * n * (n + 1) ** 2);
  const atoms = r.buildAtoms(crystal, n);
  assert.equal(new Set(Array.from(atoms, key)).size, atoms.length, `Overlapping sites: ${crystal.id}`);
}
const atomsFor = (id, n) => Array.from(new CrystalRenderer().buildAtoms(lib[id], n));
const solution = "substitutional-solid-solution", full = new Map(atomsFor(solution, 2).map(p => [key(p), p.elem]));
assert.equal(full.size, 63);
for (const p of atomsFor(solution, 1)) assert.equal(full.get(key(p)), p.elem);
assert.equal(full.get("0.5*0.5*0"), "S");
assert.equal(full.get("0.5*0.5*1"), "M");
for (const id of ["fcc", "bcc", "hcp"]) {
  const r = new CrystalRenderer(), { spheres } = view(r);
  r.currentCrystal = lib[id];
  r.currentAtoms = r.buildAtoms(lib[id], 1);
  r.options.modelStyle = "spacefill";
  r.addAtoms();
  const R = spheres[0].radius;
  const nearest = Math.min(...spheres.slice(1).map(s => dist(s.center, spheres[0].center)));
  spheres.forEach(s => near(s.radius, R));
  near(2 * R, nearest);
}

// Compare the complete periodic coordination shell, not just one cation at the origin.
const { a, oxygenParameter: u } = lib.spinel.lattice;
const cell = atomsFor("spinel", 1).filter(p => xyz(p).every(v => v < a - 1e-7));
assert.deepEqual(["Mg", "Al", "O"].map(e => cell.filter(p => p.elem === e).length), [8, 16, 32]);
for (const p of cell) {
  const neighbors = cell.filter(q => (q.elem === "O") !== (p.elem === "O")).flatMap(q => {
    const d = Math.hypot(...xyz(q).map((v, i) => { const delta = (v - xyz(p)[i]) / a; return delta - Math.round(delta); }));
    if (d * a > lib.spinel.bondDistance) return [];
    near(d, [p.elem, q.elem].includes("Mg") ? Math.sqrt(3) * (u - 1 / 8) : Math.hypot(0.5 - u, Math.SQRT2 * (0.25 - u)));
    return [q.elem];
  });
  assert.equal(neighbors.length, p.elem === "Al" ? 6 : 4);
  if (p.elem === "O") assert.deepEqual(neighbors.sort(), ["Al", "Al", "Al", "Mg"]);
}
const wr = new CrystalRenderer(), bonds = view(wr).edges;
wr.currentAtoms = wr.buildAtoms(lib.wurtzite, 2);
wr.addBonds(lib.wurtzite);
const coordination = new Map();
for (const { start, end } of bonds) {
  near(dist(start, end), Math.sqrt(3 / 8));
  for (const p of [start, end]) coordination.set(key(p), (coordination.get(key(p)) || 0) + 1);
}
assert.equal(Math.max(...coordination.values()), 4);
for (const elem of ["Zn", "Su"]) assert.ok(wr.currentAtoms.some(p => p.elem === elem && coordination.get(key(p)) === 4));

for (const [input, result] of [
  ["R+r; B-O; Cu-Ni", "R+r; B-O; Cu-Ni"], ["Ca2+ + F-", "Ca<sup>2+</sup> + F<sup>-</sup>"],
  ["r+ + r- = a/2", "r<sup>+</sup> + r<sup>-</sup> = a/2"], ["MgAl2O4", "MgAl<sub>2</sub>O<sub>4</sub>"],
  ["<110>", "&lt;110&gt;"], ["NH4+", "NH<sub>4</sub><sup>+</sup>"]
]) assert.equal(formatScientificText(input), result);

for (const id of ["fcc", "bcc", "hcp"]) for (const type of ["tetra", "octa"]) {
  const diagram = Object.create(InterstitialDiagramRenderer.prototype), metal = [], gap = [];
  const palette = { metal: "metal", gap: "gap" };
  diagram.drawAtom = (p, radius, color) => (color === "metal" ? metal : gap).push(p);
  for (const fn of ["drawLine", "drawCenterDistance", "drawDimension", "drawShortLabel"]) diagram[fn] = () => {};
  diagram[type === "tetra" ? "drawTetrahedron" : "drawOctahedron"](450, 280, palette, lib[id].interstitialDetails[type].derivation, id === "bcc");
  assert.equal(metal.length, type === "tetra" ? 2 : 4);
  assert.equal(gap.length, 1);
  const d = p => Math.hypot(p.x - gap[0].x, p.y - gap[0].y);
  if (type === "tetra") {
    near(d(metal[0]) / (metal[1].x - metal[0].x), id === "bcc" ? Math.sqrt(5) / 4 : Math.sqrt(6) / 4);
  } else {
    near(d(metal[0]) / d(metal[1]), id === "bcc" ? 1 / Math.SQRT2 : 1);
  }
}
console.log(`Passed ${fccSites} FCC selections and extracts; cell metrics, unique frames/sites, contact radii, ionic shells, formula typography and six true plane sections.`);
