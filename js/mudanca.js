// =====================================================================
//  Aviso de mudança de endereço: faixa vermelha fixa + janela ao abrir
// =====================================================================
(() => {
  const NOVO = "https://lucascardosoex.github.io/diex/amigo-oculto/";
  const el = (tag, cls, txt) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt) e.textContent = txt;
    return e;
  };
  const link = (cls, txt) => {
    const a = el("a", cls, txt);
    a.href = NOVO;
    return a;
  };

  function montar() {
    // faixa vermelha fixa no topo (sempre visível)
    const faixa = el("div", "mudanca-faixa");
    faixa.setAttribute("role", "alert");
    faixa.append(el("span", null, "⚠️ Este site mudou de endereço!"), link("mudanca-faixa-link", "Ir para o novo site →"));
    document.body.prepend(faixa);
    document.body.classList.add("com-mudanca");

    // janela grande ao abrir
    const fundo = el("div", "mudanca-fundo");
    const box = el("div", "mudanca-janela");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-labelledby", "mudanca-titulo");
    const titulo = el("h2", null, "O Amigo Oculto mudou de casa!");
    titulo.id = "mudanca-titulo";
    const end = el("p", "mudanca-endereco");
    end.append(link(null, NOVO.replace("https://", "")));
    const ir = link("mudanca-ir", "Ir para o novo site");
    const ficar = el("button", "mudanca-ficar", "Continuar neste por enquanto");
    ficar.type = "button";
    ficar.onclick = () => fundo.remove();
    box.append(
      el("div", "mudanca-icone", "🚨"),
      titulo,
      el("p", null, "O site agora faz parte do novo site do DiEx. Este endereço vai sair do ar em breve: atualize o seu favorito."),
      end,
      ir,
      ficar,
    );
    fundo.append(box);
    document.body.append(fundo);
    ir.focus();
    document.addEventListener("keydown", function esc(e) {
      if (e.key === "Escape" && fundo.isConnected) {
        fundo.remove();
        document.removeEventListener("keydown", esc);
      }
    });
  }
  if (document.body) montar();
  else document.addEventListener("DOMContentLoaded", montar);
})();
