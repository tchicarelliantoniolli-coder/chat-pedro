// Chamada de voz e video estilo Discord.
// Cada pessoa se conecta direto com cada outra (WebRTC em malha); o servidor so repassa os sinais.
(() => {
  const $ = (id) => document.getElementById(id);
  const app = window.ChatPedro;
  const { avatar, setNote, store } = app;
  // Duas conexoes, como no Discord: "view" e a do servidor que esta na tela (troca quando voce troca de servidor);
  // a call tem a SUA conexao (cs), aberta ao entrar e ligada ao servidor da call. Assim da para olhar outro
  // servidor sem sair da call. Aqui dentro, "socket" fala com a conexao da call.
  const view = app.socket;
  let cs = null, callSrv = null, callSrvName = "", callChName = "", callStage = false;
  const socket = {
    get id() { return cs ? cs.id : null; },
    emit: (...a) => { if (cs) cs.emit(...a); },
    timeout: (ms) => ({ emit: (...a) => (cs ? cs.timeout(ms).emit(...a) : a[a.length - 1](new Error("sem conexao"))) }),
  };
  const here = () => inCall && callSrv === app.serverId; // a tela mostra o servidor da call
  const sfx = (name) => { if (window.ChatPedroSfx) window.ChatPedroSfx.play(name); };
  // STUN padrao; se o servidor tiver TURN configurado (variaveis TURN_* no Render), ele manda a lista completa
  const ICE_DEFAULT = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];
  const iceConfig = () => ({ iceServers: app.ice && app.ice.length ? app.ice : ICE_DEFAULT });
  const canShareScreen = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);

  let members = [];        // quem esta no MEU canal de voz
  let allMembers = [];     // todo mundo nos canais de voz do servidor que esta na tela (barra da esquerda)
  let callAll = [];        // todo mundo nos canais de voz do servidor DA CALL (vem da conexao da call)
  let myCh = null;         // canal de voz em que estou
  const voiceName = (ch) => { const el = document.querySelector('.chan.voice[data-voice="' + ch + '"] .vn'); return el ? el.textContent : "Call"; };
  const firstVoice = () => { const el = document.querySelector(".chan.voice[data-voice]"); return el ? el.dataset.voice : null; };
  let inCall = false;
  const peers = new Map(); // socket.id -> { pc, polite, makingOffer, ignoreOffer, streams, audio, senders }
  const focused = new Set();
  const seenScreens = new Set(); // telas compartilhadas que ja apareceram (so a nova ganha destaque sozinha)
  let userPicked = false;        // a pessoa escolheu o destaque na mao

  // Estado local
  let ctx = null;               // AudioContext
  let micRaw = null;            // stream do microfone
  let micSource = null, micGain = null, micDest = null, micAnalyser = null;
  let camStream = null, screenStream = null;
  let micOn = true, deaf = false, micBeforeDeaf = false;
  const prefs = {
    micId: store.get("cp-mic") || "",
    camId: store.get("cp-cam") || "",
    micGain: Number(store.get("cp-micgain") || 100),
    ptt: store.get("cp-ptt") === "on",
    master: Number(store.get("cp-master") || 100),
    simple: store.get("cp-simplemic") === "on",
    outId: store.get("cp-out") || "",
    sens: Number(store.get("cp-sens") || 0), // sensibilidade de entrada (0 = automatica, sempre passa)
    noise: ["ia", "padrao", "nenhuma"].includes(store.get("cp-noise")) ? store.get("cp-noise") : "ia", // supressao de ruido
  };
  const canPickOutput = "setSinkId" in HTMLMediaElement.prototype;
  let micBlocked = false; // o navegador negou o microfone da ultima vez
  let preview = false;    // microfone ligado so para testar (fora da call)
  // volume de cada pessoa (0 a 200%, como no Discord) e "silenciar so para mim"; fica guardado no navegador
  const volumeOf = (nick) => { const v = Number(store.get("cp-vol-" + nick.toLowerCase())); return Number.isFinite(v) && store.get("cp-vol-" + nick.toLowerCase()) ? Math.max(0, Math.min(200, v)) : 100; };
  const localMuted = (nick) => store.get("cp-lmute-" + nick.toLowerCase()) === "1";
  // no iPhone o volume de um <audio> nao muda pelo site: la (e acima de 100%) o som passa por um ajuste do navegador
  const volumeWorks = (() => { try { const a = document.createElement("audio"); a.volume = 0.5; return a.volume === 0.5; } catch { return false; } })();
  let pctx = null; // som de quem esta na call quando precisa de ajuste (acima de 100% ou iPhone)

  // ---------- botoes ----------
  // o botao mostra o estado: icone riscado/vermelho = desligado, fundo aceso = ligado
  const btn = (id, ic, label, cls) => { setIcon($(id), ic, label); $(id).classList.remove("on", "off"); if (cls) $(id).classList.add(cls); };
  function refreshButtons() {
    // desligado fica vermelho; ligado mostra ON
    btn("micBtn", micOn ? "umic" : "umic-off", !micOn ? "Dessilenciar" : prefs.ptt ? "Microfone no modo segurar para falar" : "Silenciar", micOn ? "" : "off");
    $("micBtn").parentElement.classList.toggle("off", !micOn);
    btn("deafBtn", deaf ? "uhead-off" : "uhead", deaf ? "Reativar áudio" : "Desativar áudio", deaf ? "off" : "");
    btn("camBtn", camStream ? "ucam" : "ucam-off", camStream ? "Desligar câmera" : "Ligar câmera", camStream ? "on" : "");
    btn("screenBtn", "uscreen", screenStream ? "Parar de compartilhar" : "Compartilhar sua tela", screenStream ? "on" : "");
    $("screenBtn").hidden = !canShareScreen;
    // painel "Voz conectada": camera, tela e atividades (iguais aos da call)
    btn("vpCam", camStream ? "ucam" : "ucam-off", camStream ? "Desligar câmera" : "Ligar câmera", camStream ? "on" : "");
    btn("vpScreen", "uscreen", screenStream ? "Parar de compartilhar" : "Compartilhar sua tela", screenStream ? "on" : "");
    $("vpScreen").hidden = !canShareScreen;
    $("vpNoise").classList.toggle("on", prefs.noise === "ia");
    setIcon($("vpNoise"), "wave", prefs.noise === "ia" ? "Supressão de ruído ativada" : "Supressão de ruído desativada");
    if (app.renderMe) app.renderMe();
    if (app.onVoice) app.onVoice({ inCall, micOn, deaf }); // programa do Windows: menu do icone perto do relogio
    // conversa privada: alguem ja esta na chamada -> o telefone do topo fica verde
    const ringing = !here() && allMembers.length > 0;
    $("dmCallBtn").classList.toggle("ring", ringing);
    setIcon($("dmCallBtn"), "uphone", here() ? "Mostrar a chamada" : ringing ? "Entrar na chamada" : "Iniciar chamada de voz");
    $("pttBtn").hidden = !(inCall && prefs.ptt);
    const min = $("call").classList.contains("min");
    setIcon($("minBtn"), min ? "chevron-down" : "chevron-up", min ? "Mostrar os vídeos" : "Esconder os vídeos");
    // botao grande da call ao lado do nome do servidor
    const n = here() ? members.length : 0, cb = $("callBtn");
    const txt = (cls, t) => { const s = document.createElement("span"); s.className = cls; s.textContent = t; return s; };
    cb.replaceChildren(icon("headphones"), ...(here() ? [txt("", "Na call")] : [txt("long", "Entrar na call"), txt("short", "Call")]));
    if (n) cb.append(txt("cnt", n));
    cb.classList.toggle("in", here());
    cb.classList.toggle("busy", !here() && n > 0); // tem gente conversando: o numero pulsa
    const label = here() ? "Você está na call com " + n + (n === 1 ? " pessoa" : " pessoas") + ". Clique para ver" : n ? "Entrar na call (" + n + " dentro)" : "Entrar na call";
    cb.title = label; cb.setAttribute("aria-label", label);
    cb.hidden = !app.nick;
    // canais de voz na barra da esquerda (como no Discord) e o painel "Voz conectada"
    document.querySelectorAll(".chan.voice[data-voice]").forEach((vc) => {
      const mine = here() && vc.dataset.voice === myCh;
      const cnt = allMembers.filter((m) => m.ch === vc.dataset.voice).length;
      vc.classList.toggle("in", mine);
      const vj = vc.querySelector(".vj");
      if (vj) vj.textContent = mine ? "você está aqui" : cnt ? cnt + (cnt === 1 ? " pessoa" : " pessoas") + " · entrar" : "entrar";
      vc.title = mine ? "Mostrar a call" : "Entrar em " + vc.querySelector(".vn").textContent;
    });
    $("voicePanel").hidden = !inCall;
    const me = meInCall(), stage = inCall && callStage;
    $("handBtn").hidden = !stage || !me;
    if (stage && me) {
      const lab = me.speaker ? "Descer do palco" : me.hand ? "Baixar a mão" : "Levantar a mão";
      setIcon($("handBtn"), me.speaker ? "log-out" : "hand", lab);
      $("handBtn").classList.toggle("on", !!me.hand);
    }
    // como no Discord: canal / servidor; clicar volta para o servidor da call
    if (here()) { callChName = voiceName(myCh); callSrvName = $("serverName").textContent; }
    $("vpWhere").textContent = callChName + " / " + callSrvName;
    $("vpWhere").title = here() ? "Você está aqui" : "Voltar para " + callSrvName;
    // microfone e fone do painel do usuario, embaixo da barra
    setIcon($("upMic"), micOn ? "umic" : "umic-off", micOn ? "Silenciar" : "Dessilenciar");
    $("upMic").classList.toggle("off", !micOn);
    $("upMic").parentElement.classList.toggle("off", !micOn);
    setIcon($("upDeaf"), deaf ? "uhead-off" : "uhead", deaf ? "Reativar áudio" : "Desativar áudio");
    $("upDeaf").classList.toggle("off", deaf);
    $("upDeaf").parentElement.classList.toggle("off", deaf);
  }

  // ---------- supressao de ruido com IA (no lugar do Krisp do Discord) ----------
  // O Discord usa o Krisp, que e pago e licenciado so para ele. Aqui e o RNNoise (codigo aberto, licenca BSD):
  // uma rede neural pequena que tira o barulho de fundo e deixa a voz. Roda no proprio navegador (AudioWorklet +
  // WebAssembly, ~150 KB, ~10 ms de atraso) em 48 kHz de verdade: a voz continua com todos os agudos.
  // (Antes era o GTCRN, que so trabalha em 16 kHz e cortava tudo acima de 8 kHz: a voz ficava abafada.)
  // Os arquivos vem do pacote @sapphi-red/web-noise-suppressor, servidos em /vendor/ruido.
  let nsWasm = null, denoise = null, nsBlocked = false, nsWarned = false;
  const simd = () => { try { return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11])); } catch { return false; } };
  async function makeDenoise() {
    if (prefs.noise !== "ia" || nsBlocked) return null;
    if (!ctx.audioWorklet || ctx.sampleRate !== 48000) throw new Error("sem suporte");
    nsWasm = nsWasm || fetch("/vendor/ruido/" + (simd() ? "rnnoise_simd.wasm" : "rnnoise.wasm")).then((r) => { if (!r.ok) throw new Error("wasm"); return r.arrayBuffer(); });
    const wasm = await nsWasm;
    if (!ctx.nsLoaded) { await ctx.audioWorklet.addModule("/vendor/ruido/rnnoise/workletProcessor.js"); ctx.nsLoaded = true; }
    return new AudioWorkletNode(ctx, "@sapphi-red/web-noise-suppressor/rnnoise", {
      channelCount: 1, channelCountMode: "explicit", processorOptions: { maxChannels: 1, wasmBinary: wasm },
    });
  }
  function dropDenoise() {
    if (!denoise) return;
    try { denoise.port.postMessage("destroy"); denoise.disconnect(); } catch {}
    denoise = null;
  }

  // ---------- audio local ----------
  async function startMic() {
    if (micRaw) micRaw.getTracks().forEach((t) => t.stop());
    dropDenoise();
    try { denoise = await makeDenoise(); }
    catch {
      denoise = null; nsWasm = null;
      if (!nsWarned) { nsWarned = true; setNote("A supressão de ruído com IA não funciona neste navegador. Usei a supressão padrão.", true); }
    }
    const filters = !prefs.simple;
    // com a IA ligada a reducao de ruido do navegador fica desligada (o Discord faz igual com o Krisp)
    const ns = filters && prefs.noise !== "nenhuma" && !denoise;
    // 48 kHz em mono: a voz sai com qualidade cheia (o Opus da call trabalha assim)
    const want = (id) => ({ audio: { deviceId: id ? { exact: id } : undefined, echoCancellation: filters, noiseSuppression: ns, autoGainControl: filters, sampleRate: { ideal: 48000 }, channelCount: { ideal: 1 } } });
    // usa exatamente o microfone escolhido (antes o navegador podia pegar outro, como o DroidCam);
    // se ele sumiu, cai no padrao
    try { micRaw = await navigator.mediaDevices.getUserMedia(want(prefs.micId)); }
    catch (e) { if (!prefs.micId || e.name === "NotAllowedError") throw e; micRaw = await navigator.mediaDevices.getUserMedia(want("")); }
    if (micSource) micSource.disconnect();
    try { micSource = ctx.createMediaStreamSource(micRaw); }
    catch (e) {
      // Firefox antigo nao aceita o microfone num audio de 48 kHz diferente do dele: volta ao jeito sem IA
      if (nsBlocked) throw e;
      nsBlocked = true; dropDenoise();
      ctx.close().catch(() => {}); buildAudioGraph();
      return startMic();
    }
    // o medidor (e o "quem esta falando") ouve o som ja limpo, o mesmo que os outros ouvem
    const head = denoise ? micSource.connect(denoise) : micSource;
    head.connect(micGain);
    head.connect(micAnalyser);
  }

  function buildAudioGraph() {
    const AC = window.AudioContext || window.webkitAudioContext;
    // 48 kHz: a supressao de ruido com IA so funciona assim
    try { ctx = nsBlocked ? new AC() : new AC({ sampleRate: 48000 }); } catch { ctx = new AC(); }
    // audio do navegador pausado = os outros nao ouvem nada; garante que esta rodando
    ctx.resume().catch(() => {});
    if (prefs.outId && ctx.setSinkId) ctx.setSinkId(prefs.outId).catch(() => {});
    micGain = ctx.createGain();
    micGain.gain.value = prefs.micGain / 100;
    micDest = ctx.createMediaStreamDestination(); // o que os outros ouvem, ja com o volume aplicado
    micGain.connect(micDest);
    micAnalyser = ctx.createAnalyser();
    micAnalyser.fftSize = 512;
  }
  // Com o volume em 100% o microfone vai direto para a call (o jeito mais confiavel);
  // com outro volume ele passa pelo ajuste do navegador
  const rawTrack = () => micRaw && micRaw.getAudioTracks()[0];
  // com a sensibilidade ligada o som passa pelo ajuste (o microfone cru continua ouvindo para abrir o portao)
  const useRaw = () => (prefs.micGain === 100 && !prefs.sens && !denoise) || !micDest;
  const micTrack = () => (useRaw() ? rawTrack() : micDest.stream.getAudioTracks()[0]) || null;
  const micStream = () => (useRaw() ? micRaw : micDest.stream);
  // troca o som enviado para todo mundo sem refazer a conexao
  function syncMicTrack() {
    const t = micTrack();
    for (const p of peers.values()) {
      if (p.micSender) { if (p.micSender.track !== t) p.micSender.replaceTrack(t).catch(() => {}); }
      else if (t) p.micSender = p.pc.addTrack(t, micStream());
    }
    applyMic();
  }

  // a voz tem prioridade na internet de quem manda (antes do video e da tela) e pode usar ate 96 kbps
  function voicePriority(sender) {
    try {
      const ps = sender.getParameters();
      if (!ps.encodings || !ps.encodings.length) return; // ainda negociando: aplica quando conectar
      for (const e of ps.encodings) { e.maxBitrate = 96000; e.priority = "high"; e.networkPriority = "high"; }
      sender.setParameters(ps).catch(() => {});
    } catch {}
  }
  // Video (camera e tela) com limite e sem travar: com a internet fraca o navegador baixa a resolucao em vez de
  // mandar 1 quadro por segundo (antes a tela ficava parada/preta para quem assistia). Tela ate 2,5 Mbps e
  // camera ate 1 Mbps, como no Discord (720p 30 quadros).
  function tuneVideo(sender) {
    try {
      const t = sender.track;
      if (!t || t.kind !== "video") return;
      const ps = sender.getParameters();
      if (!ps.encodings || !ps.encodings.length) return; // ainda negociando: aplica quando terminar
      const isScreen = !!(screenStream && screenStream.getVideoTracks().includes(t));
      const max = isScreen ? 2500000 : 1000000;
      const e0 = ps.encodings[0];
      if (e0.maxBitrate === max && ps.degradationPreference === "balanced") return;
      for (const e of ps.encodings) { e.maxBitrate = max; e.maxFramerate = 30; e.priority = "low"; e.networkPriority = "low"; }
      ps.degradationPreference = "balanced";
      sender.setParameters(ps).catch(() => {});
    } catch {}
  }
  const tuneAll = (pc) => { for (const sd of pc.getSenders()) tuneVideo(sd); };
  function level(analyser) {
    // o mesmo buffer a cada leitura (antes criava um novo para cada pessoa ~8 vezes por segundo)
    const buf = analyser._buf || (analyser._buf = new Uint8Array(analyser.fftSize));
    analyser.getByteTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += (v - 128) * (v - 128);
    return Math.sqrt(sum / buf.length) / 128;
  }

  // ---------- conexoes com os outros ----------
  // video da tela antes do som: quem recebe ja sabe que aquele som e da tela (e nao a voz)
  const screenTracks = () => (screenStream ? [...screenStream.getVideoTracks(), ...screenStream.getAudioTracks()] : []);
  function localTracks() {
    const out = [];
    if (micTrack()) out.push([micTrack(), micStream()]);
    if (camStream) out.push([camStream.getVideoTracks()[0], camStream]);
    if (screenStream) for (const t of screenTracks()) out.push([t, screenStream]); // video e som da tela
    return out;
  }

  function getPeer(id) {
    let p = peers.get(id);
    if (p) return p;
    const pc = new RTCPeerConnection(iceConfig());
    p = { pc, polite: socket.id < id, makingOffer: false, ignoreOffer: false, streams: {}, audio: null, senders: new Map(), analyser: null };
    peers.set(id, p);
    for (const [track, stream] of localTracks()) {
      const sender = pc.addTrack(track, stream);
      preferHw(pc, sender);
      p.senders.set(track.id, sender);
      if (track.kind === "audio" && track === micTrack()) p.micSender = sender; // (o som da tela tem o seu proprio)
    }

    pc.onnegotiationneeded = async () => {
      try {
        p.makingOffer = true;
        await pc.setLocalDescription();
        socket.emit("call:signal", { to: id, description: pc.localDescription });
      } catch (e) { console.warn(e); } finally { p.makingOffer = false; }
    };
    pc.onsignalingstatechange = () => { if (pc.signalingState === "stable") tuneAll(pc); };
    pc.onicecandidate = ({ candidate }) => { if (candidate) socket.emit("call:signal", { to: id, candidate }); };
    // caiu: tenta de novo (ate 3 vezes); se nao voltar, avisa (a internet de alguem bloqueia a ligacao direta)
    p.fails = 0;
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") { p.fails = 0; for (const sd of pc.getSenders()) if (sd.track && sd.track.kind === "audio") voicePriority(sd); tuneAll(pc); }
      if (pc.connectionState !== "failed") return;
      if (++p.fails <= 3) { pc.restartIce(); return; }
      const m = members.find((x) => x.id === id);
      setNote("Não deu para conectar com " + (m ? m.nick : "uma pessoa") + ": a internet de um de vocês bloqueia a ligação direta, então a voz, a câmera e a tela dela não chegam. Saiam e entrem de novo na call.", true);
    };
    pc.ontrack = ({ track, streams }) => {
      const stream = streams[0] || new MediaStream([track]);
      p.streams[stream.id] = stream;
      // imagem nova da mesma camera/tela (reenvio): tira a antiga, senao o video continua mostrando a velha (preta)
      if (track.kind === "video") for (const o of stream.getVideoTracks()) if (o !== track) stream.removeTrack(o);
      if (track.kind === "audio") {
        const m = callAll.find((x) => x.id === id);
        if (stream.getVideoTracks().length || (m && m.screen === stream.id)) attachScreenAudio(id, p, stream);
        else attachAudio(id, p, stream);
      }
      stream.onremovetrack = () => renderTiles();
      track.onunmute = () => renderTiles();
      renderTiles();
    };
    return p;
  }

  function attachAudio(id, p, stream) {
    if (p.boost && p.boost.stream !== stream) dropBoost(p);
    if (!p.audio) {
      p.audio = new Audio();
      p.audio.autoplay = true;
      document.body.append(p.audio);
    }
    p.audio.srcObject = stream;
    if (canPickOutput && prefs.outId) p.audio.setSinkId(prefs.outId).catch(() => {});
    applyVolume(id);
    p.audio.play().catch(() => {});
    if (ctx) {
      try {
        p.analyser = ctx.createAnalyser();
        p.analyser.fftSize = 512;
        ctx.createMediaStreamSource(stream).connect(p.analyser);
      } catch { p.analyser = null; }
    }
  }

  // som da tela compartilhada: toca separado da voz (o volume da pessoa vale para os dois)
  function attachScreenAudio(id, p, stream) {
    if (!p.screenAudio) { p.screenAudio = new Audio(); p.screenAudio.autoplay = true; document.body.append(p.screenAudio); }
    p.screenAudio.srcObject = stream;
    if (canPickOutput && prefs.outId) p.screenAudio.setSinkId(prefs.outId).catch(() => {});
    applyVolume(id);
    p.screenAudio.play().catch(() => {});
  }
  function applyVolume(id) {
    const p = peers.get(id), m = members.find((x) => x.id === id);
    if (!p || !m) return;
    const v = (volumeOf(m.nick) / 100) * (prefs.master / 100);
    const silent = deaf || localMuted(m.nick);
    if (p.screenAudio) { p.screenAudio.volume = Math.min(1, v); p.screenAudio.muted = silent; }
    if (!p.audio) return;
    if ((v > 1 || !volumeWorks) && boost(p)) {
      p.audio.muted = true; // o <audio> continua tocando (sem ele o Chrome nao entrega o som), mas mudo
      p.boost.gain.gain.value = v;
      p.boost.out.muted = silent;
    } else {
      if (p.boost) p.boost.out.muted = true;
      p.audio.volume = Math.min(1, v);
      p.audio.muted = silent;
    }
  }
  function boost(p) {
    if (p.boost) return true;
    const stream = p.audio.srcObject;
    if (!stream) return false;
    try {
      pctx = pctx || new (window.AudioContext || window.webkitAudioContext)();
      if (pctx.state === "suspended") pctx.resume().catch(() => {});
      const src = pctx.createMediaStreamSource(stream), gain = pctx.createGain(), dest = pctx.createMediaStreamDestination();
      src.connect(gain).connect(dest);
      const out = new Audio(); out.autoplay = true; out.srcObject = dest.stream; document.body.append(out);
      if (canPickOutput && prefs.outId) out.setSinkId(prefs.outId).catch(() => {});
      out.play().catch(() => {});
      p.boost = { stream, src, gain, out };
      return true;
    } catch { return false; }
  }
  function dropBoost(p) {
    if (!p.boost) return;
    try { p.boost.src.disconnect(); } catch {}
    p.boost.out.srcObject = null; p.boost.out.remove();
    p.boost = null;
  }
  // iPhone: o ajuste de som so liga depois de um toque na pagina
  addEventListener("pointerdown", () => { if (pctx && pctx.state === "suspended") pctx.resume().catch(() => {}); }, { capture: true, passive: true });

  function closePeer(id) {
    const p = peers.get(id);
    if (!p) return;
    p.pc.close();
    dropBoost(p);
    if (p.audio) { p.audio.srcObject = null; p.audio.remove(); }
    if (p.screenAudio) { p.screenAudio.srcObject = null; p.screenAudio.remove(); }
    peers.delete(id);
  }

  // Qualidade da voz: o navegador manda o Opus a ~32 kbps por padrao. Pedimos ate 96 kbps (o Discord usa 64 e ate 96),
  // 48 kHz de banda cheia e correcao de perdas (FEC), que esconde os cortes quando a internet falha um pouco.
  // Os parametros de um "fmtp" dizem como o OUTRO lado deve mandar o som; por isso ajustamos a descricao que chega.
  function tuneSdp(sdp) {
    const opus = new Set();
    for (const m of sdp.matchAll(/a=rtpmap:(\d+) opus\/48000/gi)) opus.add(m[1]);
    return sdp.replace(/a=fmtp:(\d+) ([^\r\n]*)/g, (line, pt, params) => {
      if (!opus.has(pt)) return line;
      const kv = new Map(params.split(";").map((x) => x.trim()).filter(Boolean).map((x) => { const i = x.indexOf("="); return i < 0 ? [x, ""] : [x.slice(0, i), x.slice(i + 1)]; }));
      kv.set("useinbandfec", "1"); kv.set("maxaveragebitrate", "96000"); kv.set("maxplaybackrate", "48000");
      if (!kv.has("minptime")) kv.set("minptime", "10");
      return "a=fmtp:" + pt + " " + [...kv].map(([k, v]) => (v === "" ? k : k + "=" + v)).join(";");
    });
  }
  const onSignal = async ({ from, description, candidate, resend, diagReq, diag }) => {
    if (!inCall) return;
    if (resend) { resendScreen(from); return; }
    if (diagReq) { screenDiag().then((d) => { if (d) socket.emit("call:signal", { to: from, diag: d }); }); return; }
    if (diag) { const w = screenWait.get(from); if (w) { w.diag = diag; w.diagAt = Date.now(); } return; }
    const p = getPeer(from), pc = p.pc;
    try {
      if (description) {
        const collision = description.type === "offer" && (p.makingOffer || pc.signalingState !== "stable");
        p.ignoreOffer = !p.polite && collision;
        if (p.ignoreOffer) return;
        await pc.setRemoteDescription(description.sdp ? { type: description.type, sdp: tuneSdp(description.sdp) } : description);
        if (description.type === "offer") {
          await pc.setLocalDescription();
          socket.emit("call:signal", { to: from, description: pc.localDescription });
        }
      } else if (candidate) {
        try { await pc.addIceCandidate(candidate); } catch (e) { if (!p.ignoreOffer) throw e; }
      }
    } catch (e) { console.warn(e); }
  };

  // Video codificado pela PLACA DE VIDEO quando der: o H.264 tem codificador de hardware em quase todo PC (Intel, NVIDIA,
  // AMD), Mac e Chromebook; o VP8 (padrao do navegador) e sempre feito pelo processador e travava o PC de quem compartilha.
  // So muda a ordem de preferencia: se o outro lado nao tiver H.264, cai no VP8 como antes.
  const h264First = (() => {
    try {
      const caps = (window.RTCRtpReceiver && RTCRtpReceiver.getCapabilities && RTCRtpReceiver.getCapabilities("video")) || null;
      if (!caps || !caps.codecs.some((c) => /h264/i.test(c.mimeType))) return null;
      // H.264 "constrained baseline" com packetization-mode=1 primeiro (o que os codificadores de hardware aceitam)
      const rank = (c) => (/h264/i.test(c.mimeType) ? (/packetization-mode=1/.test(c.sdpFmtpLine || "") ? (/profile-level-id=42e0/.test(c.sdpFmtpLine || "") ? 0 : 1) : 2) : 3);
      return caps.codecs.slice().sort((a, b) => rank(a) - rank(b));
    } catch { return null; }
  })();
  function preferHw(pc, sender) {
    if (!h264First || !sender || !sender.track || sender.track.kind !== "video") return;
    const tr = pc.getTransceivers().find((x) => x.sender === sender);
    if (tr && tr.setCodecPreferences) { try { tr.setCodecPreferences(h264First); } catch {} }
  }
  function addTrackToAll(track, stream) {
    for (const p of peers.values()) { const sd = p.pc.addTrack(track, stream); preferHw(p.pc, sd); p.senders.set(track.id, sd); }
  }
  // quantas imagens a captura da tela ja gerou aqui (-1 = o navegador nao sabe dizer)
  const localFrames = (t) => { try { const x = t.stats; return x && typeof x.totalFrames === "number" ? x.totalFrames : -1; } catch { return -1; } };
  // Diagnostico da tela de quem compartilha (pedido por quem nao recebe imagem): a imagem sai daqui?
  async function screenDiag() {
    if (!screenStream) return null;
    const t = screenStream.getVideoTracks()[0];
    if (!t) return null;
    const st = t.getSettings ? t.getSettings() : {};
    let encoded = 0, sent = 0, why = "";
    for (const p of peers.values()) {
      for (const sd of p.pc.getSenders()) {
        if (sd.track !== t) continue;
        try { for (const r of (await sd.getStats()).values()) if (r.type === "outbound-rtp") { encoded += r.framesEncoded || 0; sent += r.framesSent || 0; if (r.qualityLimitationReason && r.qualityLimitationReason !== "none") why = r.qualityLimitationReason; } } catch {}
      }
    }
    return { live: t.readyState === "live", muted: !!t.muted, w: st.width || 0, h: st.height || 0, surface: st.displaySurface || "", local: localFrames(t), encoded, sent, why };
  }
  // quanto chegou aqui da tela de outra pessoa
  async function screenRecv(id, stream) {
    const p = peers.get(id), vt = stream && stream.getVideoTracks().find((x) => x.readyState === "live");
    if (!p || !vt) return { bytes: 0, frames: 0 };
    for (const rc of p.pc.getReceivers()) {
      if (rc.track !== vt) continue;
      try { for (const r of (await rc.getStats()).values()) if (r.type === "inbound-rtp") return { bytes: r.bytesReceived || 0, frames: r.framesDecoded || 0 }; } catch {}
    }
    return { bytes: 0, frames: 0 };
  }
  // quem assiste nao recebeu imagem da tela: manda de novo so para essa pessoa (uma conexao nova de video
  // comeca com uma imagem inteira, o que destrava a tela preta)
  function resendScreen(id) {
    const p = peers.get(id);
    if (!p || !screenStream) return;
    for (const t of screenTracks()) {
      const s = p.senders.get(t.id);
      if (s) {
        try { p.pc.removeTrack(s); } catch {}
        // removeTrack nao faz nada se o envio ja estava vazio: desliga esse canal na mao
        const tr = p.pc.getTransceivers().find((x) => x.sender === s);
        if (tr && tr.direction !== "inactive" && tr.direction !== "stopped") { try { tr.direction = "inactive"; } catch {} }
      }
      const sd = p.pc.addTrack(t, screenStream); preferHw(p.pc, sd);
      p.senders.set(t.id, sd);
    }
  }
  function removeTrackFromAll(track) {
    for (const p of peers.values()) {
      const s = p.senders.get(track.id);
      if (s) { try { p.pc.removeTrack(s); } catch {} p.senders.delete(track.id); }
    }
  }

  // ---------- entrar / sair ----------
  const myState = () => ({ mic: micOn, deaf, cam: camStream ? camStream.id : null, screen: screenStream ? screenStream.id : null });
  const sendState = () => { if (inCall) socket.emit("call:state", myState()); };

  let joining = false;
  // video: comecou pelo botao de video (na conversa privada a outra pessoa ve "Chamada de video recebida...")
  async function join(ch, video) {
    if (joining || !app.nick) return;
    if (inCall) { if (here() && myCh === (ch || firstVoice())) return; leave(); } // em outro canal ou servidor: troca de call
    myCh = ch || firstVoice();
    if (!myCh) return;
    joining = true;
    try { await doJoin(video); } finally { joining = false; }
  }
  async function doJoin(video) {
    if (!window.RTCPeerConnection || !navigator.mediaDevices) { setNote("ERRO: seu navegador não suporta chamadas. Tente o Chrome.", true); return; }
    if (preview) stopPreview();
    if (micBlocked) { micOn = true; micBlocked = false; } // da outra vez nao deu; tenta ligado de novo
    buildAudioGraph();
    try { await startMic(); }
    catch { micOn = false; micBlocked = true; setNote("Sem acesso ao microfone. Você entrou mudo; libere o microfone no navegador (no cadeado ao lado do endereço) para falar.", true); }
    applyMic();
    // conexao propria da call, ligada ao servidor que esta na tela agora
    callSrv = app.serverId; callSrvName = $("serverName").textContent; callChName = voiceName(myCh); callStage = isStageCh(myCh);
    cs = await openCallSocket(callSrv);
    app.callSocket = cs;
    if (!cs) { setNote("ERRO: não deu para entrar na chamada.", true); cleanup(); return; }
    await new Promise((done) => socket.timeout(10000).emit("call:join", { ...myState(), ch: myCh, video: !!video }, (err, res) => {
      done();
      if (err) res = null; // o servidor nao respondeu
      if (!res || !res.ok) { setNote("ERRO: não deu para entrar na chamada.", true); cleanup(); return; }
      inCall = true;
      sfx("join");
      // quem ja estava no canal nao faz som de "entrou"
      const already = callAll.filter((m) => m.ch === myCh);
      seenMembers = new Set(already.map((m) => m.id)); seenLive = new Set(already.filter((m) => m.screen && m.id !== socket.id).map((m) => m.id));
      applyMic();
      syncWatch();
      $("call").hidden = !here();
      $("call").classList.remove("min");
      for (const id of res.others) getPeer(id); // quem entra chama quem ja esta
      refreshButtons();
      renderTiles();
      fillDevices();
      if (app.ringSync) app.ringSync();
      syncCalling();
    }));
  }

  function cleanup() {
    setPtt(false);
    $("watchForm").hidden = true;
    setTimeout(syncWatch, 0); // inCall ja vai estar falso: esconde o video
    for (const id of [...peers.keys()]) closePeer(id);
    for (const s of [micRaw, camStream, screenStream]) if (s) s.getTracks().forEach((t) => t.stop());
    micRaw = camStream = screenStream = null;
    if (ctx) ctx.close().catch(() => {});
    dropDenoise(); stopMicTest();
    ctx = micSource = micGain = micDest = micAnalyser = null;
    inCall = false; myCh = null; members = []; callAll = [];
    if (cs) { const s = cs; cs = null; app.callSocket = null; s.disconnect(); }
    callSrv = null;
    focused.clear();
    $("call").hidden = true;
    if (app.ringTone) app.ringTone.calling(false);
  }

  function leave() {
    if (!inCall) return;
    sfx("leave");
    socket.emit("call:leave");
    cleanup();
    refreshButtons();
    renderSidebar();
  }

  // A conexao da call: abre ao entrar, fecha ao sair. Se ela cair, a chamada acaba (e preciso entrar de novo).
  function openCallSocket(srv) {
    return new Promise((resolve) => {
      const s = window.io({ forceNew: true, transports: ["websocket", "polling"], tryAllTransports: true, auth: (cb) => { const h = window.ChatPedroAuth ? window.ChatPedroAuth.handshake() : {}; cb({ token: h.token, server: srv, call: true }); } });
      s.on("call:signal", onSignal);
      s.on("call:members", onCallMembers);
      s.on("call:ringing", onRinging);
      s.on("watch:state", onWatch);
      s.on("connect", () => s.emit("profile", { status: app.myStatus }));
      s.on("connect_error", (err) => { if (err && (err.message === "timeout" || err.type === "TransportError")) s.io.opts.transports = ["polling", "websocket"]; });
      s.on("disconnect", (reason) => {
        if (s !== cs || reason === "io client disconnect") return;
        if (inCall) { sfx("leave"); cleanup(); refreshButtons(); renderSidebar(); setNote("A conexão caiu e você saiu da chamada. Entre de novo.", true); }
      });
      const t = setTimeout(() => { s.disconnect(); resolve(null); }, 15000);
      s.once("connect", () => { clearTimeout(t); resolve(s); });
    });
  }
  // trocou de servidor na tela: a call continua; a tela da call so aparece no servidor dela
  app.onSwitch((id) => {
    allMembers = [];
    $("call").hidden = !(inCall && callSrv === id);
    setTimeout(() => { refreshButtons(); renderSidebar(); if (here()) renderTiles(); }, 0);
  });

  // ---------- controles ----------
  async function toggleCam() {
    if (!camStream && stageBlocked()) return;
    if (camStream) {
      removeTrackFromAll(camStream.getVideoTracks()[0]);
      camStream.getTracks().forEach((t) => t.stop());
      camStream = null;
    } else {
      try {
        camStream = await navigator.mediaDevices.getUserMedia({
          video: { deviceId: prefs.camId ? { ideal: prefs.camId } : undefined, width: { ideal: 640 }, height: { ideal: 360 } },
        });
      } catch { setNote("ERRO: sem acesso a câmera. Libere a câmera no navegador.", true); return; }
      if (!inCall) { camStream.getTracks().forEach((t) => t.stop()); camStream = null; return; } // saiu da call enquanto esperava
      camStream.getVideoTracks()[0].onended = () => { if (camStream) toggleCam(); }; // camera desconectada
      addTrackToAll(camStream.getVideoTracks()[0], camStream);
      fillDevices();
    }
    sendState(); refreshButtons(); renderTiles();
  }

  async function toggleScreen() {
    if (screenStream) return stopScreen();
    if (stageBlocked()) return;
    try {
      screenStream = await navigator.mediaDevices.getDisplayMedia({
        // 720p a 30 quadros, como no Discord (1080p travava quem tem internet ou computador mais fraco)
        video: { frameRate: { ideal: 30, max: 30 }, width: { ideal: 1280, max: 1280 }, height: { ideal: 720, max: 720 } },
        // com som (como no Discord); o som da propria call nao vai junto (senao os outros ouvem eco)
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, restrictOwnAudio: true },
        systemAudio: "include", selfBrowserSurface: "exclude", surfaceSwitching: "include",
      });
    } catch { screenStream = null; return; } // a pessoa cancelou
    if (!inCall) { screenStream.getTracks().forEach((t) => t.stop()); screenStream = null; return; }
    const track = screenStream.getVideoTracks()[0];
    if ("contentHint" in track) track.contentHint = "detail"; // texto da tela nitido
    track.onended = stopScreen; // "Parar compartilhamento" do proprio navegador
    for (const t of screenTracks()) addTrackToAll(t, screenStream);
    sfx("streamStart");
    sendState(); refreshButtons(); renderTiles();
    // a propria tela sem imagem depois de 6 s: avisa quem compartilha (os outros veriam preto)
    const mine = screenStream;
    setTimeout(async () => {
      if (screenStream !== mine) return;
      const d = await screenDiag();
      if (d && d.live && (d.local === 0 || (d.local < 0 && peers.size && !d.encoded))) setNote("Sua tela não está gerando imagem: os outros não conseguem ver. Pare e compartilhe a \"Tela inteira\" (janela minimizada ou jogo em tela cheia fica preto).", true);
    }, 6000);
  }
  function stopScreen() {
    if (!screenStream) return;
    for (const t of screenStream.getTracks()) removeTrackFromAll(t);
    screenStream.getTracks().forEach((t) => t.stop());
    screenStream = null;
    if (inCall) sfx("streamEnd");
    sendState(); refreshButtons(); renderTiles();
  }

  // ---------- palco: so oradores falam ----------
  const chanOf = (id) => (app.channels || []).find((c) => c.id === id);
  const isStageCh = (id) => !!(chanOf(id) || {}).stage;
  const meInCall = () => callAll.find((m) => m.id === socket.id);
  const audience = () => inCall && callStage && !(meInCall() || {}).speaker;
  function stageBlocked() {
    if (!audience()) return false;
    setNote("Você está na plateia. Levante a mão para pedir para falar.", true);
    return true;
  }
  $("handBtn").addEventListener("click", () => {
    const me = meInCall();
    if (!me) return;
    if (me.speaker) socket.emit("stage:speaker", { sid: socket.id, on: false });
    else socket.emit("stage:hand", !me.hand);
  });
  function toggleMic() {
    if (!inCall) { const wasDeaf = deaf; micOn = !micOn; if (micOn) deaf = false; sfx(wasDeaf && !deaf ? "undeafen" : micOn ? "unmute" : "mute"); refreshButtons(); return; } // fora da call: so guarda a escolha
    if (!micOn && stageBlocked()) return;
    if (!micRaw) { setNote("Sem acesso ao microfone. Libere o microfone no navegador e entre de novo.", true); return; }
    micOn = !micOn;
    if (!micOn && deaf) {} // mutar nao mexe no fone
    const wasDeaf = deaf;
    if (micOn && deaf) { deaf = false; for (const id of peers.keys()) applyVolume(id); } // como no Discord: ligar o mic tira o modo surdo
    sfx(wasDeaf && !deaf ? "undeafen" : micOn ? "unmute" : "mute");
    applyMic();
    sendState(); refreshButtons(); renderTiles();
  }
  function toggleDeaf() {
    deaf = !deaf;
    sfx(deaf ? "deafen" : "undeafen");
    // como no Discord: surdo tambem muta, e reativar o audio devolve o microfone como estava antes
    if (deaf) { micBeforeDeaf = micOn; if (micOn) { micOn = false; applyMic(); } }
    else if (micBeforeDeaf && !micOn && !audience()) { micOn = true; applyMic(); }
    for (const id of peers.keys()) applyVolume(id);
    sendState(); refreshButtons(); renderTiles();
  }

  // ---------- configuracoes ----------
  async function fillDevices() {
    let devices = [];
    try { devices = await navigator.mediaDevices.enumerateDevices(); } catch {}
    const fill = (sel, kind, current, fallback) => {
      const list = devices.filter((d) => d.kind === kind);
      sel.replaceChildren();
      list.forEach((d, i) => {
        const o = document.createElement("option");
        o.value = d.deviceId; o.textContent = d.label || fallback + " " + (i + 1);
        sel.append(o);
      });
      if (!list.length) { const o = document.createElement("option"); o.textContent = "nenhum encontrado"; sel.append(o); }
      if (current && list.some((d) => d.deviceId === current)) sel.value = current;
    };
    // mostra na lista o microfone que esta sendo usado de verdade (procura tambem pelo nome)
    let micNow = micRaw && micRaw.getAudioTracks()[0];
    let micId = micNow ? micNow.getSettings().deviceId : prefs.micId;
    if (micNow && !devices.some((d) => d.kind === "audioinput" && d.deviceId === micId)) {
      const byName = devices.find((d) => d.kind === "audioinput" && d.label === micNow.label && d.deviceId !== "default" && d.deviceId !== "communications");
      if (byName) micId = byName.deviceId;
    }
    fill($("micSelect"), "audioinput", micId, "Microfone");
    fill($("camSelect"), "videoinput", camStream && camStream.getVideoTracks()[0].getSettings().deviceId || prefs.camId, "Câmera");
    fill($("outSelect"), "audiooutput", prefs.outId || "default", "Saída");
    $("outSelect").hidden = !canPickOutput;
    $("outHint").hidden = canPickOutput;
  }

  // ---------- saida de audio ----------
  $("outSelect").addEventListener("change", (e) => {
    prefs.outId = e.target.value; store.set("cp-out", prefs.outId);
    for (const p of peers.values()) for (const a of [p.audio, p.boost && p.boost.out]) if (a) a.setSinkId(prefs.outId).catch(() => {});
    if (ctx && ctx.setSinkId) ctx.setSinkId(prefs.outId).catch(() => {});
    if (window.ChatPedroSfx) window.ChatPedroSfx.setSink(prefs.outId);
  });
  // som de teste: um acorde curto na saida escolhida (o mesmo motor dos sons do site, sfx.js)
  $("outTest").addEventListener("click", () => {
    if (!window.ChatPedroSfx) return setNote("Não deu para tocar o som de teste.", true);
    if (prefs.outId) window.ChatPedroSfx.setSink(prefs.outId);
    window.ChatPedroSfx.preview("test");
  });

  // ---------- testar o microfone fora da call ----------
  // abre Configuracoes de usuario > Voz e video (settings.js); avShown roda quando a pagina aparece
  function openSettings() { if (app.openUserSettings) app.openUserSettings("voz"); else avShown(); }
  async function avShown() {
    $("settings").hidden = false;
    lastHeard = Date.now();
    if (!inCall && !preview && navigator.mediaDevices) {
      preview = true;
      buildAudioGraph();
      try { await startMic(); } catch { $("micHint").textContent = "Sem acesso ao microfone: libere no cadeado ao lado do endereço."; $("micHint").className = "hint warn"; }
    }
    fillDevices();
  }
  function stopPreview() {
    preview = false;
    if (micRaw) micRaw.getTracks().forEach((t) => t.stop());
    if (ctx) ctx.close().catch(() => {});
    dropDenoise();
    testing = false; testOut = null;
    micRaw = null; ctx = micSource = micGain = micDest = micAnalyser = null;
  }
  // fechou a janela (pelo X, clicando fora ou ESC): desliga o teste
  new MutationObserver(() => { if ($("settings").hidden && preview && !testing) stopPreview(); }).observe($("settings"), { attributes: true, attributeFilter: ["hidden"] });
  // supressao de ruido: "ia" (RNNoise), "padrao" (a do navegador) ou "nenhuma"
  async function setNoise(mode) {
    if (!["ia", "padrao", "nenhuma"].includes(mode) || mode === prefs.noise) return;
    prefs.noise = mode; store.set("cp-noise", mode);
    document.querySelectorAll('#noiseRadio input').forEach((r) => { r.checked = r.value === mode; });
    refreshButtons();
    if (!inCall && !preview) return;
    try { await startMic(); syncMicTrack(); } catch { setNote("ERRO: não deu para usar esse microfone.", true); }
  }
  document.querySelectorAll('#noiseRadio input').forEach((r) => {
    r.checked = r.value === prefs.noise;
    r.addEventListener("change", () => { if (r.checked) setNoise(r.value); });
  });
  // "Teste do microfone" da janelinha: voce se ouve como os outros te ouvem (com a supressao aplicada)
  let testing = false, testOut = null;
  async function micTest(on) {
    if (!on) return stopMicTest();
    if (!inCall && !preview) {
      preview = true; buildAudioGraph();
      try { await startMic(); } catch { stopPreview(); setNote("Sem acesso ao microfone: libere no cadeado ao lado do endereço.", true); return false; }
    }
    testing = true;
    testOut = ctx.createGain(); testOut.gain.value = prefs.master / 100;
    micGain.connect(testOut); testOut.connect(ctx.destination);
    return true;
  }
  function stopMicTest() {
    if (testOut) { try { testOut.disconnect(); if (micGain) micGain.disconnect(testOut); } catch {} testOut = null; }
    if (testing && preview && $("settings").hidden) stopPreview();
    testing = false;
  }
  app.openAV = openSettings;
  app.onAVShown = avShown;
  // menus das setinhas do microfone e do fone (settings.js)
  app.audio = {
    prefs,
    canPickOutput: () => canPickOutput,
    micNow: () => { const t = micRaw && micRaw.getAudioTracks()[0]; return t ? t.getSettings().deviceId : prefs.micId; },
    pick(selId, id) {
      const sel = $(selId);
      if (![...sel.options].some((o) => o.value === id)) { const o = document.createElement("option"); o.value = id; o.textContent = id; sel.append(o); }
      sel.value = id; sel.dispatchEvent(new Event("change"));
    },
    setRange(id, v) { const r = $(id); r.value = v; r.dispatchEvent(new Event("input")); },
    setNoise, micTest,
    // programa do Windows: mutar pelo icone perto do relogio e atalhos que funcionam dentro de jogos
    toggleMic: () => toggleMic(), toggleDeaf: () => toggleDeaf(),
    ptt: (held) => { if (inCall && prefs.ptt) setPtt(!!held); else if (!held) setPtt(false); },
    state: () => ({ inCall, micOn, deaf, ptt: prefs.ptt }),
    noiseActive: () => !!denoise,
    micLevel: () => (micAnalyser ? Math.min(1, level(micAnalyser) * (prefs.micGain / 100) * 4) : 0),
  };
  // o navegador pode pausar o audio ate a pessoa clicar em algo: retoma no primeiro clique ou tecla
  for (const ev of ["pointerdown", "keydown"]) document.addEventListener(ev, () => { if (ctx && ctx.state === "suspended") ctx.resume().catch(() => {}); }, true);

  $("micSelect").addEventListener("change", async (e) => {
    prefs.micId = e.target.value; store.set("cp-mic", prefs.micId);
    if (!inCall && !preview) return;
    lastHeard = Date.now();
    try { await startMic(); syncMicTrack(); }
    catch { setNote("ERRO: não deu para usar esse microfone.", true); }
  });
  $("camSelect").addEventListener("change", async (e) => {
    prefs.camId = e.target.value; store.set("cp-cam", prefs.camId);
    if (!camStream) return;
    try {
      const fresh = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: prefs.camId }, width: { ideal: 640 }, height: { ideal: 360 } } });
      const oldTrack = camStream.getVideoTracks()[0], newTrack = fresh.getVideoTracks()[0];
      for (const p of peers.values()) {
        const s = p.senders.get(oldTrack.id);
        if (s) { await s.replaceTrack(newTrack); p.senders.delete(oldTrack.id); p.senders.set(newTrack.id, s); }
      }
      camStream.removeTrack(oldTrack); oldTrack.stop(); camStream.addTrack(newTrack);
      renderTiles();
    } catch { setNote("ERRO: não deu para usar essa câmera.", true); }
  });
  // sensibilidade de entrada: a marca na barra mostra o volume minimo para o microfone abrir
  const showSens = () => {
    $("sensRange").value = prefs.sens;
    $("sensVal").textContent = prefs.sens ? prefs.sens * 4 + "%" : "automática";
    $("sensMark").hidden = !prefs.sens;
    $("sensMark").style.left = Math.min(100, (prefs.sens / 250) * 400) + "%";
  };
  showSens();
  $("sensRange").addEventListener("input", (e) => {
    const was = !!prefs.sens;
    prefs.sens = Number(e.target.value); store.set("cp-sens", prefs.sens);
    showSens();
    if (was !== !!prefs.sens && inCall) syncMicTrack(); // troca entre o som cru e o ajustado
  });
  $("micGain").value = prefs.micGain;
  $("micGainVal").textContent = prefs.micGain + "%";
  $("micGain").addEventListener("input", (e) => {
    prefs.micGain = Number(e.target.value); store.set("cp-micgain", prefs.micGain);
    $("micGainVal").textContent = prefs.micGain + "%";
    if (micGain) micGain.gain.value = prefs.micGain / 100;
    syncMicTrack(); // 100% vai direto; outro valor passa pelo ajuste
  });
  $("master").value = prefs.master;
  $("masterVal").textContent = prefs.master + "%";
  $("master").addEventListener("input", (e) => {
    prefs.master = Number(e.target.value); store.set("cp-master", prefs.master);
    $("masterVal").textContent = prefs.master + "%";
    for (const id of peers.keys()) applyVolume(id);
  });

  // ---------- desenho ----------
  const tiles = new Map(); // chave -> elemento
  function videoTile(key, stream, opts) {
    let el = tiles.get(key);
    if (!el) {
      el = document.createElement("div");
      el.className = "tile";
      el.addEventListener("click", (e) => {
        if (e.target.closest(".full") || isFull(el)) return;
        // um quadro em destaque por vez (como no Discord); clicar nele de novo volta para a grade
        const was = focused.has(key);
        focused.clear(); userPicked = true;
        if (!was) focused.add(key);
        for (const [k, t] of tiles) t.classList.toggle("focus", focused.has(k));
      });
      el.addEventListener("dblclick", (e) => { if (!e.target.closest(".full")) toggleFull(el); });
      onMenu(el, (x, y) => { const m = members.find((z) => z.id === el.dataset.member); if (m) userMenu(m, x, y); });
      const fb = document.createElement("button");
      fb.type = "button"; fb.className = "ib sm full"; setIcon(fb, "maximize", "Tela cheia");
      fb.addEventListener("click", (e) => { e.stopPropagation(); toggleFull(el); });
      el.append(fb);
      tiles.set(key, el);
    }
    el.classList.toggle("screen", !!opts.screen);
    if (opts.screen && !el.dataset.msg) el.dataset.msg = "Carregando a tela...";
    el.classList.toggle("focus", focused.has(key));
    el.dataset.member = opts.id;
    // midia: video se tiver, senao o avatar grande
    let video = el.querySelector("video");
    const hasVideo = stream && stream.getVideoTracks().some((t) => t.readyState === "live");
    // a propria tela: um cartao parado no lugar da imagem. Mostrar a propria tela dentro dela mesma fazia um
    // "espelho infinito" (cada quadro diferente do anterior: o PC codificava sem parar) e gastava a placa de video.
    let card = el.querySelector(".selfshare");
    if (opts.selfShare) {
      video?.remove(); el.querySelector(".av")?.remove();
      if (!card) {
        card = document.createElement("div"); card.className = "selfshare";
        const ic = icon("uscreen"); const t = document.createElement("b"); t.textContent = "Você está compartilhando a tela";
        const st = document.createElement("button"); st.type = "button"; st.className = "cmd danger"; st.textContent = "Parar de compartilhar";
        st.addEventListener("click", (e) => { e.stopPropagation(); stopScreen(); });
        card.append(ic, t, st); el.prepend(card);
      }
    } else card?.remove();
    if (opts.selfShare) {} else if (hasVideo) {
      el.querySelector(".av")?.remove();
      if (!video) { video = document.createElement("video"); video.autoplay = true; video.playsInline = true; video.muted = true; el.prepend(video); }
      const vt = stream.getVideoTracks().find((t) => t.readyState === "live");
      if (video.srcObject !== stream || video.dataset.vt !== vt.id) { video.srcObject = null; video.srcObject = stream; video.dataset.vt = vt.id; }
      video.classList.toggle("mirror", !!opts.mirror);
    } else {
      video?.remove();
      const old = el.querySelector(".av");
      if (!old || old.dataset.nick !== opts.nick.toLowerCase()) { old?.remove(); el.prepend(avatar(opts.nick, true)); }
    }
    // nome e mudo
    let label = el.querySelector(".label");
    if (!label) { label = document.createElement("div"); label.className = "label"; el.append(label); }
    label.replaceChildren();
    const n = document.createElement("span"); n.className = "n"; n.textContent = opts.title; label.append(n);
    el.querySelector(".mbadge")?.remove();
    if (!opts.screen && opts.muted) {
      const f = document.createElement("span"); f.className = "flag"; f.title = opts.deaf ? "Sem áudio" : "Mudo"; f.append(icon(opts.deaf ? "uhead-off" : "umic-off")); label.append(f);
      // na call so com avatares: bolinha vermelha no canto da foto
      const b = document.createElement("span"); b.className = "mbadge"; b.title = f.title; b.append(icon(opts.deaf ? "uhead-off" : "umic-off")); el.append(b);
    }
    el.title = opts.screen ? "" : opts.title;
    // silenciado so para voce: aparece no nome
    if (!opts.screen && opts.volume && localMuted(opts.nick)) {
      const f = document.createElement("span"); f.className = "flag lmute"; f.title = "Silenciado por você"; f.append(icon("volume-off")); label.append(f);
    }
    return el;
  }

  // ---------- menu da pessoa na call (como no Discord): volume do usuario e silenciar ----------
  // abre com o botao direito; no celular, segurando o dedo
  function onMenu(el, open) {
    el.addEventListener("contextmenu", (e) => { e.preventDefault(); e.stopPropagation(); open(e.clientX, e.clientY); });
    let t = null, sx = 0, sy = 0;
    el.addEventListener("pointerdown", (e) => {
      if (e.pointerType !== "touch") return;
      sx = e.clientX; sy = e.clientY;
      t = setTimeout(() => { t = null; el.dataset.held = "1"; open(sx, sy); }, 500);
    });
    const cancel = () => { clearTimeout(t); t = null; };
    el.addEventListener("pointermove", (e) => { if (t && Math.hypot(e.clientX - sx, e.clientY - sy) > 10) cancel(); });
    el.addEventListener("pointerup", cancel); el.addEventListener("pointercancel", cancel);
    // o toque longo nao vira clique
    el.addEventListener("click", (e) => { if (el.dataset.held) { delete el.dataset.held; e.stopPropagation(); e.preventDefault(); } }, true);
  }
  function setUserVolume(m, v) {
    const k = "cp-vol-" + m.nick.toLowerCase();
    if (v === 100) store.set(k, ""); else store.set(k, String(v));
    for (const x of members) if (x.nick === m.nick) applyVolume(x.id);
  }
  function userMenu(m, x, y) {
    if (m.id === socket.id) return;
    const nk = m.nick.toLowerCase();
    // barra de volume: 0 a 200%, 100% no meio
    const box = document.createElement("div"); box.className = "uvol";
    const lab = document.createElement("div"); lab.className = "uvl"; lab.textContent = "Volume do usuário";
    const wrap = document.createElement("div"); wrap.className = "uvr";
    const r = document.createElement("input"); r.type = "range"; r.min = 0; r.max = 200; r.step = 1; r.value = volumeOf(m.nick);
    r.setAttribute("aria-label", "Volume de " + m.nick);
    const tip = document.createElement("span"); tip.className = "uvt";
    const paint = () => {
      const v = Number(r.value);
      r.style.setProperty("--p", (v / 2) + "%");
      tip.textContent = v + "%"; tip.style.left = "calc(" + (v / 2) + "% + " + (8 - v * 0.08) + "px)";
      reset.hidden = v === 100;
    };
    r.addEventListener("input", () => { setUserVolume(m, Number(r.value)); paint(); });
    r.addEventListener("dblclick", () => { r.value = 100; setUserVolume(m, 100); paint(); });
    wrap.append(r, tip);
    box.append(lab, wrap);
    box.addEventListener("click", (e) => e.stopPropagation());
    // silenciar so para voce (a pessoa nao fica sabendo)
    const mute = document.createElement("button"); mute.type = "button"; mute.className = "mitem mcheck";
    const ml = document.createElement("span"); ml.className = "ml"; ml.textContent = "Silenciar";
    const ck = document.createElement("span"); ck.className = "ckbox"; ck.append(icon("check"));
    mute.append(ml, ck);
    const paintMute = () => { const on = localMuted(m.nick); mute.classList.toggle("on", on); mute.setAttribute("aria-pressed", String(on)); };
    mute.addEventListener("click", (e) => {
      e.stopPropagation();
      store.set("cp-lmute-" + nk, localMuted(m.nick) ? "" : "1");
      for (const z of members) if (z.nick === m.nick) applyVolume(z.id);
      paintMute(); renderTiles(); renderSidebar();
    });
    const reset = document.createElement("button"); reset.type = "button"; reset.className = "mitem";
    const rl = document.createElement("span"); rl.className = "ml"; rl.textContent = "Redefinir volume";
    reset.append(rl, icon("history"));
    reset.addEventListener("click", (e) => { e.stopPropagation(); r.value = 100; setUserVolume(m, 100); paint(); });
    const head = document.createElement("div"); head.className = "uvhead"; head.append(avatar(m.nick), document.createTextNode(app.dispName ? app.dispName(m.nick) : m.nick));
    app.showMenu([head, ["-"], box, mute, reset], x, y);
    paint(); paintMute();
  }
  app.userMenu = userMenu;

  // Tela cheia: usa a do navegador; onde ela nao existe (iPhone), o quadro cobre a pagina
  const fullEl = () => document.fullscreenElement || document.webkitFullscreenElement || null;
  const isFull = (el) => fullEl() === el || el.classList.contains("theater");
  function toggleFull(el) {
    if (fullEl() === el) { (document.exitFullscreen || document.webkitExitFullscreen).call(document); return; }
    if (el.classList.contains("theater")) { el.classList.remove("theater"); syncFullButtons(); return; }
    const req = el.requestFullscreen || el.webkitRequestFullscreen;
    const theater = () => { el.classList.add("theater"); syncFullButtons(); };
    if (!req) return theater();
    try { const r = req.call(el); if (r && r.catch) r.catch(theater); } catch { theater(); }
  }
  function syncFullButtons() {
    for (const el of tiles.values()) {
      const b = el.querySelector(".full");
      if (b) setIcon(b, isFull(el) ? "minimize" : "maximize", isFull(el) ? "Sair da tela cheia" : "Tela cheia");
    }
  }
  document.addEventListener("fullscreenchange", syncFullButtons);
  document.addEventListener("webkitfullscreenchange", syncFullButtons);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") for (const el of tiles.values()) if (el.classList.contains("theater")) { el.classList.remove("theater"); syncFullButtons(); }
  });

  // alguns navegadores mudam o nome do video no caminho: se a tela nao for achada pelo nome,
  // usa o video que chegou dessa pessoa e que nao e a camera
  const otherVideo = (p, camId) => Object.values(p.streams).find((s) => s.id !== camId && s.getVideoTracks().some((t) => t.readyState === "live")) || null;

  function renderTiles() {
    if (!inCall) return;
    const want = [];
    for (const m of members) {
      const me = m.id === socket.id;
      const p = peers.get(m.id);
      const cam = me ? camStream : p && m.cam ? p.streams[m.cam] : null;
      const scr = me ? screenStream : p && m.screen ? p.streams[m.screen] || otherVideo(p, m.cam) : null;
      const muted = !m.mic || m.deaf;
      want.push(videoTile(m.id + ":main", cam, {
        id: m.id, nick: m.nick, title: m.nick + (me ? " (você)" : ""), mirror: me, muted, deaf: m.deaf, volume: !me,
      }));
      if (scr) want.push(videoTile(m.id + ":screen", me ? null : scr, { id: m.id, nick: m.nick, title: "Tela de " + m.nick + (me ? " (você)" : ""), screen: true, selfShare: me }));
    }
    // conversa privada: quem ainda nao entrou aparece apagado; pulsando enquanto esta sendo chamado
    // (como no Discord). Clicar liga de novo.
    if (app.isDm) {
      const here = new Set(members.map((m) => m.uid));
      for (const u of app.members || []) if (!here.has(u.id)) want.push(ghostTile(u));
    }
    for (const [key, el] of tiles) if (!want.includes(el)) { el.remove(); tiles.delete(key); focused.delete(key); }
    // alguem comecou a compartilhar a tela: ela vira o quadro grande (se voce nao escolheu outro)
    for (const el of want) {
      const key = [...tiles].find(([, t]) => t === el)[0];
      if (!el.classList.contains("screen") || seenScreens.has(key)) continue;
      seenScreens.add(key);
      if (!key.startsWith(socket.id + ":") && (!focused.size || !userPicked)) { focused.clear(); focused.add(key); }
    }
    for (const k of [...seenScreens]) if (!tiles.has(k)) seenScreens.delete(k);
    if (!focused.size) userPicked = false;
    for (const [k, t] of tiles) t.classList.toggle("focus", focused.has(k));
    // so mexe na ordem quando ela muda de verdade: tirar um quadro da pagina fecha a tela cheia dele
    const box = $("tiles"), cur = [...box.children];
    if (cur.length !== want.length || cur.some((el, i) => el !== want[i])) box.replaceChildren(...want);
    box.classList.toggle("avmode", !want.some((el) => el.querySelector("video, .selfshare")));
    for (const v of box.querySelectorAll("video")) if (v.paused) v.play().catch(() => {});
    syncFullButtons();
  }

  let ringingUids = [];
  function ghostTile(u) {
    const key = "ghost:" + u.id;
    let el = tiles.get(key);
    if (!el) {
      el = document.createElement("div");
      el.className = "tile ghost";
      el.addEventListener("click", () => { if (!el.classList.contains("ringing")) socket.emit("call:ring", u.id); });
      tiles.set(key, el);
    }
    const ringing = ringingUids.includes(u.id);
    el.classList.toggle("ringing", ringing);
    const old = el.querySelector(".av");
    if (!old || old.dataset.nick !== u.nick.toLowerCase()) { old?.remove(); el.prepend(avatar(u.nick, true)); }
    let label = el.querySelector(".label");
    if (!label) { label = document.createElement("div"); label.className = "label"; el.append(label); }
    const n = document.createElement("span"); n.className = "n"; n.textContent = u.nick; label.replaceChildren(n);
    el.title = ringing ? "Chamando…" : "Tocar novamente";
    el.setAttribute("aria-label", u.nick + " — " + el.title);
    return el;
  }
  // quem esta na chamada ouve "chamando" enquanto alguem esta sendo chamado (igual ao Discord)
  const syncCalling = () => { if (app.ringTone) app.ringTone.calling(inCall && app.isDm && ringingUids.length > 0); };
  const onRinging = (list) => {
    ringingUids = Array.isArray(list) ? list : [];
    renderTiles(); syncCalling();
  };

  function renderSidebar() {
    document.querySelectorAll("ul.vpeople[data-vp]").forEach((ul) => {
    ul.replaceChildren();
    const stage = isStageCh(ul.dataset.vp);
    // no palco: oradores primeiro, depois a plateia
    const list = allMembers.filter((x) => x.ch === ul.dataset.vp).sort((a, b) => (stage ? (b.speaker ? 1 : 0) - (a.speaker ? 1 : 0) : 0));
    let lastGroup = null;
    for (const m of list) {
      if (stage) {
        const g = m.speaker ? "Oradores" : "Plateia";
        if (g !== lastGroup) { const h = document.createElement("li"); h.className = "vgrp"; h.textContent = g + " — " + list.filter((x) => !!x.speaker === !!m.speaker).length; ul.append(h); lastGroup = g; }
      }
      const li = document.createElement("li");
      li.dataset.member = m.id;
      if (stage && !m.speaker) li.classList.add("aud");
      const name = document.createElement("span"); name.className = "name"; name.textContent = app.dispName ? app.dispName(m.nick) : m.nick;
      const tags = [];
      if (m.deaf) tags.push("surdo"); else if (!m.mic) tags.push("mudo");
      if (m.cam) tags.push("cam");
      if (m.screen) tags.push("ao vivo");
      const t = document.createElement("span"); t.className = "tags";
      if (m.deaf) t.append(icon("headphones-off")); else if (!m.mic) t.append(icon("mic-off"));
      if (m.cam) t.append(icon("video"));
      if (m.screen) {
        const live = document.createElement("b"); live.className = "live"; live.textContent = "AO VIVO";
        // na call: clicar no AO VIVO mostra a tela da pessoa grande
        if (inCall && m.ch === myCh) {
          live.classList.add("click"); live.title = "Assistir à tela de " + m.nick;
          live.addEventListener("click", (e) => { e.stopPropagation(); focused.clear(); focused.add(m.id + ":screen"); userPicked = true; $("call").classList.remove("min"); renderTiles(); refreshButtons(); });
        }
        t.append(live);
      }
      if (stage && m.hand) { t.append(icon("hand")); tags.push("levantou a mão"); }
      t.title = tags.join(" · ");
      if (m.id !== socket.id && localMuted(m.nick)) { const lm = icon("volume-off"); lm.classList.add("lmute"); t.prepend(lm); tags.unshift("silenciado por você"); t.title = tags.join(" · "); }
      li.append(avatar(m.nick), name, t);
      if (m.id !== socket.id) onMenu(li, (x, y) => userMenu(m, x, y));
      // a moderacao convida para o palco ou manda para a plateia
      if (stage && app.can && app.can("members")) {
        li.classList.add("click");
        li.addEventListener("click", (e) => {
          e.stopPropagation();
          app.showMenu([m.speaker ? ["Mover para a plateia", "users", () => view.emit("stage:speaker", { sid: m.id, on: false })] : ["Convidar para falar", "mic", () => view.emit("stage:speaker", { sid: m.id, on: true })]], e.clientX, e.clientY);
        });
      }
      ul.append(li);
    }
    });
    refreshButtons();
    app.callNicks = new Set(allMembers.map((m) => m.nick));
    app.renderPeople();
  }

  // sons da call (como no Discord): alguem entrou ou saiu do seu canal, alguem comecou ou parou de mostrar a tela
  let seenMembers = null, seenLive = null;
  function callSounds() {
    const ids = new Set(members.map((m) => m.id)), live = new Set(members.filter((m) => m.screen && m.id !== socket.id).map((m) => m.id));
    if (seenMembers) {
      const came = [...ids].some((id) => id !== socket.id && !seenMembers.has(id));
      const went = [...seenMembers].some((id) => id !== socket.id && !ids.has(id));
      const liveOn = [...live].some((id) => !seenLive.has(id)), liveOff = [...seenLive].some((id) => !live.has(id) && ids.has(id));
      if (liveOn) sfx("streamStart"); else if (liveOff) sfx("streamEnd");
      else if (came) sfx("userJoin"); else if (went) sfx("userLeave");
    }
    seenMembers = ids; seenLive = live;
  }
  // servidor da tela: so a barra da esquerda (quem esta em cada canal de voz)
  view.on("call:members", (list) => {
    allMembers = Array.isArray(list) ? list : [];
    renderSidebar(); refreshButtons();
  });
  // servidor da call: quem esta comigo
  const onCallMembers = (list) => {
    const wasAudience = audience();
    callAll = Array.isArray(list) ? list : [];
    if (here()) callStage = isStageCh(myCh);
    // plateia do palco fica muda (e sem camera/tela); virar orador libera
    if (inCall && audience()) {
      if (micOn) { micOn = false; applyMic(); }
      if (camStream) toggleCam();
      if (screenStream) stopScreen();
    } else if (inCall && wasAudience && isStageCh(myCh)) setNote("Você agora é orador no palco. Ligue o microfone para falar.");
    members = inCall && myCh ? callAll.filter((m) => m.ch === myCh) : [];
    if (inCall) callSounds();
    if (inCall) {
      const ids = new Set(members.map((m) => m.id));
      for (const id of [...peers.keys()]) if (!ids.has(id)) closePeer(id);
      for (const id of peers.keys()) applyVolume(id);
    }
    refreshButtons(); renderTiles();
  };

  // Indicador de quem esta falando (borda verde), como no Discord
  let lastHeard = 0;
  setInterval(() => {
    // barra de teste e dica do microfone (na call ou testando)
    if (!$("settings").hidden && micAnalyser) {
      const lv = level(micAnalyser) * (prefs.micGain / 100);
      $("micMeter").style.width = Math.min(100, lv * 400) + "%";
      if (lv > 0.02) lastHeard = Date.now();
      const hint = $("micHint");
      let text = "Fale e veja a barra se mexer.", warn = false;
      if (ctx && ctx.state !== "running") { text = "O som do navegador está pausado: clique em qualquer lugar da página."; warn = true; }
      else if (inCall && prefs.ptt && !pttHeld) text = "Apertar para falar está ligado: os outros só te ouvem enquanto você segura ESPAÇO.";
      else if (inCall && !micOn) { text = "Seu microfone está desligado na call: clique no microfone da barra para ligar."; warn = true; }
      else if (prefs.micGain === 0) { text = "O volume do microfone está em 0%."; warn = true; }
      else if (!rawTrack() || rawTrack().readyState === "ended") { text = "O microfone parou de funcionar. Escolha ele de novo na lista."; warn = true; }
      else if (rawTrack().muted) { text = "O sistema está mandando silêncio: o microfone está mutado no fone (botão ou haste levantada) ou nas configurações de som do Windows."; warn = true; }
      else if (Date.now() - lastHeard > 4000) { text = "Não estou ouvindo nada de \"" + rawTrack().label + "\". Confira se o microfone do fone não está mutado e teste a opção \"Padrão\" da lista."; warn = true; }
      if (hint.textContent !== text) { hint.textContent = text; hint.className = "hint" + (warn ? " warn" : ""); }
    }
    if (!inCall) { if (app.speakingNicks.size) app.speakingNicks = new Set(); return; }
    if (prefs.sens && micAnalyser) {
      const loud = level(micAnalyser) * (prefs.micGain / 100) > prefs.sens / 250;
      if (loud) gateUntil = Date.now() + 350;
      const open = Date.now() < gateUntil;
      if (open !== gateOpen) { gateOpen = open; applyMic(); }
    } else if (!gateOpen) { gateOpen = true; applyMic(); }
    const speaking = new Set();
    if (micAnalyser && micLive() && level(micAnalyser) * (prefs.micGain / 100) > 0.04) speaking.add(socket.id);
    for (const [id, p] of peers) if (p.analyser && level(p.analyser) > 0.04) speaking.add(id);
    app.speakingNicks = new Set(callAll.filter((m) => speaking.has(m.id)).map((m) => m.nick)); // boca dos bonecos da Mesa do Blefe
    document.querySelectorAll("#tiles .tile").forEach((el) => el.classList.toggle("speaking", !el.classList.contains("screen") && speaking.has(el.dataset.member)));
    document.querySelectorAll(".vpeople li").forEach((li) => li.classList.toggle("speaking", speaking.has(li.dataset.member)));
  }, 120);

  // Tela de outra pessoa sem imagem: mostra "Carregando a tela..." (e nao um quadro preto) e, se a imagem nao
  // chegar em alguns segundos, pede para quem compartilha mandar de novo so para voce (ate 4 vezes).
  const screenWait = new Map(); // id da pessoa -> { since, asked, last }
  setInterval(() => {
    if (!inCall || !here()) { screenWait.clear(); return; }
    const now = Date.now();
    for (const m of members) {
      if (m.id === socket.id || !m.screen) { screenWait.delete(m.id); continue; }
      const tile = tiles.get(m.id + ":screen"), v = tile && tile.querySelector("video");
      const vt = v && v.srcObject && v.srcObject.getVideoTracks()[0];
      // sem imagem nenhuma ainda, ou a imagem parou de chegar (o navegador marca o video como "mudo")
      const ok = !!(v && v.videoWidth > 0 && vt && !vt.muted);
      if (tile) tile.classList.toggle("loading", !(v && v.videoWidth > 0));
      if (ok) { screenWait.delete(m.id); if (tile) tile.dataset.msg = "Carregando a tela..."; continue; }
      let w = screenWait.get(m.id);
      if (!w || w.screen !== m.screen) { w = { screen: m.screen, since: now, asked: 0, last: now }; screenWait.set(m.id, w); }
      // depois de 8 s sem imagem pergunta para quem compartilha se a imagem esta saindo de la (a cada 8 s)
      if (now - w.since >= 8000 && (!w.diagReqAt || now - w.diagReqAt >= 8000)) {
        w.diagReqAt = now;
        socket.emit("call:signal", { to: m.id, diagReq: true });
        screenRecv(m.id, v && v.srcObject).then((r) => { w.recv = r; });
      }
      if (tile) tile.dataset.msg = screenMsg(m, w);
      if (v && v.paused) v.play().catch(() => {});
      if (now - w.last >= 6000 && w.asked < 4) {
        w.asked++; w.last = now;
        socket.emit("call:signal", { to: m.id, resend: true });
        if (!tile) renderTiles();
      }
    }
  }, 1000);

  // o que aparece no lugar da tela enquanto a imagem nao chega
  function screenMsg(m, w) {
    const d = w.diag, r = w.recv, who = app.dispName ? app.dispName(m.nick) : m.nick;
    if (!d || Date.now() - w.since < 8000) return "Carregando a tela...";
    if (!d.live) return "A tela de " + who + " parou. Peça para compartilhar de novo.";
    if (d.local === 0 || (!d.encoded && (d.local < 0 || d.muted || !d.w))) return "A tela de " + who + " está sem imagem no próprio computador. Peça para parar e compartilhar a \"Tela inteira\" (janela minimizada ou jogo em tela cheia fica preto).";
    if (d.sent > 0 && r && !r.frames) return "A imagem sai do computador de " + who + ", mas não chega aqui: a internet de um de vocês está segurando o vídeo. Saiam e entrem de novo na call.";
    return "Carregando a tela... (" + (d.sent || 0) + " imagens enviadas, " + (r ? r.frames : 0) + " recebidas)";
  }

  // ---------- apertar para falar ----------
  let pttHeld = false, gateOpen = true, gateUntil = 0;
  const micLive = () => micOn && (!prefs.ptt || pttHeld) && (!prefs.sens || gateOpen);
  function applyMic() {
    const t = micTrack();
    if (rawTrack() && t !== rawTrack()) rawTrack().enabled = true; // o ajuste de volume precisa do som cru ligado
    if (t) t.enabled = micLive();
  }
  function setPtt(held) {
    if (pttHeld === held) return;
    pttHeld = held;
    if (inCall && prefs.ptt) sfx(held ? "pttOn" : "pttOff");
    $("pttBtn").classList.toggle("held", held);
    applyMic();
  }
  const typingTarget = (t) => t && (t.closest("input, textarea, select, [contenteditable]") !== null);
  document.addEventListener("keydown", (e) => {
    if (!inCall || !prefs.ptt || e.code !== "Space" || typingTarget(e.target)) return;
    e.preventDefault();
    setPtt(true);
  });
  document.addEventListener("keyup", (e) => { if (e.code === "Space") setPtt(false); });
  window.addEventListener("blur", () => setPtt(false));
  const ptt = $("pttBtn");
  ptt.addEventListener("pointerdown", (e) => { e.preventDefault(); ptt.setPointerCapture(e.pointerId); setPtt(true); });
  for (const ev of ["pointerup", "pointercancel", "lostpointercapture"]) ptt.addEventListener(ev, () => setPtt(false));
  $("simpleMic").checked = prefs.simple;
  $("simpleMic").addEventListener("change", async (e) => {
    prefs.simple = e.target.checked; store.set("cp-simplemic", prefs.simple ? "on" : "off");
    if (!inCall && !preview) return;
    lastHeard = Date.now();
    try { await startMic(); syncMicTrack(); } catch { setNote("ERRO: não deu para usar esse microfone.", true); }
  });

  // ---------- diagnostico: testa o microfone de jeitos diferentes e mostra o que chega ----------
  async function measureStream(stream, ms) {
    const c = new (window.AudioContext || window.webkitAudioContext)();
    await c.resume().catch(() => {});
    const an = c.createAnalyser(); an.fftSize = 512;
    c.createMediaStreamSource(stream).connect(an);
    let max = 0;
    const end = Date.now() + ms;
    while (Date.now() < end) { await new Promise((r) => setTimeout(r, 100)); max = Math.max(max, level(an)); }
    const state = c.state;
    c.close().catch(() => {});
    return { max, state };
  }
  const pct = (v) => Math.round(v * 1000) / 10 + "%";
  $("micDiag").addEventListener("click", async () => {
    const out = $("diagOut"), lines = [];
    const show = () => { out.hidden = false; out.textContent = lines.join("\n"); };
    const btn = $("micDiag"); btn.disabled = true;
    lines.push("FALE SEM PARAR durante o teste (uns 9 segundos)...", ""); show();
    lines.push("Navegador: " + navigator.userAgent.replace(/^.*\) /, ""));
    if (ctx) lines.push("Som do site: " + ctx.state + (inCall ? " (na call)" : " (teste)"));
    const t = rawTrack();
    if (t) lines.push("Microfone em uso: " + t.label + " | ligado: " + t.enabled + " | mudo pelo sistema: " + t.muted + " | estado: " + t.readyState);
    lines.push("Mic na call: " + (micOn ? "ligado" : "DESLIGADO") + " | apertar para falar: " + (prefs.ptt ? "SIM" : "não") + " | volume: " + prefs.micGain + "%");
    show();
    const tests = [
      ["1. Padrão do Windows, sem filtros", { audio: true }],
      ["2. Microfone escolhido, sem filtros", { audio: { deviceId: ($("micSelect").value || prefs.micId) ? { exact: $("micSelect").value || prefs.micId } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: false } }],
      ["3. Microfone escolhido, com filtros", { audio: { deviceId: ($("micSelect").value || prefs.micId) ? { exact: $("micSelect").value || prefs.micId } : undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true } }],
    ];
    const res = [];
    const chosenId = $("micSelect").value || prefs.micId;
    let chosenLabel = "";
    for (const [name, c] of tests) {
      try {
        const st = await navigator.mediaDevices.getUserMedia(c);
        const tr = st.getAudioTracks()[0];
        if (c === tests[1][1]) chosenLabel = tr.label;
        const m = await measureStream(st, 3000);
        lines.push(name + ": " + (m.max > 0.01 ? "OUVIU (" + pct(m.max) + ")" : "SILÊNCIO (" + pct(m.max) + ")") + " | " + tr.label + (tr.muted ? " | mudo pelo sistema" : ""));
        res.push(m.max > 0.01);
        st.getTracks().forEach((x) => x.stop());
      } catch (e) { lines.push(name + ": ERRO " + e.name + " " + e.message); res.push(false); }
      show();
    }
    // o que esta saindo de verdade para cada pessoa da call
    for (const [id, p] of peers) {
      try {
        const stats = await p.pc.getStats();
        let sent = 0, lvl = null;
        stats.forEach((r) => {
          if (r.type === "outbound-rtp" && r.kind === "audio") sent += r.bytesSent || 0;
          if (r.type === "media-source" && r.kind === "audio" && r.audioLevel !== undefined) lvl = r.audioLevel;
        });
        const m = members.find((x) => x.id === id);
        lines.push("Enviando para " + (m ? m.nick : "?") + ": " + Math.round(sent / 1024) + " KB" + (lvl !== null ? " | nível " + pct(lvl) : "") + " | conexão: " + p.pc.connectionState);
      } catch {}
    }
    lines.push("");
    if (!res.some(Boolean)) lines.push("RESULTADO: o navegador não recebe som de nenhum jeito. O problema está no fone, no Windows ou na permissão do navegador, não no site. Teste em outro navegador (Chrome) ou em outro site de teste de microfone.");
    else if (res[1] && t && chosenLabel && t.label !== chosenLabel) {
      lines.push("RESULTADO: a call estava usando \"" + t.label + "\", mas quem funciona é \"" + chosenLabel + "\". Troquei para ele. Fale de novo e veja a barra.");
      try { prefs.micId = chosenId; store.set("cp-mic", chosenId); await startMic(); syncMicTrack(); fillDevices(); } catch {}
    }
    else if (res[1] && !res[2]) { lines.push("RESULTADO: o microfone funciona SEM filtros. Liguei a opção \"Microfone sem filtros\" para você."); if (!prefs.simple) $("simpleMic").click(); }
    else if (res[0] && !res[1]) lines.push("RESULTADO: o padrão do Windows funciona, mas o microfone escolhido não. Escolha \"Padrão\" na lista de entrada.");
    else lines.push("RESULTADO: o microfone chega no navegador. Se mesmo assim ninguém te ouve, me mande um print deste texto.");
    show();
    btn.disabled = false;
  });

  $("pttCheck").checked = prefs.ptt;
  $("pttCheck").addEventListener("change", (e) => {
    prefs.ptt = e.target.checked; store.set("cp-ptt", prefs.ptt ? "on" : "off");
    setPtt(false); applyMic(); refreshButtons();
  });

  // ---------- assistir junto (YouTube sincronizado) ----------
  let watchState = null, player = null, playerVid = null, suppressUntil = 0, ytReady = null;
  const watchOffset = () => (watchState ? watchState.localOffset : 0);
  const expectedPos = () => !watchState ? 0 : watchState.playing ? watchState.pos + (Date.now() - watchOffset() - watchState.at) / 1000 : watchState.pos;
  function loadYT() {
    if (ytReady) return ytReady;
    ytReady = new Promise((ok) => {
      if (window.YT && window.YT.Player) return ok();
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { if (prev) prev(); ok(); };
      const sc = document.createElement("script"); sc.src = "https://www.youtube.com/iframe_api"; document.head.append(sc);
    });
    return ytReady;
  }
  const onWatch = (w) => {
    watchState = w ? { ...w, localOffset: Date.now() - w.now } : null;
    syncWatch();
  };
  async function syncWatch() {
    const box = $("watch");
    if (!inCall || !watchState || (watchState.ch && watchState.ch !== myCh)) { box.hidden = true; if (player) { try { player.destroy(); } catch {} player = null; playerVid = null; $("ytBox").replaceChildren(Object.assign(document.createElement("div"), { id: "ytPlayer" })); } return; }
    box.hidden = false;
    $("watchInfo").textContent = (watchState.playing ? "assistindo junto" : "pausado") + " | colocado por " + watchState.by;
    setIcon($("watchToggle"), watchState.playing ? "pause" : "play", watchState.playing ? "Pausar" : "Tocar");
    await loadYT();
    if (!watchState) return;
    if (!player) {
      playerVid = watchState.id;
      suppressUntil = Date.now() + 2500;
      player = new YT.Player("ytPlayer", {
        videoId: watchState.id,
        playerVars: { autoplay: 1, playsinline: 1, rel: 0, start: Math.floor(expectedPos()) },
        events: { onReady: applyWatch, onStateChange: onLocalChange },
      });
      return;
    }
    if (playerVid !== watchState.id) { playerVid = watchState.id; suppressUntil = Date.now() + 2500; player.loadVideoById(watchState.id, expectedPos()); }
    applyWatch();
  }
  function applyWatch() {
    if (!player || !player.getCurrentTime || !watchState) return;
    suppressUntil = Date.now() + 1200;
    const want = expectedPos();
    if (Math.abs(player.getCurrentTime() - want) > 1.5) player.seekTo(want, true);
    if (watchState.playing) player.playVideo(); else player.pauseVideo();
    player.setVolume(prefs.master);
    if (deaf) player.mute(); else player.unMute();
  }
  // a pessoa mexeu no proprio player (play, pause ou pulou): avisa todo mundo
  function onLocalChange(e) {
    if (!watchState || Date.now() < suppressUntil) return;
    const cur = player.getCurrentTime();
    if (e.data === YT.PlayerState.PLAYING && (!watchState.playing || Math.abs(cur - expectedPos()) > 2)) socket.emit("watch:control", { action: "play", pos: cur });
    else if (e.data === YT.PlayerState.PAUSED && watchState.playing) socket.emit("watch:control", { action: "pause", pos: cur });
  }
  setInterval(() => { // corrige quem atrasou ou adiantou
    if (player && watchState && watchState.playing && player.getCurrentTime && Math.abs(player.getCurrentTime() - expectedPos()) > 2.5) applyWatch();
  }, 3000);
  $("watchBtn").addEventListener("click", (e) => { e.stopPropagation(); actsMenu($("watchBtn")); });
  $("watchForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const url = $("watchUrl").value.trim();
    if (!url) return;
    socket.emit("watch:set", url);
    $("watchUrl").value = ""; $("watchForm").hidden = true;
  });
  $("watchToggle").addEventListener("click", () => {
    if (!watchState) return;
    const pos = player && player.getCurrentTime ? player.getCurrentTime() : expectedPos();
    socket.emit("watch:control", { action: watchState.playing ? "pause" : "play", pos });
  });
  $("watchStop").addEventListener("click", () => socket.emit("watch:stop"));

  $("callBtn").addEventListener("click", () => {
    if (!here()) return join(firstVoice());
    $("call").classList.toggle("min", false);
    $("call").scrollIntoView({ block: "nearest" });
  });
  $("leaveBtn").addEventListener("click", leave);
  $("vpLeave").addEventListener("click", leave);
  // clicar num canal de voz: entra; se ja esta em outro, muda para este; se e o seu, mostra a call
  document.addEventListener("click", async (e) => {
    const vc = e.target.closest(".chan.voice[data-voice]");
    if (!vc || e.target.closest(".cgear")) return;
    document.body.classList.remove("railopen");
    const ch = vc.dataset.voice;
    if (here() && myCh === ch) { $("call").classList.toggle("min", false); refreshButtons(); return; }
    join(ch); // em outra call (outro canal ou servidor): sai dela e entra nesta
  });
  // "Voz conectada": clicar no canal/servidor volta para o servidor da call (com a call na tela)
  $("vpWhere").addEventListener("click", () => {
    if (!inCall) return;
    if (!here() && window.ChatPedroAuth) window.ChatPedroAuth.goServer(callSrv);
    else { $("call").hidden = false; $("call").classList.remove("min"); refreshButtons(); }
  });
  $("upMic").addEventListener("click", toggleMic);
  $("upDeaf").addEventListener("click", toggleDeaf);
  $("micBtn").addEventListener("click", toggleMic);
  $("deafBtn").addEventListener("click", toggleDeaf);
  $("camBtn").addEventListener("click", toggleCam);
  $("screenBtn").addEventListener("click", toggleScreen);
  $("minBtn").addEventListener("click", () => { $("call").classList.toggle("min"); refreshButtons(); });

  // Arrastar a borda de baixo muda a altura da call; fica guardado no navegador
  const callEl = $("call");
  // no minimo cabe uma fileira de fotos e a barra de botoes
  const minH = () => ((callEl.querySelector(".ctray") || {}).offsetHeight || 64) + 104;
  const maxH = () => Math.max(minH(), (callEl.parentElement ? callEl.parentElement.clientHeight : innerHeight) - 160);
  const setCallH = (h) => {
    if (!h) { callEl.style.height = ""; callEl.classList.remove("sized"); return; }
    callEl.style.height = Math.round(Math.min(maxH(), Math.max(minH(), h))) + "px";
    callEl.classList.add("sized");
  };
  setCallH(Number(store.get("cp-callh")) || 0);
  $("callResize").addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startY = e.clientY, startH = callEl.getBoundingClientRect().height;
    callEl.classList.add("resizing"); document.body.classList.add("call-resizing");
    const move = (ev) => setCallH(startH + ev.clientY - startY);
    const up = () => {
      removeEventListener("pointermove", move); removeEventListener("pointerup", up); removeEventListener("pointercancel", up);
      callEl.classList.remove("resizing"); document.body.classList.remove("call-resizing");
      store.set("cp-callh", parseInt(callEl.style.height) || "");
    };
    addEventListener("pointermove", move); addEventListener("pointerup", up); addEventListener("pointercancel", up);
  });
  $("callResize").addEventListener("dblclick", () => { setCallH(0); store.set("cp-callh", ""); });
  addEventListener("resize", () => { if (callEl.classList.contains("sized")) setCallH(parseInt(callEl.style.height)); });
  // "..." da call: configuracoes, esconder os videos e apertar para falar
  $("moreBtn").addEventListener("click", (e) => {
    e.stopPropagation();
    const r = $("moreBtn").getBoundingClientRect(), min = $("call").classList.contains("min");
    app.showMenu([
      ["Configurações de voz e vídeo", "ugear", openSettings],
      [min ? "Mostrar os vídeos" : "Esconder os vídeos", min ? "chevron-down" : "chevron-up", () => $("minBtn").click()],
      [prefs.ptt ? "Desligar \"apertar para falar\"" : "Ligar \"apertar para falar\"", "hand", () => $("pttCheck").click()],
    ], r.left, r.bottom + 6);
  });
  // atividades: assistir YouTube junto (na call), poker e truco
  function actsMenu(anchor, up) {
    const r = anchor.getBoundingClientRect();
    const items = [
      inCall ? ["Assistir YouTube junto", "play", () => { $("watchForm").hidden = !$("watchForm").hidden; if (!$("watchForm").hidden) { sfx("activity"); $("watchUrl").focus(); } }] : null,
      ["Poker", "spade", () => { sfx("activity"); $("actOpen").click(); }],
      ["Truco", "club", () => { sfx("activity"); $("trOpen").click(); }],
      ["Mesa do Blefe", "bluff", () => { sfx("activity"); $("blOpen").click(); }],
    ];
    app.showMenu(items, r.left, up ? r.top - 8 - items.filter(Boolean).length * 40 : r.bottom + 6);
  }
  app.actsMenu = actsMenu;
  $("micMenuBtn").addEventListener("click", (e) => { e.stopPropagation(); if (app.openDeviceMenu) app.openDeviceMenu($("micMenuBtn"), "audioinput"); });
  $("vpCam").addEventListener("click", () => $("camBtn").click());
  $("vpScreen").addEventListener("click", () => $("screenBtn").click());
  $("vpAct").addEventListener("click", (e) => { e.stopPropagation(); actsMenu($("vpAct"), true); });
  // como no Discord: o botao de onda abre a janelinha da supressao de ruido (settings.js)
  $("vpNoise").addEventListener("click", (e) => { e.stopPropagation(); if (app.openNoisePop) app.openNoisePop($("vpNoise")); });
  // conversa privada: ligar e ligar com video pelo topo (como no Discord)
  $("dmCallBtn").addEventListener("click", () => { if (!here()) join(firstVoice()); else { $("call").classList.remove("min"); refreshButtons(); } });
  $("dmVideoBtn").addEventListener("click", () => joinCall(true));
  // atender uma chamada (janelinha "Chamada recebida..." do ring.js)
  async function joinCall(video) {
    // logo depois de abrir a pagina os canais podem ainda nao ter chegado
    for (let i = 0; i < 40 && !firstVoice(); i++) await new Promise((r) => setTimeout(r, 150));
    if (!here()) await join(firstVoice(), video);
    if (video && inCall && !camStream) toggleCam();
  }
  app.joinCall = joinCall;
  // veio da janelinha em outra pagina (/s/<conversa>?atender=voz|video): entra na chamada sozinho
  const answerParam = new URLSearchParams(location.search).get("atender");
  window.addEventListener("beforeunload", () => { if (inCall) socket.emit("call:leave"); });

  let answered = false;
  app.onJoin = () => {
    refreshButtons(); renderSidebar();
    // atender: veio do endereco (?atender=) ou da janelinha em outra conversa (app.pendingAnswer, sem recarregar)
    const ans = app.pendingAnswer || (!answered && answerParam);
    if (ans && !app.answering) {
      answered = true; app.pendingAnswer = null;
      app.answering = app.serverId;
      if (answerParam) history.replaceState(null, "", location.pathname);
      joinCall(ans === "video").finally(() => { app.answering = null; });
    }
  };
  app.renderVoice = renderSidebar;
  app.isDeaf = () => deaf;
  app.inCall = () => inCall;
  refreshButtons();
  renderSidebar();
})();
