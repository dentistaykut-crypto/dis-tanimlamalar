/*
 * İşaretleme aracı — arayüz. three.js r147 (klasik, file:// ile açılır), core.js, lejant.js.
 */
(function () {
  "use strict";
  const LEJ = window.LEJANT;
  const C = window.Core;
  const BASE = [0.93, 0.9, 0.84]; // boyasız diş rengi
  const AUTOSAVE_KEY = "isaretleme:otomatik";
  const LINE_OFFSET = 0.03; // mm — çizgi yüzeyin hemen üstünde dursun

  const $ = (id) => document.getElementById(id);
  const hexToRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  let labelRgb = [];
  const syncColors = () => (labelRgb = LEJ.map((l) => hexToRgb(l.renk)));
  syncColors();

  const state = {
    teeth: [],
    cur: -1,
    tool: "gezin", // gezin | firca | silgi | cizgi
    label: 0, // 1 tabanlı lejant sırası
    radius: 0.6,
    drawing: null, // çizilmekte olan çizgi
    painting: false,
    stroke: null,
    history: [],
    dirtySinceDownload: false,
    // katman başına gösterilen bitler (0–31), dişler arasında korunur
    visible: { exo: new Set(), oto: new Set() },
    exoNames: {}, // exocad bitlerine verilen anlamlar: "00000800" → "Servikal hat"
    autoNames: {}, // otomatik (Claude) bit → ad, paketten
  };

  // ---------------------------------------------------------------- sahne
  const canvas = $("view");
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  // Telefonlarda yoğunluk 3 olabilir; büyük çizim yüzeyi bellek taşırıp sekmeyi çökertir → sınırla.
  const MAX_DPR = 2, MAX_BUFFER = 4096;
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    setStatus("3B görünüm kayboldu (cihaz belleği yetmedi). İşaretlemeler tarayıcıda kayıtlı; sayfayı yenileyin.");
  });
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xf3f3f1);
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 5000);
  scene.add(camera);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x777777, 0.75));
  const headLight = new THREE.DirectionalLight(0xffffff, 0.55);
  headLight.position.set(0.5, 0.8, 1);
  camera.add(headLight);
  let controls = null;
  /** OrbitControls kameranın "yukarı"sını yalnız kurulurken okur → yukarı değişince yeniden kur. */
  function makeControls() {
    if (controls) controls.dispose();
    controls = new THREE.OrbitControls(camera, canvas);
    controls.enableDamping = true;
    if (typeof setMouseButtons === "function" && state) setMouseButtons();
  }
  makeControls();

  let mesh = null;
  let colorAttr = null;
  const linesGroup = new THREE.Group();
  scene.add(linesGroup);
  const cursor = new THREE.Mesh(
    new THREE.RingGeometry(0.92, 1, 48),
    new THREE.MeshBasicMaterial({ color: 0x000000, side: THREE.DoubleSide, transparent: true, opacity: 0.75, depthTest: false })
  );
  cursor.visible = false;
  cursor.renderOrder = 10;
  scene.add(cursor);

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_DPR, MAX_BUFFER / Math.max(w, h, 1)));
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(h, 1);
    camera.updateProjectionMatrix();
  }
  window.addEventListener("resize", resize);
  if (window.ResizeObserver) new ResizeObserver(resize).observe(canvas); // düzen değişince (mobil adres çubuğu vb.)
  (function loop() {
    requestAnimationFrame(loop);
    controls.update();
    renderer.render(scene, camera);
  })();

  let spaceDown = false; // Mac dokunmatik yüzey: boşluk basılıyken sol sürükle = döndür
  function setMouseButtons() {
    if (state.tool === "gezin" || spaceDown) {
      controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
      controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    } else {
      // sol tık işaretlemeye ayrılır; sağ sürükle döndürür (Shift+sağ: kaydır)
      controls.mouseButtons = { LEFT: -1, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
      // dokunmatik: tek parmak işaretler (döndürmesin), iki parmak yakınlaştır/kaydır
      controls.touches = { ONE: -1, TWO: THREE.TOUCH.DOLLY_PAN };
    }
  }

  // ---------------------------------------------------------------- dosya yükleme
  async function loadFiles(files) {
    const meshes = [...files].filter((f) => /\.(stl|obj)$/i.test(f.name));
    if (!meshes.length) return alert("STL ya da OBJ dosyası bulunamadı.");
    setStatus(`${meshes.length} dosya okunuyor…`);
    for (const f of meshes) {
      const path = f.webkitRelativePath || f.name;
      if (state.teeth.some((t) => t.path === path)) continue;
      try {
        const m = /\.obj$/i.test(f.name) ? C.parseOBJ(await f.text()) : C.weld(C.parseSTL(await f.arrayBuffer()));
        const { positions, index } = m;
        state.teeth.push({
          path, id: C.parseToothId(path), positions, index, exocadLabels: m.vertexLabels || null,
          labels: new Uint8Array(positions.length / 3), lines: [], done: false, note: "",
        });
      } catch (e) {
        alert(`${path}: ${e.message}`);
      }
    }
    finishLoading();
  }

  function finishLoading() {
    const jawOrder = { ust: 0, alt: 1, null: 2 };
    const current = cur(); // sıralama sonrası seçili diş aynı kalsın
    // FDI varsa FDI sırası (11–17, 21–27, …); yoksa çene + numara
    state.teeth.sort((a, b) => ((a.id.fdi || 999) - (b.id.fdi || 999)) || (jawOrder[a.id.jaw] - jawOrder[b.id.jaw]) || ((a.id.no || 9) - (b.id.no || 9)) || a.path.localeCompare(b.path));
    if (current) state.cur = state.teeth.indexOf(current);
    restoreAutosave();
    renderToothList();
    if (state.cur < 0 && state.teeth.length) selectTooth(0);
    setStatus(`${state.teeth.length} diş yüklü.`);
  }

  $("open-files").addEventListener("change", (e) => loadFiles(e.target.files));
  $("open-folder").addEventListener("change", (e) => loadFiles(e.target.files));
  document.body.addEventListener("dragover", (e) => e.preventDefault());
  document.body.addEventListener("drop", (e) => {
    e.preventDefault();
    if (e.dataTransfer.files.length) loadFiles(e.dataTransfer.files);
  });

  // ---------------------------------------------------------------- diş seçimi / çizim
  function cur() {
    return state.teeth[state.cur];
  }

  function selectTooth(i) {
    finishLine();
    state.cur = i;
    const t = cur();
    if (mesh) {
      scene.remove(mesh);
      mesh.geometry.dispose();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(t.positions, 3));
    g.setIndex(new THREE.BufferAttribute(t.index, 1));
    colorAttr = new THREE.BufferAttribute(new Float32Array(t.positions.length), 3);
    g.setAttribute("color", colorAttr);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0 }));
    scene.add(mesh);
    for (let k = 0; k < t.labels.length; k++) setVertexColor(k);
    colorAttr.needsUpdate = true;
    if (t.dirs) toothView("labial"); else fitView([0, 0, 1]);
    $("tooth-views").hidden = !t.dirs;
    rebuildLines();
    renderToothList();
    renderLegend();
    renderLines();
    renderLayers();
    $("tooth-title").textContent = C.toothTitle(t.id);
    $("tooth-path").textContent = t.path;
    $("tooth-done").checked = t.done;
    $("tooth-note").value = t.note;
  }

  /** Dişin kendi yönleriyle bakış (kütüphane paketinden): labial, okluzal, mezyal, distal, lingual. */
  function toothView(name) {
    const t = cur();
    if (!t || !t.dirs) return;
    const V = (k) => new THREE.Vector3(...t.dirs[k]);
    const occ = V("okluzal"), lab = V("labial"), mez = V("mezyal");
    const sup = t.id.jaw === "alt" ? occ.clone() : occ.clone().negate(); // kafaya doğru
    const views = {
      labial: [lab, sup], lingual: [lab.clone().negate(), sup],
      mezyal: [mez, sup], distal: [mez.clone().negate(), sup],
      okluzal: [occ, lab], // oklüzalden; labial ekranın üstünde
    };
    const [dir, up] = views[name];
    fitView([dir.x, dir.y, dir.z], up);
  }
  document.querySelectorAll("[data-tv]").forEach((b) => b.addEventListener("click", () => toothView(b.dataset.tv)));

  function fitView(dir, up) {
    if (!mesh) return;
    const s = mesh.geometry.boundingSphere;
    // kamera "yukarı"sı sabit (+Y; OrbitControls bunu yalnız başta okur). Tam ±Y bakışında
    // tekillik olmasın diye çok küçük bir z bileşeni eklenir.
    const v = new THREE.Vector3(...dir);
    if (up) {
      camera.up.copy(up).normalize();
    } else {
      camera.up.set(0, 1, 0);
      if (Math.abs(v.y) > 0.99) v.z = 1e-3;
    }
    makeControls();
    // diş ekrana sığsın: uzaklık = yarıçap / sin(görüş açısının yarısı), biraz pay
    const dist = (s.radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2))) * 1.15;
    const d = v.normalize().multiplyScalar(dist);
    controls.target.copy(s.center);
    camera.position.copy(s.center).add(d);
    camera.near = s.radius / 50;
    camera.far = s.radius * 50;
    camera.updateProjectionMatrix();
    controls.update();
  }
  document.querySelectorAll("[data-view]").forEach((b) =>
    b.addEventListener("click", () => fitView(b.dataset.view.split(",").map(Number)))
  );

  function setVertexColor(k) {
    const t = cur();
    const lab = t.labels[k];
    let c = BASE;
    if (lab) c = labelRgb[lab - 1]; // hekimin boyası her zaman önde
    else {
      outer: for (const key of LAYER_ORDER) {
        const L = LAYERS[key], vis = state.visible[key], arr = t[L.field];
        if (!vis.size || !arr || !arr[k]) continue;
        for (const b of vis) if ((arr[k] >>> b) & 1) { c = L.color(b); break outer; }
      }
    }
    colorAttr.setXYZ(k, c[0], c[1], c[2]);
  }

  function recolorAll() {
    const t = cur();
    if (!t || !colorAttr) return;
    for (let k = 0; k < t.labels.length; k++) setVertexColor(k);
    colorAttr.needsUpdate = true;
  }

  function rebuildLines() {
    linesGroup.clear();
    const t = cur();
    if (!t) return;
    const r = mesh.geometry.boundingSphere.radius;
    for (const ln of t.lines) {
      const col = new THREE.Color(LEJ[ln.label - 1].renk);
      const pts = ln.points.map((p) => new THREE.Vector3(...p));
      if (pts.length >= 2) {
        const g = new THREE.BufferGeometry().setFromPoints(pts);
        linesGroup.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color: col })));
      }
      for (const p of pts) {
        const s = new THREE.Mesh(new THREE.SphereGeometry(r * 0.012, 10, 8), new THREE.MeshBasicMaterial({ color: col }));
        s.position.copy(p);
        linesGroup.add(s);
      }
    }
  }

  // ---------------------------------------------------------------- araçlar
  function setTool(tool) {
    if (tool !== "cizgi") finishLine();
    state.tool = tool;
    setMouseButtons();
    document.querySelectorAll("[data-tool]").forEach((b) => b.classList.toggle("on", b.dataset.tool === tool));
    cursor.visible = false;
    const help = {
      gezin: "Gezin: sol sürükle döndür, sağ sürükle kaydır, tekerlek yakınlaştır.",
      firca: "Fırça: tıkla/sürükle boyar. Döndürmek: boşluk tuşu basılı + sürükle (ya da sağ sürükle). [ ] boyut.",
      silgi: "Silgi: tıkla/sürükle boyayı siler. Döndürmek: boşluk tuşu basılı + sürükle.",
      cizgi: "Çizgi: tıkla nokta ekle. Enter / çift tık bitirir, Backspace (Mac: delete) son noktayı siler. Döndürmek: boşluk + sürükle.",
    };
    setStatus(help[tool]);
  }
  document.querySelectorAll("[data-tool]").forEach((b) => b.addEventListener("click", () => setTool(b.dataset.tool)));

  function selectLabel(lab) {
    state.label = lab;
    setTool(LEJ[lab - 1].arac === "cizgi" ? "cizgi" : "firca");
    renderLegend();
    renderLayers();
    showHint(lab);
  }

  function showHint(lab) {
    const l = LEJ[lab - 1];
    const el = $("hint");
    el.innerHTML = "";
    const add = (title, text) => {
      if (!text) return;
      const p = document.createElement("p");
      const b = document.createElement("b");
      b.textContent = title;
      p.append(b, " " + text);
      el.appendChild(p);
    };
    add("Ne işaretlenecek:", l.ipucu);
    add("Neden gerekli:", l.neden);
  }

  $("radius").addEventListener("input", (e) => {
    state.radius = +e.target.value;
    $("radius-val").textContent = state.radius.toFixed(1) + " mm";
  });

  // ---------------------------------------------------------------- fare
  const ray = new THREE.Raycaster();
  function pick(ev) {
    if (!mesh) return null;
    const r = canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    return ray.intersectObject(mesh, false)[0] || null;
  }

  function paintAt(p) {
    const t = cur();
    const lab = state.tool === "silgi" ? 0 : state.label;
    for (const k of C.verticesWithin(t.positions, [p.x, p.y, p.z], state.radius)) {
      if (t.labels[k] === lab) continue;
      if (!state.stroke.has(k)) state.stroke.set(k, t.labels[k]);
      t.labels[k] = lab;
      setVertexColor(k);
    }
    colorAttr.needsUpdate = true;
  }

  let downAt = null;
  canvas.addEventListener("pointerdown", (ev) => {
    downAt = [ev.clientX, ev.clientY];
    if (ev.button !== 0 || !mesh || spaceDown) return;
    if (state.tool === "firca" || state.tool === "silgi") {
      if (state.tool === "firca" && !state.label) return setStatus("Önce lejanttan bir yapı seçin.");
      const h = pick(ev);
      if (!h) return;
      state.painting = true;
      state.stroke = new Map();
      paintAt(h.point);
      canvas.setPointerCapture(ev.pointerId);
    }
  });

  canvas.addEventListener("pointermove", (ev) => {
    if (state.tool === "firca" || state.tool === "silgi") {
      const h = pick(ev);
      cursor.visible = !!h;
      if (h) {
        const n = h.face.normal.clone().transformDirection(mesh.matrixWorld);
        cursor.position.copy(h.point).addScaledVector(n, 0.02);
        cursor.lookAt(h.point.clone().add(n));
        cursor.scale.setScalar(state.radius);
        if (state.painting) paintAt(h.point);
      }
    }
  });

  canvas.addEventListener("pointerup", (ev) => {
    if (state.painting) {
      state.painting = false;
      if (state.stroke.size) {
        state.history.push({ type: "paint", tooth: state.cur, changes: state.stroke });
        changed();
      }
      state.stroke = null;
      return;
    }
    const moved = downAt && Math.hypot(ev.clientX - downAt[0], ev.clientY - downAt[1]) > 4;
    if (ev.button === 0 && state.tool === "cizgi" && !moved) addLinePoint(ev);
  });
  canvas.addEventListener("pointerleave", () => (cursor.visible = false));
  window.addEventListener("keyup", (ev) => {
    if (ev.code === "Space" && spaceDown) {
      spaceDown = false;
      setMouseButtons();
      canvas.style.cursor = "";
    }
  });
  window.addEventListener("blur", () => {
    if (spaceDown) { spaceDown = false; setMouseButtons(); canvas.style.cursor = ""; }
  });
  canvas.addEventListener("dblclick", () => finishLine());

  // ---------------------------------------------------------------- çizgi
  function addLinePoint(ev) {
    if (!state.label || LEJ[state.label - 1].arac !== "cizgi") return setStatus("Önce lejanttan bir çizgi yapısı seçin.");
    const h = pick(ev);
    if (!h) return;
    const t = cur();
    if (!state.drawing) {
      state.drawing = { label: state.label, points: [] };
      t.lines.push(state.drawing);
    }
    const n = h.face.normal.clone().transformDirection(mesh.matrixWorld);
    const p = h.point.clone().addScaledVector(n, LINE_OFFSET);
    state.drawing.points.push([p.x, p.y, p.z]);
    state.history.push({ type: "point", tooth: state.cur, line: state.drawing });
    rebuildLines();
    renderLines();
    changed();
  }

  function finishLine() {
    const t = cur();
    if (state.drawing && t) {
      if (state.drawing.points.length < 2) t.lines = t.lines.filter((l) => l !== state.drawing);
      state.drawing = null;
      rebuildLines();
      renderLines();
    }
  }

  // ---------------------------------------------------------------- geri al
  function undo() {
    const h = state.history.pop();
    if (!h) return setStatus("Geri alınacak bir şey yok.");
    if (h.tooth !== state.cur) selectTooth(h.tooth);
    const t = cur();
    if (h.type === "paint") {
      for (const [k, old] of h.changes) {
        t.labels[k] = old;
        setVertexColor(k);
      }
      colorAttr.needsUpdate = true;
    } else if (h.type === "point") {
      h.line.points.pop();
      if (!h.line.points.length) {
        t.lines = t.lines.filter((l) => l !== h.line);
        if (state.drawing === h.line) state.drawing = null;
      }
      rebuildLines();
      renderLines();
    }
    changed();
  }
  $("undo").addEventListener("click", undo);

  window.addEventListener("keydown", (ev) => {
    if (ev.target.tagName === "TEXTAREA" || ev.target.tagName === "INPUT") return;
    if (ev.code === "Space") {
      ev.preventDefault();
      if (!spaceDown) {
        spaceDown = true;
        setMouseButtons();
        canvas.style.cursor = "grab";
      }
      return;
    }
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "z") { ev.preventDefault(); undo(); }
    else if (ev.key === "Enter" || ev.key === "Escape") finishLine();
    else if (ev.key === "Backspace" && state.drawing) {
      ev.preventDefault();
      const last = state.history.length && state.history[state.history.length - 1];
      if (last && last.type === "point" && last.line === state.drawing) undo();
    } else if (ev.key === "[" || ev.key === "]") {
      const r = $("radius");
      r.value = Math.min(+r.max, Math.max(+r.min, state.radius + (ev.key === "]" ? 0.1 : -0.1)));
      r.dispatchEvent(new Event("input"));
    }
  });

  // ---------------------------------------------------------------- paneller
  function toothSummary(t) {
    const painted = new Set();
    for (const v of t.labels) if (v) painted.add(v);
    return `${painted.size} alan, ${t.lines.length} çizgi`;
  }

  function renderToothList() {
    const ul = $("tooth-list");
    ul.innerHTML = "";
    state.teeth.forEach((t, i) => {
      const li = document.createElement("li");
      li.className = (i === state.cur ? "cur " : "") + (t.done ? "done" : "");
      li.innerHTML = `<b>${t.done ? "✓ " : ""}${C.toothTitle(t.id)}</b><small>${toothSummary(t)}</small>`;
      li.title = t.path;
      li.addEventListener("click", () => selectTooth(i));
      ul.appendChild(li);
    });
    $("progress").textContent = `${state.teeth.filter((t) => t.done).length} / ${state.teeth.length} diş tamam`;
  }

  function renderLegend() {
    const t = cur();
    const type = t ? C.toothType(t.id.no) : null;
    const ul = $("legend");
    ul.innerHTML = "";
    LEJ.forEach((l, i) => {
      if (l.silindi || (type && !l.disler.includes(type))) return;
      const li = document.createElement("li");
      li.className = state.label === i + 1 ? "on" : "";
      const used = t && (l.arac === "firca" ? t.labels.includes(i + 1) : t.lines.some((x) => x.label === i + 1));
      const sw = document.createElement("span");
      sw.className = "sw";
      sw.style.background = l.renk;
      const name = document.createElement("span");
      name.textContent = l.ad;
      const info = document.createElement("small");
      info.textContent = (l.ozel ? "hekim ekledi · " : l.duzenlendi ? "düzenlendi · " : "") + (l.arac === "firca" ? "fırça" : "çizgi") + (used ? " · ✓" : "");
      li.append(sw, name, info);
      const edit = document.createElement("button");
      edit.textContent = "✎";
      edit.title = "Bu yapıyı düzenle (ad, renk, araç, dişler, açıklama)";
      edit.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openLabelForm(i + 1);
      });
      const del = document.createElement("button");
      del.textContent = "×";
      del.title = "Bu yapıyı kaldır (yalnız hiç kullanılmadıysa)";
      del.addEventListener("click", (ev) => {
        ev.stopPropagation();
        removeLabel(i + 1);
      });
      li.append(edit, del);
      li.title = [l.ipucu, l.neden && "Neden: " + l.neden].filter(Boolean).join("\n");
      li.addEventListener("click", () => selectLabel(i + 1));
      ul.appendChild(li);
    });
    if (!type && t) ul.insertAdjacentHTML("afterbegin", `<li class="warn">Diş tipi anlaşılamadı — tüm yapılar gösteriliyor</li>`);
  }

  // ---------------------------------------------------------------- hekimin eklediği yapılar
  function labelInUse(lab) {
    return state.teeth.some((t) => t.labels.includes(lab) || t.lines.some((x) => x.label === lab));
  }

  function removeLabel(lab) {
    const l = LEJ[lab - 1];
    if (labelInUse(lab)) {
      return alert(`"${l.ad}" bazı dişlerde kullanılmış. Önce o işaretleri silin (Silgi / çizgi listesinden "sil").`);
    }
    if (!confirm(`"${l.ad}" yapısı listeden kaldırılsın mı?`)) return;
    l.silindi = true; // sıra numaraları bozulmasın diye diziden çıkarılmaz
    if (state.label === lab) state.label = 0;
    renderLegend();
    changed();
  }

  const form = $("label-form");
  const TYPE_CHECKS = ["kesici", "kanin", "premolar", "molar"];
  let editingLabel = 0; // 0 = yeni yapı; >0 = düzenlenen yapının sırası (1 tabanlı)

  /** Formu yeni yapı (lab = 0) ya da mevcut yapıyı düzenlemek için açar. */
  function openLabelForm(lab) {
    editingLabel = lab;
    form.reset();
    form.hidden = false;
    const arac = $("nl-arac");
    if (lab) {
      const l = LEJ[lab - 1];
      $("label-form-title").textContent = `Yapıyı düzenle: ${l.ad}`;
      $("nl-submit").textContent = "Kaydet";
      $("nl-ad").value = l.ad;
      $("nl-renk").value = l.renk;
      arac.value = l.arac;
      TYPE_CHECKS.forEach((k) => ($("nl-" + k).checked = l.disler.includes(k)));
      $("nl-ipucu").value = l.ipucu || "";
      $("nl-neden").value = l.neden || "";
      // kullanılmış yapının aracı değişirse boya/çizgiler anlamsız kalır
      arac.disabled = labelInUse(lab);
      arac.title = arac.disabled ? "Bu yapı kullanıldığı için araç değiştirilemez" : "";
    } else {
      $("label-form-title").textContent = "Yeni yapı";
      $("nl-submit").textContent = "Ekle";
      arac.disabled = false;
      arac.title = "";
      // yeni renk: rastgele ton
      const h = Math.floor(Math.random() * 360);
      const c = new THREE.Color().setHSL(h / 360, 0.65, 0.5);
      $("nl-renk").value = "#" + c.getHexString();
      TYPE_CHECKS.forEach((k) => ($("nl-" + k).checked = true));
    }
    $("nl-ad").focus();
    form.scrollIntoView({ block: "nearest" });
  }

  $("add-label").addEventListener("click", () => {
    if (!form.hidden && !editingLabel) form.hidden = true;
    else openLabelForm(0);
  });
  $("nl-cancel").addEventListener("click", () => (form.hidden = true));
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const item = {
      ad: $("nl-ad").value.trim(),
      renk: $("nl-renk").value,
      arac: $("nl-arac").value,
      disler: TYPE_CHECKS.filter((k) => $("nl-" + k).checked),
      ipucu: $("nl-ipucu").value.trim(),
      neden: $("nl-neden").value.trim(),
      ozel: true,
    };
    const err = C.validateLabel(item);
    if (err) return alert(err);
    if (LEJ.some((l, i) => i + 1 !== editingLabel && !l.silindi &&
                           l.ad.toLocaleLowerCase("tr") === item.ad.toLocaleLowerCase("tr")))
      return alert("Bu adla bir yapı zaten var.");
    if (editingLabel) {
      const l = LEJ[editingLabel - 1];
      if (item.arac !== l.arac && labelInUse(editingLabel)) return alert("Bu yapı kullanıldığı için araç değiştirilemez.");
      Object.assign(l, { ad: item.ad, renk: item.renk, arac: item.arac, disler: item.disler,
                         ipucu: item.ipucu, neden: item.neden });
      if (!l.ozel) l.duzenlendi = true;
      syncColors();
      recolorAll();
      if (cur()) rebuildLines();
      form.hidden = true;
      renderLines();
      renderLayers();
      if (state.label === editingLabel) selectLabel(editingLabel);
      changed();
      setStatus(`"${l.ad}" güncellendi.`);
      editingLabel = 0;
      return;
    }
    if (LEJ.length >= 255) return alert("En fazla 255 yapı tanımlanabilir.");
    item.id = C.makeLabelId(item.ad, LEJ);
    LEJ.push(item);
    syncColors();
    form.hidden = true;
    selectLabel(LEJ.length);
    changed();
    setStatus(`"${item.ad}" eklendi.`);
  });

  // ---------------------------------------------------------------- etiket katmanları (exocad, otomatik)
  // Otomatik (Claude) katmanı için ayırt edilebilir sabit renkler
  const AUTO_COLORS = ["#111111", "#d62728", "#ff7f0e", "#e6c700", "#ff9896", "#1f77b4", "#17becf",
                       "#9467bd", "#e377c2", "#8c564b", "#2ca02c", "#7f7f7f"].map(hexToRgb);
  const LAYERS = {
    exo: { field: "exocadLabels", box: "exo", color: C.bitColor, editable: true,
           empty: "Bu dişte exocad etiketi yok (yalnız exocad toothmodel OBJ dosyalarında bulunur)." },
    oto: { field: "autoLabels", box: "oto", color: (b) => AUTO_COLORS[b % AUTO_COLORS.length], editable: false,
           empty: "Bu dişte otomatik etiket yok (kütüphane paketiyle gelir: symcheck isaretleme-hazirla)." },
  };
  const LAYER_ORDER = ["exo", "oto"]; // gösterimde öncelik (hekim boyası her zaman en önde)

  function renderLayer(key) {
    const L = LAYERS[key];
    const t = cur();
    const box = $(L.box);
    box.innerHTML = "";
    const arr = t && t[L.field];
    if (!arr) {
      box.textContent = L.empty;
      return;
    }
    const n = arr.length;
    const sel = state.label && LEJ[state.label - 1].arac === "firca" ? LEJ[state.label - 1] : null;
    for (const { bit, kod, sayi } of C.bitsPresent(arr)) {
      const row = document.createElement("div");
      row.className = "exo-row";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = state.visible[key].has(bit);
      cb.title = "Dişte göster";
      cb.addEventListener("change", () => {
        if (cb.checked) state.visible[key].add(bit); else state.visible[key].delete(bit);
        recolorAll();
      });
      const sw = document.createElement("span");
      sw.className = "sw";
      sw.style.background = "rgb(" + L.color(bit).map((v) => Math.round(v * 255)).join(",") + ")";
      const code = document.createElement("code");
      code.textContent = L.editable ? kod : "#" + bit;
      code.title = "Yalnız bunu göster";
      code.addEventListener("click", () => {
        LAYER_ORDER.forEach((k2) => (state.visible[k2] = new Set()));
        state.visible[key] = new Set([bit]);
        renderLayers();
        recolorAll();
      });
      const pct = document.createElement("small");
      pct.textContent = ((100 * sayi) / n).toFixed(1) + "%";
      let name;
      if (L.editable) {
        name = document.createElement("input");
        name.type = "text";
        name.placeholder = "anlamı?";
        name.value = state.exoNames[kod] || "";
        name.addEventListener("change", () => {
          const v = name.value.trim();
          if (v) state.exoNames[kod] = v; else delete state.exoNames[kod];
          changed();
        });
      } else {
        name = document.createElement("span");
        name.className = "auto-name";
        name.textContent = state.autoNames[bit] || "#" + bit;
        name.title = name.textContent;
      }
      const imp = document.createElement("button");
      imp.textContent = "→ aktar";
      imp.disabled = !sel;
      imp.title = sel ? `Bu bölgeyi "${sel.ad}" olarak boya (geri alınabilir)` :
        "Önce Yapılar listesinden bir fırça yapısı seçin";
      imp.addEventListener("click", () => importLayer(key, bit));
      row.append(cb, sw, code, pct, name, imp);
      box.appendChild(row);
    }
  }

  function renderLayers() {
    LAYER_ORDER.forEach(renderLayer);
  }
  const renderExo = renderLayers; // eski ad (test kapısı)

  function importLayer(key, bit) {
    const t = cur();
    const lab = state.label;
    const arr = t && t[LAYERS[key].field];
    if (!arr || !lab || LEJ[lab - 1].arac !== "firca") return;
    const changes = new Map();
    for (let k = 0; k < t.labels.length; k++) {
      if (((arr[k] >>> bit) & 1) && t.labels[k] !== lab) {
        changes.set(k, t.labels[k]);
        t.labels[k] = lab;
      }
    }
    if (!changes.size) return setStatus("Aktarılacak yeni nokta yok.");
    state.history.push({ type: "paint", tooth: state.cur, changes });
    recolorAll();
    changed();
    const src = key === "exo" ? C.hex8(2 ** bit) : (state.autoNames[bit] || "#" + bit);
    setStatus(`${src} → "${LEJ[lab - 1].ad}": ${changes.size} nokta boyandı (Ctrl+Z ile geri alınır).`);
  }
  const importExo = (bit) => importLayer("exo", bit);

  for (const key of LAYER_ORDER) {
    $(key + "-none").addEventListener("click", () => {
      state.visible[key] = new Set();
      renderLayer(key);
      recolorAll();
    });
    $(key + "-all").addEventListener("click", () => {
      const arr = cur() && cur()[LAYERS[key].field];
      if (!arr) return;
      state.visible[key] = new Set(C.bitsPresent(arr).map((x) => x.bit));
      renderLayer(key);
      recolorAll();
    });
  }

  function renderLines() {
    const t = cur();
    const ul = $("lines");
    ul.innerHTML = "";
    if (!t) return;
    t.lines.forEach((ln) => {
      const l = LEJ[ln.label - 1];
      const li = document.createElement("li");
      const sw = document.createElement("span");
      sw.className = "sw";
      sw.style.background = l.renk;
      const name = document.createElement("span");
      name.textContent = l.ad + " ";
      const small = document.createElement("small");
      small.textContent = `${ln.points.length} nokta`;
      li.append(sw, name, small);
      const del = document.createElement("button");
      del.textContent = "sil";
      del.addEventListener("click", () => {
        if (!confirm(`"${l.ad}" çizgisi silinsin mi?`)) return;
        t.lines = t.lines.filter((x) => x !== ln);
        state.history = state.history.filter((h) => h.line !== ln);
        if (state.drawing === ln) state.drawing = null;
        rebuildLines();
        renderLines();
        changed();
      });
      li.appendChild(del);
      ul.appendChild(li);
    });
  }

  $("tooth-done").addEventListener("change", (e) => {
    if (!cur()) return;
    cur().done = e.target.checked;
    changed();
  });
  $("tooth-note").addEventListener("input", (e) => {
    if (!cur()) return;
    cur().note = e.target.value;
    changed();
  });
  $("next").addEventListener("click", () => state.teeth.length && selectTooth((state.cur + 1) % state.teeth.length));
  $("prev").addEventListener("click", () => state.teeth.length && selectTooth((state.cur - 1 + state.teeth.length) % state.teeth.length));

  function setStatus(s) {
    $("status").textContent = s;
  }

  // ---------------------------------------------------------------- kayıt
  let autosaveTimer = null;
  function changed() {
    state.dirtySinceDownload = true;
    renderToothList();
    renderLegend();
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(autosave, 800);
  }

  function autosave() {
    const data = { __lejant__: { ids: LEJ.map((l) => l.id), items: LEJ },
                   __exocad__: state.exoNames, __zaman__: new Date().toISOString() };
    for (const t of state.teeth) {
      data[t.path] = { n: t.labels.length, rle: C.rleEncode(t.labels), lines: t.lines, done: t.done, note: t.note };
    }
    try {
      localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(data));
      $("autosave").textContent = "otomatik kayıt " + new Date().toLocaleTimeString("tr-TR");
    } catch (e) {
      $("autosave").textContent = "otomatik kayıt YAPILAMADI — lütfen Kaydet ile dosya indirin";
    }
  }

  function restoreAutosave() {
    let data;
    try {
      data = JSON.parse(localStorage.getItem(AUTOSAVE_KEY) || "{}");
    } catch (e) {
      return;
    }
    const meta = data.__lejant__ || { ids: LEJ.map((l) => l.id), items: [] };
    if (C.mergeLegend(LEJ, meta.items || meta.ozel)) syncColors();
    const remap = C.remapTable(meta.ids, LEJ); // lejant sırası değiştiyse kimlikle eşle
    state.localTime = data.__zaman__ ? new Date(data.__zaman__) : null;
    let n = 0;
    for (const t of state.teeth) {
      const d = data[t.path];
      if (!d || d.n !== t.labels.length || t.labels.some((v) => v) || t.lines.length) continue;
      try {
        t.labels = C.rleDecode(d.rle, d.n).map((v) => remap[v] || 0);
        t.lines = (d.lines || []).map((ln) => ({ ...ln, label: remap[ln.label] || 0 })).filter((ln) => ln.label);
        t.done = !!d.done;
        t.note = d.note || "";
        n++;
      } catch (e) { /* uyuşmayan kayıt atlanır */ }
    }
    if (n) setStatus(`${n} dişin önceki çalışması otomatik kayıttan geri yüklendi.`);
  }

  function currentSave() {
    const meta = { kutuphane: $("library").value.trim(), isaretleyen: $("who").value.trim(),
                   exocadEtiketleri: state.exoNames };
    return { meta, data: C.serialize(state.teeth, LEJ, meta) };
  }

  // ---- sunucuya kayıt (web sürümü: şifreyle açılan GitHub yazma anahtarı varsa)
  let remote = null; // {repo, branch, token}
  let lastSentJson = "";
  let sending = false;

  async function sendToServer(auto = false) {
    if (!remote || sending || !state.teeth.length) return false;
    finishLine();
    const { meta, data } = currentSave();
    const json = JSON.stringify({ ...data, tarih: undefined });
    if (auto && json === lastSentJson) return true; // değişiklik yok
    sending = true;
    $("save").disabled = true;
    setStatus(auto ? "Otomatik olarak sunucuya kaydediliyor…" : "Sunucuya kaydediliyor…");
    try {
      const now = new Date();
      const path = C.remotePath(meta.isaretleyen, now);
      const res = await fetch(`https://api.github.com/repos/${remote.repo}/contents/${path}`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${remote.token}`, Accept: "application/vnd.github+json",
                   "X-GitHub-Api-Version": "2022-11-28" },
        body: JSON.stringify({ message: `işaretleme kaydı: ${meta.isaretleyen || "isimsiz"} ${now.toISOString()}`,
                               content: await C.gzipBase64(JSON.stringify(data)), branch: remote.branch || "main" }),
      });
      if (!res.ok) throw new Error(`sunucu ${res.status}`);
      lastSentJson = json;
      state.dirtySinceDownload = false;
      const t = now.toLocaleTimeString("tr-TR");
      $("autosave").textContent = `sunucuya kaydedildi ${t}`;
      setStatus(`${auto ? "Otomatik kayıt" : "Kaydedildi"}: çalışmanız sunucuya gönderildi (${t}).`);
      return true;
    } catch (e) {
      setStatus(`Sunucuya kaydedilemedi (${e.message}). İnternet bağlantısını kontrol edin; ` +
                `"Bilgisayara indir" ile yedek alabilirsiniz.`);
      if (!auto) alert("Sunucuya kaydedilemedi: " + e.message + "\nLütfen tekrar deneyin ya da \"Bilgisayara indir\" ile yedek alın.");
      return false;
    } finally {
      sending = false;
      $("save").disabled = false;
    }
  }
  /** Girişte: sunucudaki en son kayıt bu tarayıcıdakinden yeniyse (ya da burada iş yoksa) ondan devam et. */
  async function resumeFromServer() {
    const gh = (path) => fetch(`https://api.github.com/repos/${remote.repo}/${path}`, {
      headers: { Authorization: `Bearer ${remote.token}`, Accept: "application/vnd.github+json",
                 "X-GitHub-Api-Version": "2022-11-28" },
    });
    try {
      setStatus("Sunucudaki son kayıt kontrol ediliyor…");
      const tr = await gh(`git/trees/${remote.branch || "main"}?recursive=1`);
      if (!tr.ok) throw new Error(`sunucu ${tr.status}`);
      const latest = C.latestRemote((await tr.json()).tree);
      const localHasWork = state.teeth.some((t) => t.labels.some((v) => v) || t.lines.length || t.done);
      const choice = C.chooseResume(localHasWork, state.localTime, latest && latest.zaman);
      const when = (d) => d.toLocaleString("tr-TR", { dateStyle: "medium", timeStyle: "short" });
      if (choice === "local") {
        setStatus(latest ? `Bu tarayıcıdaki daha yeni çalışmayla devam ediliyor (sunucudaki son kayıt: ${when(latest.zaman)}).`
                         : `"${$("library").value}" kütüphanesi hazır: ${state.teeth.length} diş.`);
        return;
      }
      const bl = await gh(`git/blobs/${latest.sha}`);
      if (!bl.ok) throw new Error(`sunucu ${bl.status}`);
      const saved = JSON.parse(await C.gunzipBase64((await bl.json()).content));
      if (C.mergeLegend(LEJ, saved.lejant)) syncColors();
      Object.assign(state.exoNames, saved.exocad_etiketleri || {});
      C.applySaved(saved, state.teeth, LEJ);
      state.history = [];
      selectTooth(Math.max(state.cur, 0));
      lastSentJson = JSON.stringify({ ...currentSave().data, tarih: undefined });
      state.dirtySinceDownload = false;
      autosave();
      setStatus(`Son kaydınızdan devam ediliyor (${when(latest.zaman)}).`);
    } catch (e) {
      setStatus(`Sunucudaki kayıt okunamadı (${e.message}); bu tarayıcıdaki çalışmayla devam ediliyor.`);
    }
  }

  // kaydedilmemiş değişiklik varsa 5 dakikada bir kendiliğinden gönder
  setInterval(() => { if (remote && state.dirtySinceDownload) sendToServer(true); }, 5 * 60 * 1000);

  $("save").addEventListener("click", () => {
    if (remote) sendToServer(false);
    else downloadSave();
  });
  $("download").addEventListener("click", () => downloadSave());

  function downloadSave() {
    finishLine();
    if (!state.teeth.length) return;
    const { meta, data } = currentSave();
    const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
    const a = document.createElement("a");
    const day = new Date().toISOString().slice(0, 10);
    const lib = (meta.kutuphane || "kutuphane").replace(/[^\w\-]+/g, "_");
    a.href = URL.createObjectURL(blob);
    a.download = `isaretleme_${lib}_${day}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    if (!remote) state.dirtySinceDownload = false;
    setStatus(`Bilgisayara indirildi: ${a.download} (İndirilenler klasörü)`);
  }

  $("load-saved").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const saved = JSON.parse(await f.text());
      if (!state.teeth.length) return alert("Önce diş dosyalarını açın, sonra kaydı yükleyin.");
      if (C.mergeLegend(LEJ, saved.lejant)) syncColors();
      Object.assign(state.exoNames, saved.exocad_etiketleri || {});
      const r = C.applySaved(saved, state.teeth, LEJ);
      if (saved.kutuphane) $("library").value = saved.kutuphane;
      if (saved.isaretleyen) $("who").value = saved.isaretleyen;
      state.history = [];
      selectTooth(Math.max(state.cur, 0));
      changed();
      alert(`${r.uygulanan} diş yüklendi.` +
        (r.bulunamayan.length ? `\nAçık olmayan dişler: ${r.bulunamayan.join(", ")}` : "") +
        (r.eslesmeyen_nokta ? `\nEşleşmeyen ${r.eslesmeyen_nokta} boya noktası (dosya değişmiş olabilir).` : ""));
    } catch (err) {
      alert("Kayıt okunamadı: " + err.message);
    }
    e.target.value = "";
  });

  window.addEventListener("beforeunload", (e) => {
    if (state.dirtySinceDownload) {
      e.preventDefault();
      e.returnValue = "";
    }
  });

  // ---------------------------------------------------------------- test kapısı (arayüzde görünmez)
  // Başsız tarayıcı testleri dosya açma/fare olmadan akışı sürebilsin diye.
  window.Isaretleme = {
    state, loadFiles, loadBundledLibrary, selectTooth, selectLabel, setTool, undo, finishLine,
    paint(p) { state.stroke = new Map(); paintAt(new THREE.Vector3(...p));
               state.history.push({ type: "paint", tooth: state.cur, changes: state.stroke }); state.stroke = null; changed(); },
    serialize: () => C.serialize(state.teeth, LEJ, { exocadEtiketleri: state.exoNames }),
    sendToServer, resumeFromServer, hasRemote: () => !!remote,
    importExo, renderExo, importLayer, renderLayers,
  };

  /** index.html'in yanında kutuphane.js (window.KUTUPHANE) varsa dişleri kendiliğinden yükler. */
  async function loadBundledLibrary() {
    const K = window.KUTUPHANE;
    if (!K || !K.disler) return;
    setStatus(`"${K.ad}" kütüphanesi yükleniyor (${K.disler.length} diş)…`);
    for (const d of K.disler) {
      if (state.teeth.some((t) => t.path === d.dosya)) continue;
      try {
        const m = await C.unpackTooth(d.veri);
        state.teeth.push({
          path: d.dosya, id: C.parseToothId(d.dosya), positions: m.positions, index: m.index,
          exocadLabels: m.vertexLabels.some((v) => v) ? m.vertexLabels : null,
          autoLabels: d.oto ? await C.unpackU32(d.oto) : null,
          dirs: d.yon || null,
          labels: new Uint8Array(m.positions.length / 3), lines: [], done: false, note: "",
        });
      } catch (e) {
        alert(`${d.dosya}: paket okunamadı (${e.message})`);
      }
    }
    if (!$("library").value) $("library").value = K.ad || "";
    for (const it of K.oto_etiketler || []) state.autoNames[it.bit] = it.ad;
    for (const w of K.uyarilar || []) console.warn(w);
    finishLoading();
    setStatus(`"${K.ad}" kütüphanesi hazır: ${state.teeth.length} diş.`);
  }

  // ---------------------------------------------------------------- başlangıç
  try {
    const saved = JSON.parse(localStorage.getItem(AUTOSAVE_KEY) || "{}");
    const meta = saved.__lejant__ || null;
    if (meta && C.mergeLegend(LEJ, meta.items || meta.ozel)) syncColors();
    if (saved.__exocad__) Object.assign(state.exoNames, saved.__exocad__);
  } catch (e) { /* bozuk otomatik kayıt yok sayılır */ }
  resize();
  setTool("gezin");
  renderLegend();
  setStatus("Başlamak için diş STL dosyalarını ya da klasörünü açın (sürükle-bırak da olur).");
  let libraryDownload = null; // web sürümü: şifreli ikili kütüphanenin indirilmesi (şifre beklenirken başlar)
  if (window.KUTUPHANE_SIFRELI_META && !window.KUTUPHANE) {
    libraryDownload = downloadLibrary(window.KUTUPHANE_SIFRELI_META);
    libraryDownload.catch(() => {}); // hata şifre girilince gösterilir
    // aşağıda tanımlanan const'lar (keyStore…) hazır olsun diye betik bitince çalışır
    Promise.resolve().then(askPassword);
  } else loadBundledLibrary();

  /** Şifreli kütüphaneyi indirir: önce CDN (hızlı), olmazsa aynı sunucu; ilerlemeyi şifre ekranında gösterir. */
  async function downloadLibrary(meta) {
    const show = (t) => ($("gate-progress").textContent = t);
    const mb = (n) => (n / 1e6).toFixed(1);
    const urls = [meta.cdn, meta.dosya].filter(Boolean);
    let lastErr = null;
    for (const url of urls) {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const total = meta.boyut || +res.headers.get("content-length") || 0;
        const reader = res.body.getReader();
        const parts = [];
        let got = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          parts.push(value);
          got += value.length;
          show(`Kütüphane indiriliyor: ${mb(got)} / ${mb(total)} MB`);
        }
        const out = new Uint8Array(got);
        let o = 0;
        for (const p of parts) { out.set(p, o); o += p.length; }
        if (meta.boyut && got !== meta.boyut) throw new Error("eksik indirildi");
        show("Kütüphane indirildi ✓");
        return out;
      } catch (e) {
        lastErr = e;
        show("Yedek sunucu deneniyor…");
      }
    }
    show("Kütüphane indirilemedi: " + (lastErr ? lastErr.message : "?") + " — sayfayı yenileyin");
    throw lastErr || new Error("indirilemedi");
  }

  // ---------------------------------------------------------------- "bu tarayıcıda hatırla"
  // Şifre saklanmaz: şifreden türetilen, dışa aktarılamaz WebCrypto anahtarları IndexedDB'de durur.
  // Kimlik = bu yayının iv'si → site yeni paketle yayınlanırsa eski anahtar kullanılmaz, şifre yeniden sorulur.
  const keyStore = (() => {
    const open = () => new Promise((res, rej) => {
      const r = indexedDB.open("isaretleme", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("anahtar");
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const run = async (mode, fn) => {
      const db = await open();
      return new Promise((res, rej) => {
        const tx = db.transaction("anahtar", mode);
        const req = fn(tx.objectStore("anahtar"));
        tx.oncomplete = () => { db.close(); res(req && req.result); };
        tx.onerror = tx.onabort = () => { db.close(); rej(tx.error); };
      });
    };
    return {
      get: () => run("readonly", (st) => st.get("v1")),
      set: (v) => run("readwrite", (st) => st.put(v, "v1")),
      clear: () => run("readwrite", (st) => st.delete("v1")),
    };
  })();
  const libEnc = () => window.KUTUPHANE_SIFRELI_META || window.KUTUPHANE_SIFRELI;
  const buildId = () => libEnc().iv;

  async function deriveKeys(password) {
    const enc = libEnc();
    const keys = { kimlik: buildId(), lib: await C.deriveKey(password, enc.tuz, enc.tur), kayit: null };
    if (window.KAYIT_SIFRELI) keys.kayit = await C.deriveKey(password, window.KAYIT_SIFRELI.tuz, window.KAYIT_SIFRELI.tur);
    return keys;
  }

  /** Anahtarlarla kütüphaneyi (ve kayıt erişimini) açar, dişleri yükler. Anahtar yanlışsa "Şifre yanlış". */
  async function unlockWith(keys, afterDecrypt) {
    if (libraryDownload) {
      $("gate-msg").textContent = "Kütüphane inmesi bekleniyor…";
      const cipher = await libraryDownload;
      $("gate-msg").textContent = "Açılıyor…";
      window.KUTUPHANE = C.parseContainer(await C.decryptBytesWithKey(window.KUTUPHANE_SIFRELI_META, keys.lib, cipher));
    } else {
      window.KUTUPHANE = await C.decryptLibraryWithKey(window.KUTUPHANE_SIFRELI, keys.lib);
    }
    if (window.KAYIT_SIFRELI) {
      remote = await C.decryptLibraryWithKey(window.KAYIT_SIFRELI, keys.kayit);
      $("save").textContent = "Kaydet (sunucuya gönder)";
      $("download").hidden = false;
    }
    if (afterDecrypt) await afterDecrypt(); // ör. anahtarı sakla — yükleme/sunucu beklenmeden
    $("gate-msg").textContent = "";
    $("gate").hidden = true;
    $("forget").hidden = false;
    await loadBundledLibrary();
    if (remote) await resumeFromServer();
  }

  $("forget").addEventListener("click", async () => {
    if (!confirm("Bu tarayıcı şifreyi unutsun mu? Bir dahaki açılışta şifre yeniden sorulur.\n(İşaretlemeleriniz silinmez.)")) return;
    try { await keyStore.clear(); } catch (e) { /* depo yoksa unutulacak bir şey de yok */ }
    setStatus("Bu tarayıcı şifreyi unuttu; bir dahaki açılışta şifre sorulacak.");
  });

  /** Web sürümü: kayıtlı anahtar varsa onunla açar; yoksa şifre sorar, tarayıcıda çözer, yükler. */
  async function askPassword() {
    const gate = $("gate");
    const form = $("gate-form");
    const showForm = (on) => {
      for (const el of form.querySelectorAll("#gate-pw, #gate-btn, #gate-remember-row")) el.hidden = !on;
      if (on) $("gate-pw").focus();
    };
    gate.hidden = false;
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const btn = $("gate-btn");
      btn.disabled = true;
      $("gate-msg").textContent = "Açılıyor…";
      try {
        const keys = await deriveKeys($("gate-pw").value);
        $("gate-pw").value = ""; // şifre sayfada kalmasın
        const remember = $("gate-remember").checked;
        await unlockWith(keys, async () => {
          try {
            if (remember) await keyStore.set(keys);
            else await keyStore.clear();
          } catch (e) { console.warn("anahtar saklanamadı", e); }
        });
      } catch (e) {
        $("gate-msg").textContent = e.message === "Şifre yanlış" ? "Şifre yanlış, tekrar deneyin." : "Açılamadı: " + e.message;
        btn.disabled = false;
        $("gate-pw").select();
      }
    });

    let saved = null;
    try { saved = await keyStore.get(); } catch (e) { /* IndexedDB yok/kapalı → şifre sorulur */ }
    if (saved && saved.kimlik === buildId() && saved.lib) {
      showForm(false);
      $("gate-msg").textContent = "Bu tarayıcıda kayıtlı anahtarla açılıyor…";
      try {
        await unlockWith(saved);
        return;
      } catch (e) {
        if (e.message === "Şifre yanlış") {
          try { await keyStore.clear(); } catch (e2) {}
          $("gate-msg").textContent = "Kayıtlı anahtar artık geçerli değil; şifreyi girin.";
        } else {
          $("gate-msg").textContent = "Açılamadı: " + e.message;
        }
      }
    } else if (saved) {
      try { await keyStore.clear(); } catch (e) {} // eski yayına ait anahtar
    }
    showForm(true);
  }
})();
