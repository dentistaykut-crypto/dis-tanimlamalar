/*
 * Lejant: her renk bir anatomik yapı. TASLAK — hekim onayı bekliyor (CLAUDE.md, 2026-12-16).
 * Değiştirmek için yalnız bu dosyayı düzenleyin:
 *   id     : kalıcı kimlik (kayıtlarda bu yazılır; sonradan değiştirmeyin)
 *   ad     : ekranda görünen ad
 *   renk   : #RRGGBB
 *   arac   : "firca" (alan boyama) | "cizgi" (yüzeye çizilen hat)
 *   disler : hangi diş tiplerinde gösterilir — "kesici", "kanin", "premolar", "molar"
 *   ipucu  : hekime kısa açıklama (ne işaretlenecek)
 *   neden  : bu yapı ne için gerekli (hangi ölçümde kullanılacak) — ekranda gösterilir
 */
window.LEJANT = [
  { id: "kontak_mezyal", ad: "Mezyal kontak alanı", renk: "#f2c200", arac: "firca",
    disler: ["kesici", "kanin", "premolar", "molar"], ipucu: "Komşu dişe değen mezyal alanı boyayın.",
    neden: "Dişin mezyal sınırı: kontak–kontak genişlik ve 11/21 kontağının orta hattan sapması." },
  { id: "kontak_distal", ad: "Distal kontak alanı", renk: "#ff7f00", arac: "firca",
    disler: ["kesici", "kanin", "premolar", "molar"], ipucu: "Komşu dişe değen distal alanı boyayın.",
    neden: "Dişin distal sınırı: kontak–kontak genişlik ve karşı dişlerle orta hatta uzaklık karşılaştırması." },
  { id: "kasp_tepesi", ad: "Kasp tepesi", renk: "#e41a1c", arac: "firca",
    disler: ["kanin", "premolar", "molar"], ipucu: "Her kasp tepesini küçük bir lekeyle ayrı ayrı boyayın.",
    neden: "Oklüzal düzlem (bukkal kasp tepelerinden) ve karşı dişlerin kasp seviyesi karşılaştırması." },
  { id: "labial_cikinti", ad: "Labial/bukkal en çıkıntılı bölge", renk: "#377eb8", arac: "firca",
    disler: ["kesici", "kanin", "premolar", "molar"], ipucu: "Height of contour — labial/bukkal yüzün en dışa taşan bölgesi.",
    neden: "Dişin ön-arka konumu (P1'e göre) ve ileride labial hacim kontrolü." },
  { id: "okluzal_fossa", ad: "Oklüzal fossa / santral oluk", renk: "#984ea3", arac: "firca",
    disler: ["premolar", "molar"], ipucu: "Santral fossa ve oluk.",
    neden: "Arka dişte diş merkezi ve bukkal/palatinal tarafın ayrımı (kasp seçiminde yardımcı)." },
  { id: "insizal_kenar", ad: "İnsizal kenar", renk: "#222222", arac: "cizgi",
    disler: ["kesici"], ipucu: "Mezyal köşeden distal köşeye insizal kenar boyunca tıklayın.",
    neden: "İnsizal seviye, kron boyu ve insizal kenar ortası." },
  { id: "servikal_hat", ad: "Servikal hat", renk: "#2ca02c", arac: "cizgi",
    disler: ["kesici", "kanin", "premolar", "molar"], ipucu: "Dişin çevresinde servikal sınır boyunca tıklayın (zenit buradan hesaplanır).",
    neden: "Zenit (hattın en apikal labial noktası), kron boyu ve zenit simetrisi." },
  { id: "line_angle_mezyal", ad: "Mezyal line angle", renk: "#e377c2", arac: "cizgi",
    disler: ["kesici", "kanin"], ipucu: "Önden bakınca görünen mezyal dış hat (insizalden servikale).",
    neden: "Önden görünür genişlik (gülüş analizi) ve diş ekseni eğimi." },
  { id: "line_angle_distal", ad: "Distal line angle", renk: "#bc80bd", arac: "cizgi",
    disler: ["kesici", "kanin"], ipucu: "Önden bakınca görünen distal dış hat (insizalden servikale).",
    neden: "Önden görünür genişlik (gülüş analizi) ve diş ekseni eğimi." },
  { id: "marjinal_sirt", ad: "Marjinal sırt", renk: "#1f3a93", arac: "cizgi",
    disler: ["premolar", "molar"], ipucu: "Mezyal ve distal marjinal sırtı ayrı çizgiler olarak çizin.",
    neden: "Arka dişlerde komşu marjinal sırtların seviye uyumu." },
];
