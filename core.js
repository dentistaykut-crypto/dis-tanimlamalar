/*
 * İşaretleme aracı — tarayıcıdan bağımsız çekirdek (Node ile test edilir).
 * STL okuma, köşe birleştirme, diş kimliği/tipi, fırça seçimi, kayıt biçimi.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.Core = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // ---------------------------------------------------------------- STL

  /** STL (binary ya da ASCII) → üçgen köşeleri, Float32Array (9 sayı / üçgen). */
  function parseSTL(buffer) {
    const dv = new DataView(buffer);
    if (buffer.byteLength >= 84) {
      const n = dv.getUint32(80, true);
      if (84 + n * 50 === buffer.byteLength) {
        const out = new Float32Array(n * 9);
        for (let i = 0; i < n; i++) {
          const base = 84 + i * 50 + 12; // normal atlanır
          for (let k = 0; k < 9; k++) out[i * 9 + k] = dv.getFloat32(base + k * 4, true);
        }
        return out;
      }
    }
    const text = new TextDecoder().decode(buffer);
    const nums = [];
    const re = /vertex\s+([-+\deE.]+)\s+([-+\deE.]+)\s+([-+\deE.]+)/g;
    let m;
    while ((m = re.exec(text)) !== null) nums.push(+m[1], +m[2], +m[3]);
    if (nums.length === 0 || nums.length % 9 !== 0) throw new Error("STL okunamadı (binary de ASCII de değil)");
    return new Float32Array(nums);
  }

  /**
   * OBJ (metin) → {positions, index, vertexLabels}. Çokgen yüzler üçgenlenir.
   * exocad "toothmodel" OBJ'lerinde köşe satırları arasında "g … LLxxxxxxxx" grupları vardır:
   * sonraki köşelerin etiket bitleri (32 bit). Bunlar vertexLabels'a (Uint32Array) yazılır.
   */
  function parseOBJ(text) {
    const pos = [];
    const vlab = [];
    const idx = [];
    let lab = 0;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (line.startsWith("v ")) {
        const p = line.split(/\s+/);
        pos.push(+p[1], +p[2], +p[3]);
        vlab.push(lab);
      } else if (line.startsWith("f ")) {
        const p = line.split(/\s+/).slice(1).map((t) => {
          const k = parseInt(t.split("/")[0], 10);
          return k < 0 ? pos.length / 3 + k : k - 1;
        });
        for (let i = 1; i + 1 < p.length; i++) idx.push(p[0], p[i], p[i + 1]);
      } else if (line.startsWith("g ")) {
        const m = line.match(/LL([0-9a-fA-F]{8})/);
        lab = m ? parseInt(m[1], 16) >>> 0 : 0;
      }
    }
    if (!pos.length || !idx.length) throw new Error("OBJ okunamadı (köşe ya da yüz yok)");
    return { positions: new Float32Array(pos), index: new Uint32Array(idx), vertexLabels: new Uint32Array(vlab) };
  }

  /**
   * symcheck isaretleme-hazirla paketindeki bir diş (base64 + gzip ikili) → {positions, index,
   * vertexLabels}. Biçim: uint32 nV, uint32 nT, float32[3nV], uint32[3nT], uint32[nV].
   */
  async function unpackTooth(b64) {
    const bin = typeof b64 === "string" ? Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) : b64;
    const stream = new Blob([bin]).stream().pipeThrough(new DecompressionStream("gzip"));
    const buf = await new Response(stream).arrayBuffer();
    const dv = new DataView(buf);
    const nv = dv.getUint32(0, true), nt = dv.getUint32(4, true);
    let o = 8;
    const positions = new Float32Array(buf.slice(o, o + nv * 12)); o += nv * 12;
    const index = new Uint32Array(buf.slice(o, o + nt * 12)); o += nt * 12;
    const vertexLabels = new Uint32Array(buf.slice(o, o + nv * 4));
    return { positions, index, vertexLabels };
  }

  const b64bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

  /**
   * Şifre + tuz + tur → AES-256-GCM anahtarı (PBKDF2-SHA256). Dışa aktarılamaz: tarayıcıda saklanabilir
   * (IndexedDB) ama sayfa onu okuyup dışarı çıkaramaz → "bu tarayıcıda hatırla" şifreyi saklamadan çalışır.
   */
  async function deriveKey(password, tuz, tur) {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: b64bytes(tuz), iterations: tur, hash: "SHA-256" },
      base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  }

  /** Şifreli JSON paketi ({tuz, tur, iv, veri}) anahtarla → nesne. Anahtar yanlışsa "Şifre yanlış". */
  async function decryptLibraryWithKey(enc, key) {
    let plain;
    try {
      plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64bytes(enc.iv) }, key, b64bytes(enc.veri));
    } catch (e) {
      throw new Error("Şifre yanlış");
    }
    return JSON.parse(new TextDecoder().decode(plain));
  }

  /**
   * Şifreli kütüphane paketi (symcheck isaretleme-web) → KUTUPHANE nesnesi.
   * AES-256-GCM, anahtar PBKDF2-SHA256(şifre, tuz, tur). Şifre yanlışsa hata fırlatır.
   */
  async function decryptLibrary(enc, password) {
    return decryptLibraryWithKey(enc, await deriveKey(password, enc.tuz, enc.tur));
  }

  /** Şifreli ikili kütüphane anahtarla → çözülmüş baytlar. */
  async function decryptBytesWithKey(meta, key, cipher) {
    try {
      return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64bytes(meta.iv) }, key, cipher));
    } catch (e) {
      throw new Error("Şifre yanlış");
    }
  }

  /** Şifreli ikili kütüphane (symcheck isaretleme-web, sürüm 2) → çözülmüş baytlar. */
  async function decryptBytes(meta, password, cipher) {
    return decryptBytesWithKey(meta, await deriveKey(password, meta.tuz, meta.tur), cipher);
  }

  /** İkili kap (uint32 başlık boyu + başlık JSON + baytlar) → KUTUPHANE nesnesi (veri/oto bayt dizisi). */
  function parseContainer(bytes) {
    const n = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true);
    const header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + n)));
    let o = 4 + n;
    for (const d of header.disler) {
      d.veri = bytes.subarray(o, o + d.veri_n);
      o += d.veri_n;
      d.oto = d.oto_n ? bytes.subarray(o, o + d.oto_n) : null;
      o += d.oto_n;
      delete d.veri_n;
      delete d.oto_n;
    }
    return header;
  }

  /** Metni gzip'leyip base64'e çevirir (sunucuya kayıt için; GitHub içerik API'si base64 ister). */
  async function gzipBase64(text) {
    const stream = new Blob([new TextEncoder().encode(text)]).stream().pipeThrough(new CompressionStream("gzip"));
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  /** gzip+base64 metin → çözülmüş metin (sunucudaki kaydı okumak için). */
  async function gunzipBase64(b64) {
    const bin = Uint8Array.from(atob(b64.replace(/\s+/g, "")), (c) => c.charCodeAt(0));
    const stream = new Blob([bin]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Response(stream).text();
  }

  /**
   * Depo ağacındaki yollardan en yeni kaydı seçer: kayitlar/<klasör>/<ISO zaman>.json.gz.
   * Dosya adındaki zaman sıralanabilir biçimde (2026-12-18T10-20-30-456Z) → ada göre en büyük = en yeni.
   * Dönüş: {path, sha, zaman (Date)} ya da null.
   */
  function latestRemote(entries) {
    let best = null;
    for (const e of entries || []) {
      const m = /^kayitlar\/[^/]+\/(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.json\.gz$/.exec(e.path);
      if (!m) continue;
      if (!best || m[1] > best.stamp) best = { path: e.path, sha: e.sha, stamp: m[1] };
    }
    if (!best) return null;
    const iso = best.stamp.replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, "T$1:$2:$3.$4Z");
    return { path: best.path, sha: best.sha, zaman: new Date(iso) };
  }

  /**
   * Girişte nereden devam edilecek: "server" | "local".
   * Tarayıcıda iş yoksa sunucu; ikisi de varsa daha yeni olan (tarayıcı zamanı bilinmiyorsa sunucu).
   */
  function chooseResume(localHasWork, localTime, serverTime) {
    if (!serverTime) return "local";
    if (!localHasWork) return "server";
    if (!localTime) return "server";
    return serverTime > localTime ? "server" : "local";
  }

  /** Sunucudaki kayıt dosyasının yolu: kayitlar/<işaretleyen ya da "hekim">/<zaman>.json.gz (her kayıt yeni dosya). */
  function remotePath(who, date) {
    const tr = { ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u", Ç: "c", Ğ: "g", İ: "i", Ö: "o", Ş: "s", Ü: "u" };
    const slug = (who || "").replace(/[çğıöşüÇĞİÖŞÜ]/g, (c) => tr[c]).toLowerCase()
      .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "hekim";
    const ts = date.toISOString().replace(/[:.]/g, "-");
    return `kayitlar/${slug}/${ts}.json.gz`;
  }

  /** Paketteki gzip+base64 uint32 dizisi (ör. otomatik etiketler) → Uint32Array. */
  async function unpackU32(b64) {
    const bin = typeof b64 === "string" ? Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) : b64;
    const stream = new Blob([bin]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Uint32Array(await new Response(stream).arrayBuffer());
  }

  /** Aynı koordinattaki köşeleri birleştirir → {positions, index}. Sıra: ilk görülme sırası. */
  function weld(tri) {
    const map = new Map();
    const pos = [];
    const index = new Uint32Array(tri.length / 3);
    for (let i = 0; i < tri.length; i += 3) {
      const key = tri[i] + "," + tri[i + 1] + "," + tri[i + 2];
      let id = map.get(key);
      if (id === undefined) {
        id = pos.length / 3;
        map.set(key, id);
        pos.push(tri[i], tri[i + 1], tri[i + 2]);
      }
      index[i / 3] = id;
    }
    return { positions: new Float32Array(pos), index };
  }

  // ---------------------------------------------------------------- diş kimliği

  const TYPES = { 1: "kesici", 2: "kesici", 3: "kanin", 4: "premolar", 5: "premolar", 6: "molar", 7: "molar", 8: "molar" };

  /**
   * Dosya yolundan diş kimliği. Örnekler:
   *  "11.stl" → FDI 11;  "upperjaw/3.stl" → üst, no 3;  "lib/lowerjaw/6.eoff.stl" → alt, no 6.
   */
  function parseToothId(path) {
    const p = path.replace(/\\/g, "/").toLowerCase();
    const name = p.split("/").pop().replace(/\.(stl|obj)$/, "").replace(/\.eoff$/, "");
    let jaw = null;
    if (/upper|ust|üst|maxill/.test(p)) jaw = "ust";
    else if (/lower|alt|mandib/.test(p)) jaw = "alt";
    // adda tarih/vaka numarası olabilir ("2026-05-19_00008-003-11-toothmodel_cad"): tek başına
    // duran iki haneli FDI'lerin SONUNCUSU alınır
    const fdiAll = [...name.matchAll(/(?:^|\D)(?=([1-4][1-8])(?:\D|$))/g)];
    if (fdiAll.length) {
      const fdi = +fdiAll[fdiAll.length - 1][1];
      return { jaw: fdi < 30 ? "ust" : "alt", no: fdi % 10, fdi };
    }
    const noMatch = name.match(/(?:^|\D)([1-8])(?:\D|$)/);
    if (noMatch) return { jaw, no: +noMatch[1], fdi: null };
    return { jaw, no: null, fdi: null };
  }

  function toothType(no) {
    return TYPES[no] || null;
  }

  function toothTitle(id) {
    const j = id.jaw === "ust" ? "Üst" : id.jaw === "alt" ? "Alt" : "?";
    if (id.fdi) return `${id.fdi} (${j} ${id.no} — ${toothType(id.no)})`;
    if (id.no) return `${j} ${id.no} — ${toothType(id.no)}`;
    return "tanımsız diş";
  }

  /** Lejanttan bu diş tipine uygun etiketler. */
  function labelsFor(lejant, type) {
    return lejant.filter((l) => !type || l.disler.includes(type));
  }

  // ---------------------------------------------------------------- fırça

  /** center'a `radius` mm içindeki köşe indeksleri (düz mesafe). */
  function verticesWithin(positions, center, radius) {
    const r2 = radius * radius;
    const out = [];
    const [cx, cy, cz] = center;
    for (let i = 0, n = positions.length / 3; i < n; i++) {
      const dx = positions[3 * i] - cx, dy = positions[3 * i + 1] - cy, dz = positions[3 * i + 2] - cz;
      if (dx * dx + dy * dy + dz * dz <= r2) out.push(i);
    }
    return out;
  }

  // ---------------------------------------------------------------- kayıt

  const FORMAT = "symcheck-isaretleme";
  const VERSION = 1;
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const posKey = (x, y, z) => r3(x) + "," + r3(y) + "," + r3(z);

  /**
   * Dişlerin işaretlerini dosyaya yazılacak nesneye çevirir. Boyalar köşe indeksi değil
   * **konum** (mm, 3 ondalık) olarak saklanır: başka bir yazılım aynı STL'yi farklı
   * sırayla okusa da eşleşir.
   */
  function serialize(teeth, lejant, meta = {}) {
    const ids = lejant.map((l) => l.id);
    return {
      format: FORMAT,
      surum: VERSION,
      tarih: meta.tarih || new Date().toISOString(),
      kutuphane: meta.kutuphane || "",
      isaretleyen: meta.isaretleyen || "",
      // exocad köşe etiketi bitlerine verilen anlamlar: {"00000800": "Servikal hat", …}
      exocad_etiketleri: meta.exocadEtiketleri || {},
      // bütün yapılar: hekimin düzenlemeleri (duzenlendi) ve kaldırdıkları (silindi) dahil
      lejant: lejant.map((l) => ({
        id: l.id, ad: l.ad, arac: l.arac, renk: l.renk, disler: l.disler,
        ipucu: l.ipucu || "", neden: l.neden || "", ozel: !!l.ozel,
        silindi: !!l.silindi, duzenlendi: !!l.duzenlendi,
      })),
      disler: teeth.map((t) => {
        const boyalar = {};
        for (let i = 0; i < t.labels.length; i++) {
          const lab = t.labels[i];
          if (!lab) continue;
          const id = ids[lab - 1];
          (boyalar[id] = boyalar[id] || []).push([r3(t.positions[3 * i]), r3(t.positions[3 * i + 1]), r3(t.positions[3 * i + 2])]);
        }
        return {
          dosya: t.path,
          cene: t.id.jaw,
          no: t.id.no,
          fdi: t.id.fdi,
          kose_sayisi: t.positions.length / 3,
          tamam: !!t.done,
          not: t.note || "",
          boyalar,
          cizgiler: t.lines.map((ln) => ({ etiket: ids[ln.label - 1], noktalar: ln.points.map((p) => p.map(r3)) })),
        };
      }),
    };
  }

  /**
   * Kaydı yüklü dişlere uygular (dosya adıyla eşleştirir). Dönüş: {uygulanan, bulunamayan,
   * eslesmeyen_nokta}. labels: 1 tabanlı lejant sırası (0 = boş).
   */
  function applySaved(saved, teeth, lejant) {
    if (!saved || saved.format !== FORMAT) throw new Error("Bu dosya bir işaretleme kaydı değil");
    const idx = new Map(lejant.map((l, i) => [l.id, i + 1]));
    const byPath = new Map(teeth.map((t) => [t.path, t]));
    let applied = 0, missingTeeth = [], unmatched = 0;
    for (const d of saved.disler) {
      const t = byPath.get(d.dosya);
      if (!t) { missingTeeth.push(d.dosya); continue; }
      const lookup = new Map();
      for (let i = 0, n = t.positions.length / 3; i < n; i++) {
        lookup.set(posKey(t.positions[3 * i], t.positions[3 * i + 1], t.positions[3 * i + 2]), i);
      }
      t.labels.fill(0);
      for (const [id, pts] of Object.entries(d.boyalar || {})) {
        const lab = idx.get(id);
        if (!lab) { unmatched += pts.length; continue; }
        for (const p of pts) {
          const vi = lookup.get(posKey(p[0], p[1], p[2]));
          if (vi === undefined) unmatched++;
          else t.labels[vi] = lab;
        }
      }
      t.lines = (d.cizgiler || []).filter((c) => idx.has(c.etiket)).map((c) => ({ label: idx.get(c.etiket), points: c.noktalar }));
      t.done = !!d.tamam;
      t.note = d.not || "";
      applied++;
    }
    return { uygulanan: applied, bulunamayan: missingTeeth, eslesmeyen_nokta: unmatched };
  }

  // ---------------------------------------------------------------- exocad köşe etiketleri

  const hex8 = (b) => (b >>> 0).toString(16).padStart(8, "0");

  /** Etiket dizisinde geçen bitler: [{bit, kod, sayi}] (bit değerine göre sıralı). */
  function bitsPresent(vlabels) {
    const counts = new Array(32).fill(0);
    for (const v of vlabels) {
      if (!v) continue;
      for (let b = 0; b < 32; b++) if ((v >>> b) & 1) counts[b]++;
    }
    const out = [];
    for (let b = 0; b < 32; b++) if (counts[b]) out.push({ bit: b, kod: hex8(2 ** b), sayi: counts[b] });
    return out;
  }

  /** Bit için ayırt edilebilir sabit renk (altın oran adımlı ton) → [r, g, b] 0–1. */
  function bitColor(bit) {
    const h = ((bit * 0.61803398875) % 1) * 360;
    const s = 0.75, l = bit % 2 ? 0.45 : 0.58;
    const f = (n) => {
      const k = (n + h / 30) % 12;
      return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    };
    return [f(0), f(8), f(4)];
  }

  // ---------------------------------------------------------------- hekimin eklediği yapılar

  const TYPE_SET = ["kesici", "kanin", "premolar", "molar"];
  const TR = { ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u", Ç: "c", Ğ: "g", İ: "i", Ö: "o", Ş: "s", Ü: "u" };

  /** Yapı adından kalıcı kimlik: "ozel_" + ascii ad; çakışırsa _2, _3… */
  function makeLabelId(ad, lejant) {
    const base = "ozel_" + (ad.replace(/[çğıöşüÇĞİÖŞÜ]/g, (c) => TR[c]).toLowerCase()
      .replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "yapi");
    const ids = new Set(lejant.map((l) => l.id));
    let id = base, k = 2;
    while (ids.has(id)) id = `${base}_${k++}`;
    return id;
  }

  /** Yeni yapı tanımını doğrular; hata varsa açıklayan metin döner, yoksa null. */
  function validateLabel(l) {
    if (!l.ad || !l.ad.trim()) return "Yapının adı boş olamaz.";
    if (!/^#[0-9a-f]{6}$/i.test(l.renk || "")) return "Renk geçersiz.";
    if (!["firca", "cizgi"].includes(l.arac)) return "Araç fırça ya da çizgi olmalı.";
    if (!Array.isArray(l.disler) || !l.disler.length || !l.disler.every((d) => TYPE_SET.includes(d)))
      return "En az bir diş tipi seçilmeli.";
    return null;
  }

  /**
   * Kayıttaki lejantı mevcut lejanta uygular:
   *  - aynı kimlikli yapı varsa (hazır ya da hekimin) düzenlemeleri ve silindi durumunu alır;
   *  - kimlik yoksa ve hekim yapısıysa (ozel) sona ekler → mevcut etiket sıraları değişmez.
   * Geçersiz tanımlar atlanır. Dönüş: değişen/eklenen yapı sayısı.
   */
  function mergeLegend(lejant, savedItems) {
    const byId = new Map(lejant.map((l) => [l.id, l]));
    let n = 0;
    for (const it of savedItems || []) {
      if (validateLabel(it)) continue;
      const cur = byId.get(it.id);
      if (cur) {
        // yalnız anlamlı alanlar karşılaştırılır (eksik alanın "" ile dolması değişiklik sayılmaz)
        const sig = (l) => JSON.stringify([l.ad, l.renk, l.arac, l.disler, l.ipucu || "", l.neden || "",
                                           !!l.silindi, !!l.duzenlendi]);
        const before = sig(cur);
        Object.assign(cur, { ad: it.ad, renk: it.renk, arac: it.arac, disler: [...it.disler],
                             ipucu: it.ipucu || "", neden: it.neden || "",
                             silindi: !!it.silindi, duzenlendi: !!it.duzenlendi || !!cur.duzenlendi });
        if (sig(cur) !== before) n++;
      } else if (it.ozel && !it.silindi) {
        if (lejant.length >= 255) break; // etiketler Uint8
        const item = { id: it.id, ad: it.ad, renk: it.renk, arac: it.arac, disler: [...it.disler],
                       ipucu: it.ipucu || "", neden: it.neden || "", ozel: true };
        lejant.push(item);
        byId.set(item.id, item);
        n++;
      }
    }
    return n;
  }

  /** Eski lejant sırasındaki etiket numaralarını yeni sıraya çeviren tablo (1 tabanlı; 0 = yok). */
  function remapTable(oldIds, lejant) {
    const now = new Map(lejant.map((l, i) => [l.id, i + 1]));
    return [0, ...oldIds.map((id) => now.get(id) || 0)];
  }

  // ---------------------------------------------------------------- otomatik kayıt (sıkıştırılmış)

  /** Uint8Array etiketleri "değer:tekrar" çiftlerine sıkıştırır (çoğu köşe 0). */
  function rleEncode(arr) {
    const out = [];
    let i = 0;
    while (i < arr.length) {
      let j = i;
      while (j < arr.length && arr[j] === arr[i]) j++;
      out.push(arr[i], j - i);
      i = j;
    }
    return out;
  }

  function rleDecode(pairs, n) {
    const out = new Uint8Array(n);
    let k = 0;
    for (let i = 0; i < pairs.length; i += 2) {
      out.fill(pairs[i], k, k + pairs[i + 1]);
      k += pairs[i + 1];
    }
    if (k !== n) throw new Error("otomatik kayıt bu dosyayla uyuşmuyor");
    return out;
  }

  return { deriveKey, decryptLibraryWithKey, decryptBytesWithKey, gunzipBase64, latestRemote, chooseResume, decryptBytes, parseContainer, gzipBase64, remotePath, decryptLibrary, unpackU32, unpackTooth, bitsPresent, bitColor, hex8, parseSTL, parseOBJ, weld, parseToothId, toothType, toothTitle, labelsFor, verticesWithin, serialize, applySaved,
           rleEncode, rleDecode, makeLabelId, validateLabel, mergeLegend, remapTable, FORMAT };
});
