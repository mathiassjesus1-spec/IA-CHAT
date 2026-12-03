// The PC island's page: shows what main sends ({rosto, bichos, titulo, texto, desde, trabalhando, falando, botoes}) and sends back
// the button tapped. Nothing else runs here.
(() => {
  const $ = (id) => document.getElementById(id);
  let desde = 0;
  let timer = null;
  const relogio = () => {
    if (!desde) { $("tempo").textContent = ""; return; }
    const s = Math.max(0, Math.floor((Date.now() - desde) / 1000));
    $("tempo").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };
  window.mostrarIlha = (estado) => {
    const ilha = $("ilha");
    if (!estado) { ilha.hidden = true; return; }
    // The bot's own face when the page sent it; the app's mascot only while it hasn't.
    const png = (value) => typeof value === "string" && value.startsWith("data:image/png;base64,");
    const rosto = png(estado.rosto) ? estado.rosto : "";
    // Several bots (Chat on and the bots it set to work): their faces side by side, in place of the one face.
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
    $("titulo").textContent = String(estado.titulo ?? "");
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
      el.onclick = () => window.ilhaPc?.toque(String(b.acao ?? ""));
      return el;
    }));
    relogio();
    if (timer) clearInterval(timer);
    timer = desde ? setInterval(relogio, 1000) : null;
    ilha.hidden = false;
  };
})();
