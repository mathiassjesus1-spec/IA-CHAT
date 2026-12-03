// The PC island's page: shows what main sends ({rosto, bichos, nome, selo, tipo, titulo, texto, desde, trabalhando,
// falando, botoes}) and sends back the button tapped. Small by default (ChatGroup's pill: face, name, state); the mouse
// over it opens the rest. Nothing else runs here.
(() => {
  const $ = (id) => document.getElementById(id);
  let desde = 0;
  let timer = null;
  let tem = false;
  const relogio = () => {
    if (!desde) { $("tempo").textContent = ""; return; }
    const s = Math.max(0, Math.floor((Date.now() - desde) / 1000));
    $("tempo").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };
  // Opens while the mouse is over it; main lets the clicks in only then, so the pill never blocks the screen.
  const ilha = $("ilha");
  const abrir = (sim) => {
    ilha.classList.toggle("aberta", sim && tem);
    window.ilhaPc?.dentro?.(sim && tem);
  };
  ilha.addEventListener("mouseenter", () => abrir(true));
  ilha.addEventListener("mouseleave", () => abrir(false));
  window.abrirIlha = abrir;
  window.mostrarIlha = (estado) => {
    if (!estado) { tem = false; abrir(false); ilha.hidden = true; return; }
    tem = true;
    // The bot's own face when the page sent it; the app's mascot only while it hasn't.
    const png = (value) => typeof value === "string" && value.startsWith("data:image/png;base64,");
    const rosto = png(estado.rosto) ? estado.rosto : "";
    // Several bots: their faces side by side, in place of the one face.
    const bichos = (Array.isArray(estado.bichos) ? estado.bichos : []).filter((b) => b && png(b.rosto)).slice(0, 3);
    const varios = bichos.length > 1;
    const pilha = $("bichos");
    const chave = JSON.stringify(bichos.map((b) => [b.rosto.length, b.rosto.slice(-24), b.trabalhando === true]));
    if (varios && pilha.dataset.chave !== chave) {
      pilha.dataset.chave = chave;
      pilha.replaceChildren(...bichos.map((b) => {
        const img = document.createElement("img");
        img.alt = "";
        img.src = b.rosto;
        if (b.trabalhando === true) img.className = "trab";
        return img;
      }));
    }
    pilha.hidden = !varios;
    if (rosto && $("rosto").getAttribute("src") !== rosto) $("rosto").src = rosto;
    $("rosto").hidden = !rosto || varios;
    $("bicho").toggleAttribute("hidden", Boolean(rosto) || varios);
    $("nome").textContent = String(estado.nome || estado.titulo || "");
    // The state word: from the page, else the start of its text ("Ouvindo · ...").
    const tipo = ["chamada", "mudo", "trabalhando", "aprovacao", "pronto"].includes(estado.tipo) ? estado.tipo : estado.trabalhando ? "trabalhando" : "chamada";
    const palavra = String(estado.selo || String(estado.texto ?? "").split(" · ")[0] || "");
    $("selo").className = `selo ${tipo}`;
    $("selo").hidden = !palavra;
    $("selo-texto").textContent = palavra;
    $("ondas").hidden = tipo !== "chamada" && tipo !== "mudo";
    $("anel").hidden = tipo !== "trabalhando";
    $("texto").textContent = String(estado.texto ?? "");
    $("texto").hidden = !estado.texto;
    desde = Number(estado.desde) || 0;
    ilha.classList.toggle("trabalhando", estado.trabalhando === true);
    ilha.classList.toggle("falando", estado.falando === true);
    const botoes = $("botoes");
    botoes.replaceChildren(...(Array.isArray(estado.botoes) ? estado.botoes : []).slice(0, 2).map((b) => {
      const el = document.createElement("button");
      el.className = `botao ${String(b.tipo ?? "")}`;
      el.textContent = String(b.rotulo ?? "");
      el.onclick = (event) => { event.stopPropagation(); window.ilhaPc?.toque(String(b.acao ?? "")); };
      return el;
    }));
    relogio();
    if (timer) clearInterval(timer);
    timer = desde ? setInterval(relogio, 1000) : null;
    ilha.hidden = false;
  };
})();
