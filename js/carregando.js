// =====================================================================
//  Tela de carregamento: imagens da galera passando + texto animado.
//  Roda antes de todo o resto (é bem pequeno) e some quando o site carrega.
//  Para trocar as imagens: coloque os arquivos em img/carregando/ e
//  atualize a lista abaixo.
// =====================================================================
(function () {
  "use strict";
  // Segurança: o site não roda dentro de moldura (iframe) de outro site,
  // para ninguém montar uma página falsa por cima e enganar cliques.
  if (window.top !== window.self) {
    try {
      window.top.location = window.location.href;
    } catch (e) {
      document.documentElement.innerHTML = "";
    }
    return;
  }
  var IMAGENS = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(function (n) {
    return "img/carregando/" + n + ".webp";
  });
  var FRASES = [
    "Embrulhando os presentes",
    "Misturando os nomes no chapéu",
    "Procurando a fita adesiva",
    "Escondendo quem tirou quem",
    "Esperando o Half-Life 3",
    "Lendo os termos de uso de ninguém",
    "Convencendo o Discord a colaborar",
  ];

  var tela = document.getElementById("carregamento");
  if (!tela) return;
  var fotos = tela.querySelectorAll(".carr-foto");
  var frase = tela.querySelector(".carr-frase");

  // ordem aleatória, sem repetir até passar todas
  var ordem = IMAGENS.slice().sort(function () {
    return Math.random() - 0.5;
  });
  var i = 0,
    camada = 0;
  function proxima() {
    var img = fotos[camada];
    var url = ordem[i++ % ordem.length];
    var pre = new Image();
    pre.onload = function () {
      img.src = url;
      img.classList.remove("sai");
      img.classList.add("entra");
      fotos[1 - camada].classList.remove("entra");
      fotos[1 - camada].classList.add("sai");
      camada = 1 - camada;
    };
    pre.src = url;
  }
  var f = Math.floor(Math.random() * FRASES.length);
  function trocaFrase() {
    frase.textContent = FRASES[f++ % FRASES.length];
  }
  proxima();
  var t1 = setInterval(proxima, 1300);
  var t2;
  if (Math.random() < 0.02 || /hl3/.test(location.search)) {
    frase.textContent = "Carregando Half-Life 3…";
    tela.classList.add("raro");
  } else {
    trocaFrase();
    t2 = setInterval(trocaFrase, 2200);
  }
  var inicio = Date.now();

  // chamado pelo app.js quando a primeira carga termina
  window.fimCarregamento = function () {
    if (!tela.isConnected) return;
    // fica pelo menos 0,7 s para não piscar quando a conexão é rápida
    var falta = Math.max(0, 700 - (Date.now() - inicio));
    setTimeout(function () {
      clearInterval(t1);
      clearInterval(t2);
      tela.classList.add("fim");
      setTimeout(function () {
        tela.remove();
      }, 450);
    }, falta);
  };
})();
