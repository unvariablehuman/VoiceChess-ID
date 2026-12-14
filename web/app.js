/* VoiceChess-ID - tampilan web. Semua aturan catur & pemahaman perintah ada di server. */
(function () {
  const API = (window.VOICECHESS_API || "http://localhost:7860").replace(/\/+$/, "");
  const $ = (id) => document.getElementById(id);
  const GLYPH = { k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" };
  const START_COUNT = { p: 8, n: 2, b: 2, r: 2, q: 1 };
  const FILES = "abcdefgh";

  let state = null;
  let selected = null;
  let flipped = false;
  let session = null;
  let prevHistLen = 0;
  try { session = localStorage.getItem("vc_session"); } catch (e) { /* mode privat */ }

  // ------------------------------------------------------------ server ----
  async function post(path, body) {
    const res = await fetch(API + path, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.assign({ session }, body || {})),
    });
    if (!res.ok) throw new Error(`Server ${res.status}`);
    return res.json();
  }

  /** source: "load" (awal/papan baru) atau "action" (perintah/klik/suara) */
  function apply(st, source) {
    const grew = st.history.length > prevHistLen;
    state = st;
    notice = "";
    session = st.session;
    try { localStorage.setItem("vc_session", session); } catch (e) { /* abaikan */ }
    selected = null;
    if (source === "load") setParse("–", null);
    else if (st.pending) setParse(arrow(st.pending), "ask");
    else if (grew && st.last_move) setParse(arrow(st.last_move), "ok");
    else if (/^Dibatalkan/.test(st.message || "")) setParse("–", "info");
    else setParse("–", "bad");
    prevHistLen = st.history.length;
    // Giliran bergantian: jeda HANYA setelah langkah benar-benar dijalankan (riwayat bertambah).
    // Konfirmasi Ya/Tidak, langkah tidak sah, atau suara yang diabaikan tidak menambah riwayat.
    if (source === "load") clearPause();
    else if (grew && !st.game_over) setPause();
    // Akhir permainan: papan baru / posisi belum selesai menghapus hasil (termasuk "menyerah" yang
    // hanya diketahui tampilan); posisi selesai dikunci, dialog hanya muncul saat baru saja selesai.
    if (source === "load" && !st.game_over) result = null;
    if (st.game_over && !result) {        // hasil pertama disimpan: message berikutnya bisa berganti
      result = resultFromState(st);
      finishGame(source !== "load");
    }
    render();
  }

  async function act(path, body, source = "action") {
    try { apply(await post(path, body), source); }
    catch (e) { showMessage("Tidak bisa menghubungi server: " + e.message); setServer("off"); }
  }

  /** Status server di header (dan landing). extra = bagian yang disembunyikan di HP, mis. " · Whisper small". */
  function setServer(mode, text, extra = "") {
    const cls = "status" + (mode === "on" ? " on" : mode === "off" ? " off" : "");
    const label = text || (mode === "on" ? "Server online" : mode === "off" ? "Server offline" : "Memuat model…");
    for (const [pill, txt] of [["serverPill", "serverText"], ["lpPill", "lpText"]]) {   // status yang sama di landing
      $(pill).className = cls;
      $(pill).title = label + extra;
      const ex = document.createElement("span");
      ex.className = "st-extra"; ex.textContent = extra;
      $(txt).replaceChildren(document.createTextNode(label), ex);
    }
  }

  // Server di Azure bisa "tidur"; cold start butuh 1-2 menit. Selama itu jangan langsung "Offline".
  const OPENED_AT = Date.now();
  const WAKE_MS = 2 * 60 * 1000;
  function setUnreachable(err) {
    const waking = Date.now() - OPENED_AT < WAKE_MS;
    if (waking) setServer("wait", "Menghubungkan…", " (server sedang bangun, bisa 1–2 menit)");
    else setServer("off");
    if (state === null)   // papan belum termuat: baris pesan ikut status
      showMessage(waking ? "Menunggu server bangun… papan akan muncul sendiri."
                         : "Tidak bisa menghubungi server: " + err.message);
  }

  let loadingState = false;
  function loadState() {
    if (loadingState) return;
    loadingState = true;
    post("/api/state").then((st) => { prevHistLen = st.history.length; apply(st, "load"); })
      .catch((e) => setUnreachable(e))
      .finally(() => { loadingState = false; });
  }

  async function checkHealth() {
    try {
      const h = await (await fetch(API + "/health")).json();
      if (h.model_error) { setServer("off", "Model gagal dimuat"); return; }
      partialOK = h.partial_ready === true;   // server lama tanpa field ini: tanpa transkripsi sementara
      if (h.model_ready) {
        setServer("on", "Server online", ` · Whisper ${h.model}`);
        if (state === null) loadState();   // server baru bangun: papan belum termuat
        if (h.partial_model && !h.partial_ready) setTimeout(checkHealth, 5000);   // model sementara masih dimuat
      }
      else { setServer("wait", `Memuat Whisper ${h.model}…`); setTimeout(checkHealth, 3000); }
    } catch (e) {
      setUnreachable(e);
      setTimeout(checkHealth, 5000);
    }
  }

  // ------------------------------------------------------------ papan ----
  const arrow = (pair) => `${pair[0]} → ${pair[1]}`;
  const lucide = (inner) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${inner}</svg>`;

  // Baris hasil di panel suara: notasi + label berwarna + teks sekunder.
  // kind: null (belum ada hasil) | "ok" | "ask" | "bad" | "info" (mis. konfirmasi dibatalkan)
  let parseText = "–", parseKind = null;
  let notice = "";           // pesan di luar permainan (server tidak terjangkau); dihapus saat state baru datang
  const VERDICT = { ok: "✓ Dijalankan", ask: "Konfirmasi?", bad: "Tidak dikenali", info: "Dibatalkan" };

  function setParse(text, kind) { parseText = text; parseKind = kind; }
  function showMessage(text) { notice = text; paintResult(); }

  /** Teks sekunder di kanan baris hasil. */
  function resultMessage() {
    const msg = (state && state.message) || "";
    if (result) return resultLabel();          // permainan selesai: hasilnya, bukan "silakan bicara"
    if (parseKind !== "ok") return msg;
    if (/Skakmat|Remis/.test(msg)) return msg.slice(msg.indexOf(". ") + 2);   // tanpa uraian langkah
    const who = WARNA[state.turn];
    return (/Skak!/.test(msg) ? "Skak! " : "") + `${who}, silakan bicara`;
  }

  function paintResult() {
    const line = $("vLine"), v = $("parseVerdict"), mv = $("parseMove");
    if (!notice && !parseKind) { line.hidden = true; return; }
    line.hidden = false;
    const msg = notice || resultMessage();
    mv.hidden = !!notice;
    mv.textContent = parseText;
    v.hidden = !!notice || !parseKind;
    if (!v.hidden) { v.textContent = VERDICT[parseKind]; v.className = "verdict " + (parseKind === "info" ? "ask" : parseKind); }
    $("message").textContent = msg;
    // pesan panjang (pertanyaan konfirmasi, alasan ditolak) di baris sendiri, rata kiri
    line.classList.toggle("long", !!notice || parseKind === "ask" || msg.length > 44);
  }

  function fenSquares(fen) {
    const map = {};
    fen.split(" ")[0].split("/").forEach((row, i) => {
      let f = 0;
      for (const ch of row) {
        if (/\d/.test(ch)) { f += +ch; continue; }
        map[FILES[f] + (8 - i)] = ch;
        f++;
      }
    });
    return map;
  }

  function capturedPieces(pieces) {
    const have = {};
    Object.values(pieces).forEach((p) => { have[p] = (have[p] || 0) + 1; });
    const out = [];
    for (const color of ["w", "b"]) {                      // bidak putih yang hilang, lalu hitam
      for (const t of ["q", "r", "b", "n", "p"]) {
        const sym = color === "w" ? t.toUpperCase() : t;
        const lost = Math.max(0, START_COUNT[t] - (have[sym] || 0));
        for (let i = 0; i < lost; i++) out.push({ g: GLYPH[t], color });
      }
    }
    return out;
  }

  function render() {
    if (!state) return;
    const pieces = fenSquares(state.fen);
    const board = $("board");
    board.innerHTML = "";
    const targets = selected ? (state.legal[selected] || []) : [];
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const file = flipped ? FILES[7 - c] : FILES[c];
        const rank = flipped ? r + 1 : 8 - r;
        const name = file + rank;
        const sq = document.createElement("div");
        sq.className = "sq " + ((FILES.indexOf(file) + rank) % 2 === 1 ? "l" : "d");
        if (state.last_move && state.last_move.includes(name)) sq.classList.add("last");
        if (state.pending && state.pending.includes(name)) sq.classList.add("pend");
        if (state.check === name) sq.classList.add("check");
        if (selected === name) sq.classList.add("sel");
        const p = pieces[name];
        if (p) {
          const s = document.createElement("span");
          s.className = "pc " + (p === p.toUpperCase() ? "w" : "b");
          s.textContent = GLYPH[p.toLowerCase()] + "︎";   // paksa simbol teks, bukan emoji
          sq.appendChild(s);
        }
        if (targets.includes(name)) {
          const d = document.createElement("span"); d.className = "dot"; sq.appendChild(d);
        }
        sq.addEventListener("click", () => onSquare(name, p));
        board.appendChild(sq);
      }
    }
    const files = flipped ? [...FILES].reverse() : [...FILES];
    const ranks = flipped ? [1, 2, 3, 4, 5, 6, 7, 8] : [8, 7, 6, 5, 4, 3, 2, 1];
    $("files").innerHTML = files.map((f) => `<span>${f}</span>`).join("");
    $("ranks").innerHTML = ranks.map((r) => `<span>${r}</span>`).join("");

    $("turnText").textContent = `Giliran ${state.turn_text} · langkah ${Math.floor(state.history.length / 2) + 1}`;
    if (!liveText) {
      const t = state.transcript;
      if (!t) setTranscript("", "empty");
      else if (t === "(mouse)") setTranscript("Langkah lewat papan", "partial");
      else setTranscript(t, "final");
    }
    paintResult();
    paintStatus();
    $("confirmRow").hidden = !state.pending;

    const hist = $("history");
    hist.innerHTML = "";
    for (let i = 0; i < state.history.length; i += 2) {
      const li = document.createElement("li");
      li.textContent = state.history[i] + (state.history[i + 1] ? "  ·  " + state.history[i + 1] : "");
      hist.appendChild(li);
    }
    if (!state.history.length) hist.innerHTML = "<li class='muted'>Belum ada langkah</li>";

    const cap = capturedPieces(pieces);
    $("captured").innerHTML = cap.length
      ? cap.map((x) => `<span class="pc-${x.color}">${x.g}︎</span>`).join("") : "–";
    updateLock();
  }

  function onSquare(name, piece) {
    if (!state || state.game_over || result) return;     // papan terkunci setelah permainan selesai
    const mine = piece && ((piece === piece.toUpperCase()) === (state.turn === "w"));
    if (selected && (state.legal[selected] || []).includes(name)) {
      act("/api/move", { from: selected, to: name });
    } else if (mine) {
      selected = selected === name ? null : name;
      render();
    } else {
      selected = null;
      render();
    }
  }

  // --------------------------------------------------------- mikrofon ----
  let mic = null;          // {stream, ctx, proc, src}
  let liveText = false;
  let queue = Promise.resolve();

  // Transkripsi SEMENTARA selagi bicara: tiap ~1 dtk audio ujaran yang sedang berjalan dikirim ke
  // /api/partial (model tiny di server, tanpa menyentuh papan). Hanya untuk tampilan; yang dieksekusi
  // tetap hasil final /api/voice (Whisper small).
  const PARTIAL_EVERY_MS = 1000;
  const PARTIAL_MIN_S = 0.5;
  let partialOK = false;     // server punya model sementara yang siap (dari /health)
  let partialBusy = false;   // masih ada request sementara yang berjalan: jangan kirim lagi
  let partialEpoch = 0;      // naik tiap ujaran mulai/selesai, jeda, mikrofon mati; balasan lama dibuang
  let lastPartialAt = 0;
  let partialText = "";      // teks sementara terakhir untuk ujaran yang sedang berjalan
  const lat = { partial: null, final: null, audio: null };   // detik

  // mode mikrofon: off | ready (mendengarkan, belum bicara) | rec (sedang bicara) | busy | paused
  let micMode = "off";
  const PARTIAL_CAPTION = "Teks abu-abu masih sementara · diperbarui tiap ±1 dtk";

  /** Ganti mode mikrofon. hint (opsional) = keterangan kecil di bawah transkripsi, mis. pesan error. */
  function micState(mode, hint) {
    if (paused && mic && mode !== "off") { mode = "paused"; hint = null; }   // jeda menang atas status lain
    micMode = mode;
    setCaption(hint || "");
    paintStatus();
  }

  /** Baris status (titik + teks) dan gelombang, dari micMode + giliran + hasil permainan. */
  function paintStatus() {
    const who = state ? WARNA[state.turn] : "Putih";
    let ui = "off", text = "Mikrofon mati";
    if (result) text = "Permainan selesai";
    else if (paused && (mic || state)) { ui = "done"; text = `Selesai · Giliran ${who}`; }
    else if (micMode === "busy") { ui = "busy"; text = "Memproses…"; }
    else if (micMode === "ready" || micMode === "rec") { ui = "listen"; text = `Mendengarkan · Giliran ${who}`; }
    $("voiceCard").dataset.mode = ui;
    $("micStatus").textContent = text;
    kickWave();
  }

  // ---- transkripsi besar ----
  /** kind: "empty" (petunjuk) | "partial" (abu-abu, sementara) | "final"; caret = kursor berkedip di akhir. */
  function setTranscript(text, kind, caret = false) {
    const el = $("transcript");
    el.className = "transcript" + (kind === "empty" ? " empty" : kind === "partial" ? " partial" : "");
    el.textContent = kind === "empty" ? "Ucapkan langkah, mis. Pion E2 ke E4" : text;
    if (caret) { const c = document.createElement("span"); c.className = "caret"; el.appendChild(c); }
  }
  function setCaption(text) { $("micHint").textContent = text; $("micHint").hidden = !text; }

  // ---- gelombang suara: level RMS sungguhan dari audio mikrofon (blok yang sudah di-resample) ----
  const WAVE_BARS = [...$("wave").children];
  const WAVE_PROFILE = [0.35, 0.55, 0.75, 0.9, 1, 0.9, 0.75, 0.55, 0.35];
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let levelTarget = 0, level = 0, waveRaf = 0;

  function waveActive() {
    return !!mic && !paused && !result && (micMode === "ready" || micMode === "rec") && !reduceMotion.matches;
  }
  function kickWave() { if (!waveRaf) waveRaf = requestAnimationFrame(waveFrame); }
  function waveFrame(t) {
    if (!waveActive()) {                         // mati / jeda / memproses: titik-titik diam
      WAVE_BARS.forEach((b) => { b.style.height = ""; });
      level = 0; waveRaf = 0;
      return;
    }
    level += (levelTarget - level) * (levelTarget > level ? 0.35 : 0.12);   // naik cepat, turun pelan
    WAVE_BARS.forEach((b, i) => {
      const wobble = 0.75 + 0.25 * Math.sin(t / 130 + i * 1.7);             // variasi kecil antar batang
      b.style.height = (3 + 29 * Math.min(1, level * WAVE_PROFILE[i] * wobble)).toFixed(1) + "px";
    });
    waveRaf = requestAnimationFrame(waveFrame);
  }
  /** dB blok audio -> 0..1, relatif terhadap lantai derau yang diukur Endpointer. */
  function levelFrom(samples, noiseDb) {
    if (!samples.length) return;
    let s = 0;
    for (let i = 0; i < samples.length; i++) s += samples[i] * samples[i];
    const db = 10 * Math.log10(s / samples.length + 1e-10);
    const floor = noiseDb == null ? -65 : noiseDb;
    levelTarget = Math.max(0, Math.min(1, (db - floor - 4) / 26));
  }

  async function startMic() {
    if (result) return;                  // permainan selesai: mikrofon tidak bisa dinyalakan
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      micState("off", "Browser ini tidak mendukung mikrofon (butuh HTTPS atau localhost).");
      return;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) {
      micState("off", "Izin mikrofon ditolak: " + e.message);
      return;
    }
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const rs = new VCAudio.Resampler(ctx.sampleRate);
    // ep & pending disimpan di objek mic supaya bisa diganti baru saat jeda dilepas
    const m = { stream, ctx, proc, src, ep: new VCAudio.Endpointer(), pending: new Float32Array(0) };
    proc.onaudioprocess = (e) => {
      if (paused) { m.pending = new Float32Array(0); levelTarget = 0; return; }   // jeda: stream tetap terbuka, audio dibuang
      const chunk = rs.process(new Float32Array(e.inputBuffer.getChannelData(0)));
      levelFrom(chunk, m.ep.noiseDb);
      m.pending = VCAudio.concat([m.pending, chunk]);
      while (m.pending.length >= VCAudio.BLOCK) {
        const r = m.ep.feed(m.pending.subarray(0, VCAudio.BLOCK));
        m.pending = m.pending.slice(VCAudio.BLOCK);
        if (r === "start") {
          partialEpoch++; partialText = ""; lastPartialAt = performance.now();
          micState("rec"); showLive();
        }
        else if (r && r.audio) {
          partialEpoch++;                      // ujaran selesai: balasan sementara yang masih di jalan diabaikan
          const tEnd = performance.now();      // akhir bicara terdeteksi (setelah 700 ms hening, sama dengan desktop)
          if (r.audio.length / VCAudio.SR < VCAudio.MIN_UTTER_S) { micState("ready"); endLive(); continue; }
          sendVoice(r.audio, tEnd);
        }
      }
      // Tidak dikirim saat sudah hening >= 300 ms: ujaran hampir selesai, dan request yang masih berjalan
      // saat final dikirim hanya berebut CPU server lalu dibuang.
      const quietMs = m.ep.silenceRun * VCAudio.BLOCK * 1000 / VCAudio.SR;
      if (m.ep.speaking && partialOK && !partialBusy && quietMs < 300 &&
          performance.now() - lastPartialAt >= PARTIAL_EVERY_MS)
        sendPartial(m.ep.currentAudio());
    };
    src.connect(proc);
    proc.connect(ctx.destination);       // perlu agar onaudioprocess berjalan (keluarannya hening)
    mic = m;
    levelTarget = 0;
    $("micBtnText").textContent = "Berhenti";
    $("micBtn").classList.add("on");
    micState("ready");
  }

  function stopMic() {
    if (!mic) return;
    clearPause();
    partialEpoch++;                      // tidak ada lagi teks sementara setelah mikrofon mati
    mic.proc.disconnect(); mic.src.disconnect();
    mic.stream.getTracks().forEach((t) => t.stop());
    mic.ctx.close();
    mic = null;
    $("micBtnText").textContent = "Mulai bicara";
    $("micBtn").classList.remove("on");
    micState("off");
    if (liveText) endLive();
  }

  /** Mulai ujaran: transkripsi dikosongkan, kursor berkedip menunggu teks sementara. */
  function showLive() { liveText = true; setTranscript("", "partial", true); }
  function endLive() { liveText = false; if (state) render(); else setTranscript("", "empty"); }

  /** Teks sementara (abu-abu, besar); diganti teks final saat hasil /api/voice datang. */
  function showPartial(text, processing) {
    liveText = true;
    setTranscript(text, "partial", !processing && micMode === "rec");
    setCaption(processing ? "Teks abu-abu masih sementara · menunggu hasil final" : PARTIAL_CAPTION);
  }

  const fmtS = (s) => (s == null ? "–" : s.toFixed(1).replace(".", ",") + " dtk");
  function showLatency() {
    const el = $("latency");
    el.hidden = false;
    el.textContent = `Sementara ${fmtS(lat.partial)} · Final ${fmtS(lat.final)}` +
                     (lat.audio != null ? ` (audio ${fmtS(lat.audio)})` : "");
  }

  function sendPartial(audio) {
    if (paused || result || !mic || audio.length / VCAudio.SR < PARTIAL_MIN_S) return;
    lastPartialAt = performance.now();
    partialBusy = true;
    const epoch = partialEpoch, t0 = performance.now();
    const fd = new FormData();
    fd.append("audio", new Blob([VCAudio.encodeWav(audio)], { type: "audio/wav" }), "sementara.wav");
    fetch(API + "/api/partial", { method: "POST", body: fd })
      .then(async (res) => {
        if (res.status === 404) { partialOK = false; return; }   // server versi lama
        if (res.status === 503) { partialOK = false; setTimeout(checkHealth, 5000); return; }
        if (!res.ok) return;
        const out = await res.json();
        if (out.skipped) return;               // server sibuk: lewati, coba lagi ~1 dtk kemudian
        lat.partial = (performance.now() - t0) / 1000;
        showLatency();
        // Balasan untuk ujaran yang sudah selesai/dibatalkan, atau saat jeda/selesai: abaikan.
        if (epoch !== partialEpoch || paused || result || !mic || !out.text) return;
        partialText = out.text;
        showPartial(out.text, false);
      })
      .catch(() => { /* transkripsi sementara opsional: diam saja kalau gagal */ })
      .finally(() => { partialBusy = false; });
  }

  function sendVoice(audio, tEnd) {
    if (paused || result) return;
    const epoch = pauseEpoch;
    micState("busy");
    liveText = true;
    if (partialText) showPartial(partialText, true);   // teks sementara tetap terlihat
    else setTranscript("…", "partial");
    partialText = "";
    const wav = VCAudio.encodeWav(audio);
    queue = queue.then(async () => {
      // Rekaman yang masih antre saat jeda dipasang (mis. ucapan susulan pemain yang baru jalan)
      // atau saat permainan sudah selesai dibuang, tidak dikirim ke server.
      if (paused || result || epoch !== pauseEpoch) {
        liveText = false;
        if (state) render();
        micState(mic ? "ready" : "off");
        return;
      }
      const fd = new FormData();
      fd.append("audio", new Blob([wav], { type: "audio/wav" }), "perintah.wav");
      if (session) fd.append("session", session);
      try {
        const res = await fetch(API + "/api/voice", { method: "POST", body: fd });
        const out = await res.json();
        if (res.ok && tEnd) {                 // akhir bicara -> hasil final diterima browser
          lat.final = (performance.now() - tEnd) / 1000;
          lat.audio = out.audio_s;
          showLatency();
        }
        liveText = false;
        if (!res.ok) { if (state) render(); micState(mic ? "ready" : "off", out.error || `Server ${res.status}`); return; }
        if (out.ignored || !out.heard) {
          state = out; render();                       // papan tidak berubah
          if (out.heard) setTranscript(out.heard, "partial"); else setTranscript("", "empty");
          micState(mic ? "ready" : "off", out.ignored ? "Suara barusan bukan perintah, diabaikan."
                                                      : "Tidak terdengar jelas, ulangi.");
          return;
        }
        out.transcript = out.heard;                     // tampilkan persis yang didengar Whisper
        apply(out, "action");
        micState(mic ? "ready" : "off");               // waktu Whisper sudah ada di baris latency
      } catch (e) {
        liveText = false;
        if (state) render();
        micState(mic ? "ready" : "off", "Gagal mengirim suara: " + e.message);
        setServer("off");
      }
    });
  }

  // ------------------------------------------- giliran bergantian (2 pemain) ----
  // Satu-satunya cara main: dua pemain bergiliran. Setelah langkah dijalankan, suara dijeda sampai
  // pemain berikutnya menekan "<Warna> Siap" atau Spasi. Di posisi awal Putih langsung boleh bicara.
  let paused = false;
  let pauseEpoch = 0;      // naik tiap jeda dipasang; rekaman dari epoch lama tidak dikirim
  try {
    localStorage.removeItem("vc_two_player");      // sisa versi lama (toggle Mode 2 Pemain)
    localStorage.removeItem("vc_auto_flip");       // sisa versi lama (opsi balik papan otomatis)
  } catch (e) { /* mode privat */ }

  function updatePauseUI() {
    $("handoff").hidden = !paused;
    if (paused && state) {
      const who = state.turn === "b" ? "Hitam" : "Putih";
      $("handoffTurn").textContent = "Giliran " + who;
      $("readyBtn").textContent = who + " siap";
    }
  }

  /** Pasang jeda: suara tidak diproses sampai pemain berikutnya menekan Siap / Spasi. */
  function setPause() {
    paused = true;
    pauseEpoch++;
    partialEpoch++;          // jeda giliran: tidak ada teks sementara sampai pemain berikutnya siap
    liveText = false;
    updatePauseUI();
    micState(mic ? "ready" : "off");
  }

  /** Lepas jeda tanpa efek lain (Papan Baru, mikrofon dimatikan, permainan selesai). */
  function clearPause() {
    if (!paused) return;
    paused = false;
    if (mic) { mic.ep = new VCAudio.Endpointer(); mic.pending = new Float32Array(0); }  // buang potongan audio lama
    updatePauseUI();
    micState(mic ? "ready" : "off");
  }

  /** Pemain berikutnya siap (tombol Siap atau Spasi). */
  function resume() {
    if (!paused) return;
    clearPause();
  }

  $("readyBtn").addEventListener("click", resume);
  document.addEventListener("keydown", (e) => {
    if (!paused || e.code !== "Space" || e.repeat) return;
    const t = e.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
    if (document.querySelector("dialog[open]")) return;
    e.preventDefault();      // cegah Spasi ikut "mengklik" tombol yang sedang fokus
    resume();
  });

  // ---------------------------------------------------- akhir permainan ----
  // result: null selama permainan berjalan; {kind: "mate"|"draw"|"resign", ...} setelah selesai.
  // Skakmat/remis dibaca dari state server; "menyerah" hanya diketahui tampilan.
  let result = null;
  const WARNA = { w: "Putih", b: "Hitam" };
  const RESULT_ICON = {
    // Lucide: trophy, equal, flag
    mate: lucide('<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>'),
    draw: lucide('<line x1="5" x2="19" y1="9" y2="9"/><line x1="5" x2="19" y1="15" y2="15"/>'),
    resign: lucide('<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" x2="4" y1="22" y2="15"/>'),
  };

  /** Hasil dari field state: game_over + check => skakmat (pemenang = yang BUKAN sedang giliran);
   *  game_over tanpa check => remis, alasannya dari message, mis. "Remis (pat)." */
  function resultFromState(st) {
    const moves = Math.ceil(st.history.length / 2);
    if (st.check) {
      const winner = WARNA[st.turn === "w" ? "b" : "w"];
      return { kind: "mate", title: "Skakmat!", text: `${winner} menang`, moves };
    }
    const m = /Remis\s*\(([^)]+)\)/i.exec(st.message || "");
    let reason = m ? m[1].trim() : "permainan berakhir seri";
    if (/diklaim/i.test(st.message || "")) reason = "pengulangan posisi / aturan 50 langkah";
    return { kind: "draw", title: "Remis", text: reason.charAt(0).toUpperCase() + reason.slice(1), moves };
  }

  /** Kunci papan, matikan mikrofon, lalu (opsional) tampilkan dialog hasil. */
  function finishGame(showDialog) {
    stopMic();
    clearPause();
    selected = null;
    if (showDialog) showResult();
  }

  function showResult() {
    if (!result) return;
    $("resultIcon").innerHTML = RESULT_ICON[result.kind];
    $("resultIcon").className = "res-icon " + result.kind;
    $("resultTitle").textContent = result.title;
    $("resultText").textContent = result.text;
    $("resultSub").textContent = result.moves ? `dalam ${result.moves} langkah` : "";
    if (!$("resultDialog").open) $("resultDialog").showModal();
    $("resView").focus({ preventScroll: true });
  }

  /** Hasil singkat, mis. "Hitam menang", "Putih menang (Hitam menyerah)", "Remis (pat)". */
  function resultLabel() {
    return result.kind === "draw" ? `Remis (${result.text.toLowerCase()})` : result.text;
  }

  /** Status kunci tampilan: dipanggil setiap render. */
  function updateLock() {
    const over = !!result;
    $("gameCard").classList.toggle("over", over);
    $("resultBanner").hidden = !over;
    if (over) $("bannerText").textContent = "Permainan selesai: " + resultLabel();
    $("typeInput").disabled = over;
    $("micBtn").disabled = over;
    $("resignBtn").disabled = over || !state || !state.history.length;
  }

  function newGame() {
    ["resultDialog", "resignDialog", "histDialog"].forEach((id) => { if ($(id).open) $(id).close(); });
    result = null;
    prevHistLen = 0;
    act("/api/new", {}, "load");
  }

  function askResign() {
    if (!state || result || !state.history.length) return;
    $("resignTitle").textContent = `Yakin ${WARNA[state.turn]} menyerah?`;
    $("resignDialog").showModal();
    $("resignNo").focus({ preventScroll: true });
  }

  function resign() {
    $("resignDialog").close();
    if (!state || result || !state.history.length) return;
    const loser = WARNA[state.turn], winner = WARNA[state.turn === "w" ? "b" : "w"];
    result = { kind: "resign", title: "Menyerah", text: `${winner} menang (${loser} menyerah)`,
               moves: Math.ceil(state.history.length / 2) };
    finishGame(true);
    render();
  }

  $("resignBtn").addEventListener("click", askResign);
  $("resignYes").addEventListener("click", resign);
  $("resignNo").addEventListener("click", () => $("resignDialog").close());
  $("resAgain").addEventListener("click", newGame);
  $("bannerAgain").addEventListener("click", newGame);
  $("resView").addEventListener("click", () => $("resultDialog").close());
  $("resHist").addEventListener("click", () => $("histDialog").showModal());   // tampil di atas dialog hasil

  // ------------------------------------------------------------- tema ----
  // Tema awal sudah dipasang skrip di <head>. Ikut sistem sampai pengguna memilih manual.
  const themeBtns = document.querySelectorAll(".theme-btn");   // di header aplikasi & di landing
  function setTheme(t) {
    document.documentElement.dataset.theme = t;
    themeBtns.forEach((b) => b.setAttribute("aria-label", t === "light" ? "Ganti ke mode gelap" : "Ganti ke mode terang"));
  }
  setTheme(document.documentElement.dataset.theme === "light" ? "light" : "dark");
  themeBtns.forEach((b) => b.addEventListener("click", () => {
    const t = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    setTheme(t);
    try { localStorage.setItem("vc_theme", t); } catch (e) { /* abaikan */ }
  }));

  // ---------------------------------------------------------- landing ----
  // Tampil setiap kali halaman dibuka; aplikasi di belakangnya "inert" sampai pemain menekan Mulai.
  function enterApp() {
    const lp = $("landing");
    if (lp.classList.contains("gone")) return;
    lp.classList.add("gone");
    document.body.classList.remove("landing-open");
    document.querySelectorAll(".app-part").forEach((el) => { el.inert = false; });
    $("micBtn").focus({ preventScroll: true });
    setTimeout(() => { if (lp.classList.contains("gone")) lp.hidden = true; }, 350);   // setelah animasi pudar
  }
  // Klik logo di header: kembali ke landing. Mikrofon dimatikan, posisi papan tetap tersimpan.
  function showLanding() {
    const lp = $("landing");
    if (mic) stopMic();
    document.querySelectorAll("dialog[open]").forEach((d) => d.close());
    document.querySelectorAll(".app-part").forEach((el) => { el.inert = true; });
    document.body.classList.add("landing-open");
    lp.hidden = false;
    void lp.offsetWidth;                 // mulai dari transparan supaya animasi pudar jalan
    lp.classList.remove("gone");
    $("playBtn").focus({ preventScroll: true });
  }
  $("homeLink").addEventListener("click", (e) => { e.preventDefault(); showLanding(); });
  $("playBtn").addEventListener("click", enterApp);
  $("playBtn").focus({ preventScroll: true });
  const sysLight = window.matchMedia("(prefers-color-scheme: light)");
  sysLight.addEventListener("change", (e) => {
    let saved = null;
    try { saved = localStorage.getItem("vc_theme"); } catch (err) { /* abaikan */ }
    if (!saved) setTheme(e.matches ? "light" : "dark");
  });

  // ------------------------------------------------------------ tombol ----
  const toggleMic = () => (mic ? stopMic() : startMic());
  $("micBtn").addEventListener("click", toggleMic);
  $("yesBtn").addEventListener("click", () => act("/api/confirm", { yes: true }));
  $("noBtn").addEventListener("click", () => act("/api/confirm", { yes: false }));
  $("newBtn").addEventListener("click", newGame);
  $("flipBtn").addEventListener("click", () => { flipped = !flipped; render(); });
  $("histBtn").addEventListener("click", () => $("histDialog").showModal());
  $("histClose").addEventListener("click", () => $("histDialog").close());
  $("typeForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const t = $("typeInput").value.trim();
    if (t) act("/api/command", { text: t });
    $("typeInput").value = "";
  });

  checkHealth();
  loadState();
})();
