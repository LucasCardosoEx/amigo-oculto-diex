// =====================================================================
//  Amigo Oculto de Jogos DiEx — lógica do site
//  Todas as regras de verdade ficam no banco (setup.sql). Aqui é só a tela:
//  mesmo que alguém mexa neste arquivo pelo navegador, o banco recusa.
// =====================================================================
"use strict";

const CFG = window.AO_CONFIG;
// Versão deste código. Precisa ser igual ao versao.json e aos ?v= do index.html.
const VERSAO = "20261211f";
const $ = (s) => document.querySelector(s);
const BUCKET = "ao-capas";
const PRINTS = "ao-prints";
const MAX_PRINTS = 6;
const printsPendentes = new Map(); // para -> [Blob] (prints escolhidos e ainda não enviados)
const rascunhos = new Map(); // para -> { titulo, nota } (o que já foi digitado na lista)

let sb = null;
let session = null;
let perfis = {}; // id -> { id, nick, avatar }
let edicao = null; // { ano, fase, prazo, escolheram, versao, ... }
let participantes = [];
let pares = []; // antes de encerrar: só a sua linha; depois: todas
let sugestoes = []; // antes de encerrar: só as suas; depois: todas
let pedidosEntrada = []; // pedidos de quem chegou depois do sorteio (o seu, ou todos para o admin)
let trocasPrevias = [];
let pendentes = null; // { mostrar, pessoas } — quem ainda não escolheu (quando o admin libera) // pedidos de troca antes da revelação (o seu, ou todos para o admin)
let contagem = null; // { participantes, escolheram }
let souAdmin = false;
let carregou = false;
let ocupado = false;
const capas = new Map(); // caminho -> { url, expira }
let revelados = 0; // passo da revelação (só nesta aba)
let colunasNovas = true;
let edicoesReveladas = []; // [{ano, prazo, fase, encerrado_em}] das edições já reveladas
const resultados = new Map(); // ano -> pares daquela edição
let anoResultado = null; // edição aberta na aba Resultados
let historico = []; // edições antigas (2024, 2025…) vindas da tabela ao_historico
let editandoHist = null; // "ano-ordem" aberto para edição pelo admin // false se a atualizacao-1.sql ainda não foi rodada

// ---------------------------------------------------------------------
//  Guardar preferências no navegador (sem quebrar se estiver bloqueado)
// ---------------------------------------------------------------------
function lerLocal(chave) {
  try {
    return localStorage.getItem(chave);
  } catch {
    return null;
  }
}
function gravarLocal(chave, valor) {
  try {
    localStorage.setItem(chave, valor);
  } catch {}
}

// ---------------------------------------------------------------------
//  Sons
// ---------------------------------------------------------------------
// Sons só em momentos marcantes (sem som de clique)
const audios = {};
const VOLUME = 0.28; // volume geral, fixo
// multiplicador por som, calculado para todos soarem parecidos (o tambor um pouco mais alto)
const AJUSTE = { confirmar: 1.28, desistiu: 3.07, fase: 1.08, hl3: 0.55, hmm: 2.33, jogando: 1.17, primeiro: 0.69, resultado: 0.5, revelar: 1.92, sorteio: 1.92, tambor: 1.3, todos: 0.7, ultimodia: 3.57, zerou: 1.3, sugestao: 1.36, hover: 0.3, ost: 0.53, cancelar: 0.53, salvar: 1.24 };

// Para a trilha surpresa abaixando o volume aos poucos (ao sair da aba ou na revelação)
function pararOst() {
  const a = audios.ost;
  if (!a || a.paused) return;
  const passo = a.volume / 12;
  const t = setInterval(() => {
    if (a.volume - passo <= 0.01) {
      clearInterval(t);
      a.pause();
      return;
    }
    a.volume -= passo;
  }, 60);
}

function som(nome) {
  if (nome === "tambor" || nome === "revelar" || nome === "resultado") pararOst();
  try {
    let a = audios[nome];
    if (!a) {
      a = audios[nome] = new Audio(`songs/${nome}.mp3`);
      // a trilha (ost) é grande: só baixa quando for tocar
      a.preload = nome === "ost" ? "none" : "auto";
    }
    a.currentTime = 0;
    a.volume = Math.min(1, VOLUME * (AJUSTE[nome] || 1));
    const p = a.play();
    if (p) p.catch(() => {});
  } catch {}
}


// ---------------------------------------------------------------------
//  Confete (leve, some sozinho; desligado se o sistema pede menos animação)
// ---------------------------------------------------------------------
function confete(qtd = 80) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const cores = ["#ff4f6d", "#ffc94d", "#3ddc84", "#ffffff", "#9b7bff"];
  const box = el("div", "confete");
  for (let i = 0; i < qtd; i++) {
    const c = el("i");
    c.style.left = Math.random() * 100 + "vw";
    c.style.background = cores[i % cores.length];
    c.style.animationDelay = Math.random() * 0.5 + "s";
    c.style.animationDuration = 1.8 + Math.random() * 1.6 + "s";
    c.style.setProperty("--giro", Math.random() * 720 - 360 + "deg");
    c.style.setProperty("--x", Math.random() * 30 - 15 + "vw");
    box.append(c);
  }
  document.body.append(box);
  setTimeout(() => box.remove(), 4000);
}

// ---------------------------------------------------------------------
//  Utilidades de tela (tudo com textContent: nada do usuário vira HTML)
// ---------------------------------------------------------------------
function el(tag, classe, texto) {
  const e = document.createElement(tag);
  if (classe) e.className = classe;
  if (texto != null) e.textContent = texto;
  return e;
}

// Botões que já tocam um som próprio não tocam o "confirmar" do clique
function semSom(e) {
  e.dataset.semSom = "";
  return e;
}

// Botão "Cancelar" de formulário: toca o som de cancelar (e não o de confirmar)
function botaoCancelar(acao, texto = "Cancelar", classe = "ghost") {
  return semSom(
    botao(texto, classe, () => {
      som("cancelar");
      acao();
    }),
  );
}

function botao(texto, classe, acao) {
  const b = el("button", classe, texto);
  b.type = "button";
  if (acao) b.onclick = acao;
  return b;
}

function linkAba(rota, texto, classe) {
  const a = el("a", classe, texto);
  a.href = "#/" + rota;
  return a;
}

function toast(msg, alerta = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  t.classList.toggle("alerta", alerta);
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 4000);
}

function aviso(msg, erro) {
  const a = $("#aviso");
  a.textContent = msg || "";
  a.hidden = !msg;
  a.classList.toggle("err", !!erro);
}

// Janela de confirmação bonita. Devolve true (confirmou) ou false.
function pergunta(titulo, texto, { ok = "Confirmar", perigo = false, icone = "🎁" } = {}) {
  const d = $("#janela-pergunta");
  $("#pergunta-titulo").textContent = titulo;
  $("#pergunta-texto").textContent = texto || "";
  $("#pergunta-icone").textContent = icone;
  const sim = $("#pergunta-sim");
  sim.textContent = ok;
  sim.className = perigo ? "primario perigo-forte" : "primario";
  return new Promise((resolve) => {
    const fim = (v) => {
      d.onclose = null;
      if (d.open) d.close();
      resolve(v);
    };
    sim.onclick = () => {
      d.dataset.confirmado = "1"; // fechou confirmando: sem som de cancelar
      fim(true);
    };
    $("#pergunta-nao").onclick = () => fim(false);
    d.onclose = () => fim(false); // Esc
    d.showModal();
    sim.focus();
  });
}

function perfil(id) {
  return perfis[id] || { id, nick: "Alguém", avatar: null };
}

function avatar(id, classe = "") {
  const p = perfil(id);
  if (p.avatar) {
    const i = el("img", "av " + classe);
    i.src = p.avatar;
    i.alt = "";
    i.title = p.nick;
    i.loading = "lazy";
    i.referrerPolicy = "no-referrer";
    i.onerror = () => i.replaceWith(letra());
    return i;
  }
  return letra();
  function letra() {
    const d = el("span", "av " + classe, (p.nick || "?")[0].toUpperCase());
    d.title = p.nick;
    d.setAttribute("aria-hidden", "true");
    return d;
  }
}

function pessoa(id, classe = "") {
  const box = el("span", "pessoa " + classe);
  box.append(avatar(id), el("b", null, perfil(id).nick));
  return box;
}

function meuId() {
  return session ? session.user.id : null;
}

function nickDoDiscord(u) {
  const m = u.user_metadata || {};
  return (
    (m.custom_claims && m.custom_claims.global_name) ||
    m.full_name ||
    m.name ||
    m.user_name ||
    "Sem nome"
  );
}

function participo() {
  return participantes.some((p) => p.user_id === meuId());
}

function fimDoPrazo() {
  return edicao ? new Date(edicao.prazo + "T23:59:59-03:00") : null;
}

function prazoPassou() {
  return edicao && Date.now() > fimDoPrazo().getTime();
}

function dataBR(iso) {
  const [a, m, d] = iso.split("-");
  return `${d}/${m}/${a}`;
}

// Datas no mesmo formato do Awards: "12/12 às 20h" (horário de Brasília)
function textoData(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const dia = d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" });
  const h = d
    .toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" })
    .replace(":00", "h")
    .replace(":", "h");
  return `${dia} às ${h}`;
}
function paraCampoData(iso) {
  return iso ? new Date(new Date(iso).getTime() - 3 * 3600e3).toISOString().slice(0, 16) : "";
}
function doCampoData(v) {
  return v ? new Date(v + ":00-03:00").toISOString() : null;
}
const passou = (iso) => !!iso && Date.now() >= new Date(iso).getTime();
function inscricaoAberta() {
  return edicao && edicao.fase === "inscricao" && !passou(edicao.inscricao_ate);
}
function escolhaAberta() {
  return edicao && edicao.fase === "sorteado" && !passou(edicao.escolha_ate);
}

// Cronograma: só aparecem as datas definidas (igual ao prazo do Awards).
// Depois que passa, o item muda de texto e fica marcado como encerrado.
function cronograma() {
  const f = edicao.fase;
  const itens = [];
  if (edicao.inscricao_ate) {
    const fechou = f !== "inscricao" || passou(edicao.inscricao_ate);
    itens.push([fechou ? "Inscrições encerradas" : "Inscrições até", textoData(edicao.inscricao_ate), fechou ? "passou" : "agora"]);
  }
  if (edicao.sorteio_em || edicao.sorteado_em) {
    const feito = f !== "inscricao";
    if (feito) itens.push(["Sorteio realizado", textoData(edicao.sorteado_em || edicao.sorteio_em), "passou"]);
    else itens.push(["Sorteio", textoData(edicao.sorteio_em), passou(edicao.inscricao_ate) ? "agora" : ""]);
  }
  if (edicao.escolha_ate) {
    const fechou = f === "encerrado" || passou(edicao.escolha_ate);
    itens.push([fechou ? "Escolha encerrada" : "Escolha do jogo até", textoData(edicao.escolha_ate), fechou ? "passou" : f === "sorteado" ? "agora" : ""]);
  }
  const fimPrazo = prazoPassou();
  itens.push([fimPrazo ? "Prazo encerrado" : "Zerar até", dataBR(edicao.prazo), fimPrazo ? "passou" : f === "encerrado" ? "agora" : ""]);

  const ul = el("ul", "cronograma");
  itens.forEach(([rot, v, estado]) => {
    const li = el("li", estado);
    li.append(el("span", null, (estado === "passou" ? "✓ " : "") + rot), el("b", null, v));
    ul.append(li);
  });
  return ul;
}

// Texto do topo do Início, conforme a fase e os prazos
function subtituloInicio() {
  const prazo = dataBR(edicao.prazo);
  if (edicao.fase === "inscricao") {
    if (!inscricaoAberta())
      return `As inscrições encerraram em ${textoData(edicao.inscricao_ate)}. ` +
        (edicao.sorteio_em ? `O sorteio está marcado para ${textoData(edicao.sorteio_em)}.` : "O sorteio sai em breve!");
    return `Inscrições abertas. Depois do sorteio, cada um escolhe um jogo para quem tirou, e o desafio é zerar até ${prazo}.`;
  }
  if (edicao.fase === "sorteado") {
    if (!escolhaAberta())
      return `O prazo para escolher o jogo encerrou em ${textoData(edicao.escolha_ate)}. Agora é esperar a revelação!`;
    return `O sorteio já saiu. Escolha o jogo de quem você tirou: tudo fica em segredo até a revelação. Prazo para zerar: ${prazo}.`;
  }
  return prazoPassou()
    ? `O prazo para zerar acabou em ${prazo}. Confira no Progresso como cada um terminou.`
    : `O resultado saiu! Agora é zerar o seu jogo até ${prazo}.`;
}

const STATUS = {
  nao_comecou: "Não comecei",
  jogando: "Jogando",
  zerado: "Zerei",
  desistiu: "Desisti",
};

// Como o status aparece para os outros (no quadro e no relatório)
function rotuloStatus(s) {
  return rotuloStatusDe(s, edicao);
}
function edicaoAcabou(ed) {
  return !!ed && Date.now() > new Date(ed.prazo + "T23:59:59-03:00").getTime();
}
function rotuloStatusDe(s, ed) {
  if (s === "zerado") return "Zerou";
  if (s === "atrasado") return "Zerou depois do prazo";
  if (s === "jogando") return "Jogando";
  if (s === "desistiu") return "Desistiu";
  return edicaoAcabou(ed) ? "Não zerou" : "Não começou";
}

const FASES = [
  ["inscricao", "Inscrição"],
  ["sorteado", "Sorteio e escolha"],
  ["encerrado", "Revelação"],
];

// ---------------------------------------------------------------------
//  Capas: pasta privada, lidas com links assinados que expiram em 1 hora
// ---------------------------------------------------------------------
async function carregarCapas(caminhos, pasta = BUCKET) {
  const agora = Date.now();
  const faltam = [...new Set(caminhos.filter(Boolean))].filter((c) => {
    const x = capas.get(c);
    return !x || x.expira < agora + 120_000;
  });
  if (!faltam.length) return;
  const { data, error } = await sb.storage
    .from(pasta)
    .createSignedUrls(faltam, 3600);
  if (error) return console.error(error);
  data.forEach((r) => {
    if (r.signedUrl)
      capas.set(r.path, { url: r.signedUrl, expira: agora + 3600_000 });
  });
}

function imgCapa(caminho, titulo, classe = "") {
  const box = el("div", "capa " + classe);
  const x = caminho && capas.get(caminho);
  if (x) {
    const i = el("img");
    i.crossOrigin = "anonymous"; // deixa a mesma imagem ser usada no relatório
    i.src = x.url;
    i.alt = "Capa de " + titulo;
    i.loading = "lazy";
    i.decoding = "async";
    i.onerror = () => i.remove();
    box.append(i);
  } else {
    box.append(el("span", "capa-vazia", titulo ? titulo.slice(0, 2) : "?"));
  }
  return box;
}

// Corta em 3:4, reduz para 600×800 e regrava como WEBP (ou JPG).
// Regravar a imagem também descarta metadados (como localização) do arquivo original.
async function prepararCapa(arquivo) {
  if (!/^image\/(png|jpeg|webp)$/.test(arquivo.type))
    throw new Error("Escolha uma imagem PNG, JPG ou WEBP.");
  if (arquivo.size > 20 * 1024 * 1024)
    throw new Error("Imagem grande demais (máximo 20 MB).");

  let fonte;
  try {
    fonte = await createImageBitmap(arquivo);
  } catch {
    fonte = await new Promise((ok, erro) => {
      const i = new Image();
      const url = URL.createObjectURL(arquivo);
      i.onload = () => (URL.revokeObjectURL(url), ok(i));
      i.onerror = () => (URL.revokeObjectURL(url), erro());
      i.src = url;
    }).catch(() => {
      throw new Error("Não deu para abrir essa imagem.");
    });
  }

  const W = 600,
    H = 800;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  desenharCobrindo(c.getContext("2d"), fonte, 0, 0, W, H);
  if (fonte.close) fonte.close();

  const gerar = (tipo, q) => new Promise((ok) => c.toBlob(ok, tipo, q));
  let blob = await gerar("image/webp", 0.85);
  if (!blob || blob.type !== "image/webp") blob = await gerar("image/jpeg", 0.85);
  if (blob && blob.size > 900_000) blob = await gerar(blob.type, 0.7);
  if (!blob) throw new Error("Não deu para processar a imagem.");
  return blob;
}

// Print do jogo: mantém a proporção, lado maior até 1600 px, regravado (sem metadados)
async function prepararPrint(arquivo) {
  if (!/^image\/(png|jpeg|webp)$/.test(arquivo.type)) throw new Error("Use imagens PNG, JPG ou WEBP.");
  if (arquivo.size > 25 * 1024 * 1024) throw new Error("Imagem grande demais (máximo 25 MB).");
  let fonte;
  try {
    fonte = await createImageBitmap(arquivo);
  } catch {
    throw new Error("Não deu para abrir essa imagem.");
  }
  const s = Math.min(1, 1600 / Math.max(fonte.width, fonte.height));
  const c = document.createElement("canvas");
  c.width = Math.round(fonte.width * s);
  c.height = Math.round(fonte.height * s);
  c.getContext("2d").drawImage(fonte, 0, 0, c.width, c.height);
  fonte.close();
  const gerar = (tipo, q) => new Promise((ok) => c.toBlob(ok, tipo, q));
  let blob = await gerar("image/webp", 0.82);
  if (!blob || blob.type !== "image/webp") blob = await gerar("image/jpeg", 0.82);
  if (blob && blob.size > 1_400_000) blob = await gerar(blob.type, 0.65);
  if (!blob) throw new Error("Não deu para processar a imagem.");
  return blob;
}

// Sites conhecidos: ícone oficial (Simple Icons, CC0, no próprio site) e um nome curto
const SITES = [
  [/(^|\.)notion\.(so|site|com)$/, "notion", "Notion"],
  [/^docs\.google\.com$/, "googlesheets", "Planilha", /^\/spreadsheets/],
  [/^docs\.google\.com$/, "googledocs", "Documento", /^\/document/],
  [/^(drive|docs)\.google\.com$/, "googledrive", "Google Drive"],
  [/(^|\.)(steamcommunity\.com|steampowered\.com)$/, "steam", "Steam"],
  [/(^|\.)backloggd\.com$/, "link", "Backloggd"],
  [/(^|\.)howlongtobeat\.com$/, "link", "HowLongToBeat"],
  [/(^|\.)airtable\.com$/, "airtable", "Airtable"],
  [/(^|\.)trello\.com$/, "trello", "Trello"],
  [/(^|\.)obsidian\.md$/, "obsidian", "Obsidian"],
  [/(^|\.)github\.com$/, "github", "GitHub"],
  [/(^|\.)myanimelist\.net$/, "myanimelist", "MyAnimeList"],
  [/(^|\.)letterboxd\.com$/, "letterboxd", "Letterboxd"],
];
function siteDoLink(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "");
    const s = SITES.find(([h, , , cam]) => h.test(host) && (!cam || cam.test(u.pathname)));
    return s ? { icone: s[1], nome: s[2] } : null;
  } catch {
    return null;
  }
}

// Texto com links https clicáveis (sem HTML do usuário)
function textoComLinks(texto, classe = "nota-jogo", tag = "p") {
  const p = el(tag, classe);
  String(texto)
    .split(/(https:\/\/[^\s<>"]+)/g)
    .forEach((parte, k) => {
      if (k % 2) {
        const site = siteDoLink(parte);
        let host = parte;
        try {
          host = new URL(parte).hostname.replace(/^www\./, "");
        } catch {}
        const a = el("a", "link-site", site ? site.nome : host);
        const ic = el("img", "site-icone");
        ic.src = `img/sites/${site ? site.icone : "link"}.svg`;
        ic.alt = "";
        ic.width = ic.height = 14;
        a.prepend(ic);
        a.title = parte;
        a.href = parte;
        a.target = "_blank";
        a.rel = "noopener noreferrer nofollow";
        p.append(a);
      } else if (parte) p.append(document.createTextNode(parte));
    });
  return p;
}

// Galeria com ‹ › (toque na imagem abre grande)
function galeria(caminhos) {
  const urls = caminhos.map((c) => capas.get(c)).filter(Boolean).map((x) => x.url);
  if (!urls.length) return null;
  let i = 0;
  const box = el("div", "galeria");
  const img = el("img");
  img.alt = "Print do jogo";
  img.onclick = () => verFoto(urls[i]);
  const cont = el("span", "galeria-cont");
  const mostrar = () => {
    img.src = urls[i];
    cont.textContent = `${i + 1} / ${urls.length}`;
  };
  box.append(img);
  if (urls.length > 1) {
    const ant = botao("‹", "galeria-seta ant", () => ((i = (i - 1 + urls.length) % urls.length), mostrar()));
    const prox = botao("›", "galeria-seta prox", () => ((i = (i + 1) % urls.length), mostrar()));
    ant.setAttribute("aria-label", "Print anterior");
    prox.setAttribute("aria-label", "Próximo print");
    box.append(ant, prox, cont);
  }
  mostrar();
  return box;
}

// Comentário + galeria do jogo escolhido (revelação e "seu desafio")
function extrasDoJogo(p) {
  const f = document.createDocumentFragment();
  if (p.nota) f.append(textoComLinks(p.nota));
  const g = p.prints && p.prints.length ? galeria(p.prints) : null;
  if (g) f.append(g);
  return f;
}

function verFoto(url) {
  $("#foto-grande").src = url;
  $("#janela-foto").showModal();
}

// Desenha a imagem cobrindo a área inteira (corta o que sobrar), como object-fit: cover
function desenharCobrindo(ctx, img, x, y, w, h) {
  const s = Math.max(w / img.width, h / img.height);
  const dw = img.width * s,
    dh = img.height * s;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

// ---------------------------------------------------------------------
//  Banco
// ---------------------------------------------------------------------
async function chamar(funcao, args, ok) {
  if (ocupado) return null;
  ocupado = true;
  document.body.classList.add("ocupado");
  const { data, error } = await sb.rpc(funcao, args);
  ocupado = false;
  document.body.classList.remove("ocupado");
  if (error) {
    console.error(error);
    toast(textoErro(error), true);
    return null;
  }
  if (ok) toast(ok);
  return data == null ? true : data;
}

function textoErro(e) {
  const m = (e && e.message) || "";
  if (/permission denied|JWT|not authorized/i.test(m))
    return "Sem permissão. Entre de novo com o Discord.";
  if (/Failed to fetch|NetworkError/i.test(m))
    return "Sem conexão. Tente de novo.";
  if (/check constraint/i.test(m))
    return "O banco ainda não aceita isso. Rode o setup.sql de novo no Supabase.";
  return m || "Algo deu errado. Tente de novo.";
}

async function salvarPerfil() {
  const u = session.user;
  const p = {
    id: u.id,
    nick: nickDoDiscord(u),
    avatar: (u.user_metadata || {}).avatar_url || null,
    atualizado_em: new Date().toISOString(),
  };
  perfis[u.id] = p;
  // o banco troca nick e foto pelos dados reais do Discord
  const { error } = await sb.from("perfis").upsert(p);
  if (error) console.error(error);
}

async function verificarAdmin() {
  souAdmin = false;
  if (session) {
    const { data, error } = await sb
      .from("admins")
      .select("user_id")
      .eq("user_id", meuId())
      .maybeSingle();
    souAdmin = !error && !!data;
  }
}

const COLS_EDICAO = "ano,fase,prazo,sorteado_em,encerrado_em";
const COLS_NOVAS = ",escolheram,versao,inscricao_ate,sorteio_em,escolha_ate";
async function buscarEdicao() {
  const cols = colunasNovas ? COLS_EDICAO + COLS_NOVAS : COLS_EDICAO;
  const r = await sb
    .from("ao_edicoes")
    .select(cols)
    .order("ano", { ascending: false })
    .limit(1)
    .maybeSingle();
  // sem a atualizacao-1.sql, as colunas novas não existem: segue sem elas
  if (r.error && colunasNovas && /column|42703/i.test(r.error.message + r.error.code)) {
    colunasNovas = false;
    return buscarEdicao();
  }
  return r;
}

// Pares com os campos novos; se o setup ainda for antigo, tenta com menos colunas
const NIVEIS_PARES = [
  ",nota,prints,capa_pasta,trocado_em,troca_status,troca_motivo,troca_texto,troca_ate,jogo_antigo,escolheu_sozinho,jogo_previo",
  ",nota,prints,capa_pasta,trocado_em,troca_status,troca_motivo,troca_texto,troca_ate,jogo_antigo,escolheu_sozinho",
  ",nota,prints,capa_pasta,trocado_em",
  ",nota,prints,capa_pasta",
  "",
];
let nivelPares = 0;
let paresNovos = true; // comentário e prints do jogo escolhido
async function buscarPares(ano, extra = "") {
  const base = `quem,tirou,ordem,jogo,capa,${extra}status,status_em`;
  const q = (cols) => sb.from("ao_pares").select(cols).eq("ano", ano).order("ordem");
  const faltaColuna = (r) => r.error && /column|42703/i.test(r.error.message + r.error.code);
  for (;;) {
    const r = await q(base + NIVEIS_PARES[nivelPares]);
    if (!faltaColuna(r) || nivelPares === NIVEIS_PARES.length - 1) {
      paresNovos = nivelPares < NIVEIS_PARES.length - 1;
      return r;
    }
    nivelPares++;
  }
}

let partExtras = true; // coluna zerados
async function buscarParticipantes(ano) {
  const q = (cols) => sb.from("ao_participantes").select(cols).eq("ano", ano).order("inscrito_em");
  if (partExtras) {
    const r = await q("user_id,plataformas,gosta,evita,inscrito_em,zerados");
    if (!(r.error && /column|42703/i.test(r.error.message + r.error.code))) return r;
    partExtras = false;
  }
  return q("user_id,plataformas,gosta,evita,inscrito_em");
}

// Capas e prints dos pares, cada um da sua pasta
function carregarImagensPares(lista) {
  return Promise.all([
    carregarCapas(lista.filter((x) => (x.capa_pasta || BUCKET) === BUCKET).map((x) => x.capa)),
    carregarCapas(
      lista.flatMap((x) => [...(x.prints || []), ...(x.capa_pasta === PRINTS ? [x.capa] : [])]),
      PRINTS,
    ),
  ]);
}

let carregando = null;
let deNovo = false;
// Carrega tudo. Se pedirem de novo no meio, roda mais uma vez no fim (sem duplicar).
function carregar() {
  if (carregando) {
    deNovo = true;
    return carregando;
  }
  carregando = (async () => {
    try {
      await carregarTudo();
    } finally {
      carregando = null;
      if (deNovo) {
        deNovo = false;
        carregar();
      }
    }
  })();
  return carregando;
}

async function carregarTudo() {
  const [e, rev, hist] = await Promise.all([
    buscarEdicao(),
    sb.from("ao_edicoes").select("ano,prazo,fase,encerrado_em").eq("fase", "encerrado").order("ano", { ascending: false }),
    historico.length
      ? { data: historico }
      : sb.from("ao_historico").select("ano,ordem,nome,usuario,avatar,escolheu,jogo,capa,status").order("ano").order("ordem"),
  ]);
  edicoesReveladas = rev.error ? [] : rev.data || [];
  historico = hist.error ? [] : hist.data || [];
  if (e.error) {
    aviso(
      "Não deu para carregar o amigo oculto. Confira se o setup.sql foi rodado no Supabase.",
      true,
    );
    console.error(e.error);
    carregou = true;
    if (window.fimCarregamento) window.fimCarregamento();
    return render();
  }
  aviso("");
  const novaEdicao = e.data;
  let np = [],
    npr = [],
    nsg = [],
    nct = null,
    nped = [],
    ntp = [],
    npend = null;

  if (novaEdicao) {
    const ano = novaEdicao.ano;
    const pedidos = [
      buscarParticipantes(ano),
    ];
    if (session) {
      pedidos.push(
        buscarPares(ano, "escolhido_em,"),
        sb
          .from("ao_sugestoes")
          .select(colunasNovas ? "id,autor,para,titulo,nota,criado_em,prints" : "id,autor,para,titulo,nota,criado_em")
          .eq("ano", ano)
          .order("criado_em"),
      );
      if (novaEdicao.escolheram == null)
        pedidos.push(sb.rpc("ao_contagem", { p_ano: ano }));
    }
    const pedEntrada =
      session && novaEdicao.fase === "sorteado"
        ? sb.from("ao_pedidos").select("user_id,plataformas,gosta,evita,pedido_em").eq("ano", ano).order("pedido_em")
        : null;
    const trPrev =
      session && novaEdicao.fase === "sorteado"
        ? sb.from("ao_trocas_previas").select("quem,motivo,status,ate,pedido_em").eq("ano", ano).order("pedido_em")
        : null;
    const pend = session && novaEdicao.fase === "sorteado" ? sb.rpc("ao_pendentes", { p_ano: ano }) : null;
    const [p, pr, sg, ct] = await Promise.all(pedidos);
    const pn = pend ? await pend : null;
    npend = pn && !pn.error ? pn.data : null;
    const pe = pedEntrada ? await pedEntrada : null;
    nped = pe && !pe.error ? pe.data || [] : [];
    const tp = trPrev ? await trPrev : null;
    ntp = tp && !tp.error ? tp.data || [] : [];
    if (p.error) console.error(p.error);
    np = p.data || [];
    if (pr) npr = pr.data || [];
    if (sg) nsg = sg.data || [];
    nct =
      novaEdicao.escolheram != null
        ? { participantes: np.length, escolheram: novaEdicao.escolheram }
        : ct && !ct.error
          ? ct.data
          : null;

    // nicks e fotos só de quem aparece na edição e ainda não está guardado
    const ids = new Set(np.map((x) => x.user_id));
    npr.forEach((x) => (ids.add(x.quem), ids.add(x.tirou)));
    nped.forEach((x) => ids.add(x.user_id));
    ntp.forEach((x) => ids.add(x.quem));
    const faltam = [...ids].filter((id) => !perfis[id]);
    if (faltam.length) {
      const r = await sb.from("perfis").select("id,nick,avatar").in("id", faltam);
      (r.data || []).forEach((x) => (perfis[x.id] = x));
    }
    if (session)
      await Promise.all([
        carregarImagensPares(npr),
        carregarCapas(nsg.flatMap((x) => x.prints || []), PRINTS),
      ]);
  }

  const mudouFase = edicao && novaEdicao && edicao.fase !== novaEdicao.fase;
  const antesEscolheram = contagem ? contagem.escolheram : null;
  edicao = novaEdicao;
  if (edicao) resultados.delete(edicao.ano);
  participantes = np;
  pares = npr;
  sugestoes = nsg;
  pedidosEntrada = nped;
  trocasPrevias = ntp;
  pendentes = npend;
  contagem = nct;
  carregou = true;
  ultimaVersao = edicao ? `${edicao.fase}:${edicao.versao ?? ""}` : "";
  ultimaCarga = Date.now();
  render();
  if (window.fimCarregamento) window.fimCarregamento();
  if (mudouFase) {
    // fase avançou (para todo mundo com o site aberto): som + aviso
    if (edicao.fase === "sorteado") som("sorteio");
    else if (edicao.fase === "encerrado") (som("resultado"), confete(80));
    const msgs = {
      sorteado: "O sorteio saiu! 🎁",
      encerrado: "O resultado saiu! 🎉",
      inscricao: "As inscrições foram reabertas.",
    };
    toast(msgs[edicao.fase] || "Atualizado.");
  } else if (
    souAdmin &&
    edicao &&
    edicao.fase === "sorteado" &&
    contagem &&
    antesEscolheram != null &&
    antesEscolheram < contagem.participantes &&
    contagem.escolheram === contagem.participantes
  ) {
    som("todos");
    toast("Todo mundo escolheu! Já dá para encerrar. 🎉");
  }
  avisoUltimoDia();
}

// Último dia do prazo: aviso uma vez por dia para quem ainda não zerou
function hojeBR() {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" }); // AAAA-MM-DD
}
function ultimoDia() {
  return edicao && edicao.fase === "encerrado" && hojeBR() === edicao.prazo;
}
function avisoUltimoDia() {
  if (!ultimoDia() || !session) return;
  const meu = pares.find((p) => p.tirou === meuId());
  if (!meu || !meu.jogo || meu.status === "zerado" || meu.status === "desistiu") return;
  const chave = "ao_ultimo_" + edicao.prazo;
  if (lerLocal(chave)) return;
  gravarLocal(chave, "1");
  som("ultimodia");
  toast("Último dia para zerar! ⏰");
}
function faixaUltimoDia() {
  return el("div", "faixa-ultimo", "⏰ Último dia! O prazo para zerar acaba hoje às 23h59.");
}

// ---------------------------------------------------------------------
//  Atualização ao vivo, em três camadas:
//  1) tempo real do Supabase (avisa na hora)
//  2) conferência leve a cada 20 s com a aba aberta (só a "versão" da edição)
//  3) ao voltar para a aba
// ---------------------------------------------------------------------
let ultimaVersao = "";
let ultimaCarga = 0;
let recarga;
function agendarRecarga() {
  clearTimeout(recarga);
  recarga = setTimeout(carregar, 400);
}

async function conferirVersao() {
  if (!sb || document.hidden || carregando) return;
  const r = await buscarEdicao();
  if (r.error) return;
  const v = r.data ? `${r.data.fase}:${r.data.versao ?? ""}` : "";
  // sem a coluna "versao", confere pelo menos a cada minuto
  const velho = !colunasNovas && Date.now() - ultimaCarga > 60_000;
  // um prazo (inscrição ou escolha) passou desde a última carga: redesenha
  const cruzou =
    edicao &&
    [edicao.inscricao_ate, edicao.escolha_ate].some(
      (d) => d && new Date(d).getTime() > ultimaCarga && passou(d),
    );
  if (cruzou) {
    som("fase"); // inscrição ou escolha acabou de fechar pelo horário
    const fechouInscricao = edicao.fase === "inscricao" && passou(edicao.inscricao_ate);
    toast(fechouInscricao ? "As inscrições encerraram! 🔒" : "O prazo para escolher o jogo acabou! 🔒");
    return carregar();
  }
  if (v !== ultimaVersao || velho || (r.data && edicao && r.data.ano !== edicao.ano))
    carregar();
}

// ---------------------------------------------------------------------
//  Ações
// ---------------------------------------------------------------------
async function entrar() {
  const { error } = await sb.auth.signInWithOAuth({
    provider: "discord",
    options: {
      redirectTo: location.origin + location.pathname,
      scopes: "identify",
    },
  });
  if (error) aviso("Não deu para abrir o login do Discord: " + error.message, true);
}

async function salvarInscricao(form) {
  const novo = !participo();
  const r = await chamar(
    "ao_salvar_inscricao",
    {
      p_ano: edicao.ano,
      p_plataformas: form.plataformas.value,
      p_gosta: form.gosta.value,
      p_evita: form.evita.value,
    },
    null,
  );
  // jogos zerados; se o banco ainda tiver a versão antiga da função (com "no que roda"), usa ela
  let zeradosOk = true;
  if (r && form.zerados) {
    const args = { p_ano: edicao.ano, p_zerados: form.zerados.value };
    let { error } = await sb.rpc("ao_salvar_extras", args);
    if (error && /PGRST202|function/i.test(error.code + error.message))
      ({ error } = await sb.rpc("ao_salvar_extras", { ...args, p_maquina: "" }));
    if (error) {
      zeradosOk = false;
      console.error(error);
      toast("O perfil foi salvo, mas os jogos zerados não. Avise o admin.", true);
    }
  }
  if (r && zeradosOk) toast(novo ? "Você está dentro! 🎁" : "Perfil salvo.");
  if (r) {
    som(novo ? "confirmar" : "salvar");
    carregar();
  }
}

// Logout: encerra a sessão e RECARREGA a página do zero, para não sobrar nada da
// conta anterior na memória (quem você tirou, jogo, prints, links assinados,
// conexão de tempo real). Funciona mesmo se o servidor não responder.
let saindo = false;
async function deslogar() {
  if (saindo) return;
  saindo = true;
  pararOst();
  try {
    await Promise.race([sb.auth.signOut({ scope: "local" }), new Promise((ok) => setTimeout(ok, 3000))]);
  } catch (e) {
    console.error(e);
  }
  // garante que a sessão salva sumiu deste navegador
  try {
    Object.keys(localStorage)
      .filter((k) => /^sb-.*-auth-token/.test(k))
      .forEach((k) => localStorage.removeItem(k));
    sessionStorage.clear();
  } catch {}
  recarregarDoZero();
}
function recarregarDoZero() {
  history.replaceState(null, "", location.pathname + location.search + "#/");
  location.reload();
}

async function sair() {
  if (!(await pergunta("Cancelar inscrição?", "Você sai desta edição e suas listas de sugestões também são apagadas.", { ok: "Cancelar inscrição", perigo: true, icone: "🚪" })))
    return;
  if (await chamar("ao_sair", { p_ano: edicao.ano }, "Inscrição cancelada."))
    carregar();
}

async function sugerir(para, form) {
  const titulo = form.titulo.value.trim();
  if (!titulo) return form.titulo.focus();
  if (ocupado) return;
  const pend = printsPendentes.get(para) || [];
  const b = form.querySelector("button[type=submit]");

  // 1) envia os prints (se tiver) para a sua pasta
  const enviados = [];
  if (pend.length) {
    b.disabled = true;
    b.textContent = "Enviando prints…";
    for (const blob of pend) {
      const ext = blob.type === "image/webp" ? "webp" : "jpg";
      const caminho = `${edicao.ano}/${meuId()}/${crypto.randomUUID()}.${ext}`;
      const r = await sb.storage.from(PRINTS).upload(caminho, blob, { contentType: blob.type, cacheControl: "31536000", upsert: false });
      if (r.error) {
        console.error(r.error);
        if (enviados.length) await sb.storage.from(PRINTS).remove(enviados);
        b.disabled = false;
        b.textContent = "Adicionar";
        return toast("Não deu para enviar os prints. Tente de novo.", true);
      }
      enviados.push(caminho);
    }
  }

  // 2) cria a sugestão apontando para eles
  const args = { p_ano: edicao.ano, p_para: para, p_titulo: titulo, p_nota: form.nota.value };
  if (colunasNovas) args.p_prints = enviados;
  const id = await chamar("ao_sugerir", args, null);
  b.disabled = false;
  b.textContent = "Adicionar";
  if (!id) {
    if (enviados.length) await sb.storage.from(PRINTS).remove(enviados);
    return;
  }
  const meuPar = pares.find((p) => p.quem === meuId());
  if (meuPar && meuPar.tirou === para && lerLocal(chavePresente()) === "1") som("hmm");
  else som("sugestao");
  // mostra na hora usando as imagens que já estão no navegador
  enviados.forEach((c, k) => capas.set(c, { url: URL.createObjectURL(pend[k]), expira: Date.now() + 3600_000 }));
  printsPendentes.delete(para);
  rascunhos.delete(para);
  sugestoes.push({
    id,
    autor: meuId(),
    para,
    titulo: titulo.replace(/\s+/g, " "),
    nota: form.nota.value.trim().replace(/\s+/g, " "),
    prints: enviados,
    criado_em: new Date().toISOString(),
  });
  form.reset();
  render(true);
  const campo = document.querySelector(`[data-para="${para}"] input[name=titulo]`);
  if (campo) campo.focus();
}

async function adicionarPrints(para, arquivos) {
  const lista = printsPendentes.get(para) || [];
  for (const f of arquivos) {
    if (lista.length >= MAX_PRINTS) {
      toast(`No máximo ${MAX_PRINTS} prints por sugestão.`, true);
      break;
    }
    try {
      lista.push(await prepararPrint(f));
    } catch (e) {
      toast(e.message, true);
    }
  }
  printsPendentes.set(para, lista);
  render(true);
}

let editando = null; // id da sugestão aberta para edição
let edicaoPrints = null; // { manter: [caminhos], novos: [Blob], titulo, nota } da sugestão em edição

function abrirEdicaoSugestao(s) {
  editando = s.id;
  edicaoPrints = { manter: [...(s.prints || [])], novos: [], titulo: s.titulo, nota: s.nota || "" };
  render(true);
}

async function salvarEdicao(id, form) {
  const titulo = form.titulo.value.trim();
  if (!titulo) return form.titulo.focus();
  if (ocupado) return;
  const sug = sugestoes.find((x) => x.id === id);
  const ep = edicaoPrints || { manter: [...((sug && sug.prints) || [])], novos: [] };
  const b = form.querySelector("button[type=submit]");

  // 1) envia os prints novos (se tiver)
  const enviados = [];
  if (ep.novos.length) {
    b.disabled = true;
    b.textContent = "Enviando…";
    for (const blob of ep.novos) {
      const ext = blob.type === "image/webp" ? "webp" : "jpg";
      const caminho = `${edicao.ano}/${meuId()}/${crypto.randomUUID()}.${ext}`;
      const r = await sb.storage.from(PRINTS).upload(caminho, blob, { contentType: blob.type, cacheControl: "31536000", upsert: false });
      if (r.error) {
        console.error(r.error);
        if (enviados.length) await sb.storage.from(PRINTS).remove(enviados);
        b.disabled = false;
        b.textContent = "Salvar";
        return toast("Não deu para enviar os prints. Tente de novo.", true);
      }
      enviados.push(caminho);
    }
  }

  // 2) salva texto + lista final de prints
  const novaLista = [...ep.manter, ...enviados];
  const ok = await chamar(
    "ao_editar_sugestao",
    { p_id: id, p_titulo: titulo, p_nota: form.nota.value, p_prints: novaLista },
    "Sugestão atualizada.",
  );
  b.disabled = false;
  b.textContent = "Salvar";
  if (!ok) {
    if (enviados.length) await sb.storage.from(PRINTS).remove(enviados);
    return;
  }
  som("salvar");
  // 3) os prints que saíram ficam soltos: apaga da pasta
  const removidos = ((sug && sug.prints) || []).filter((c) => !novaLista.includes(c));
  if (removidos.length) sb.storage.from(PRINTS).remove(removidos);
  enviados.forEach((c, k) => capas.set(c, { url: URL.createObjectURL(ep.novos[k]), expira: Date.now() + 3600_000 }));
  if (sug) {
    sug.titulo = titulo.replace(/\s+/g, " ");
    sug.nota = form.nota.value.trim().replace(/\s+/g, " ");
    sug.prints = novaLista;
  }
  editando = null;
  edicaoPrints = null;
  render(true);
}

async function adicionarPrintsEdicao(arquivos) {
  const ep = edicaoPrints;
  if (!ep) return;
  for (const f of arquivos) {
    if (ep.manter.length + ep.novos.length >= MAX_PRINTS) {
      toast(`No máximo ${MAX_PRINTS} prints por sugestão.`, true);
      break;
    }
    try {
      ep.novos.push(await prepararPrint(f));
    } catch (e) {
      toast(e.message, true);
    }
  }
  render(true);
}

async function apagarSugestao(id) {
  const sug = sugestoes.find((s) => s.id === id);
  if (await chamar("ao_apagar_sugestao", { p_id: id }, null)) {
    sugestoes = sugestoes.filter((s) => s.id !== id);
    render(true);
    // os prints dela ficam soltos: apaga da pasta
    if (sug && sug.prints && sug.prints.length) sb.storage.from(PRINTS).remove(sug.prints);
  }
}

// Status: muda na tela na hora e desfaz se o banco recusar
// Confirmação antes de mudar o status (o bot avisa no Discord)
const CONFIRMA_STATUS = {
  nao_comecou: ["Voltar para \"Não comecei\"?", "O seu progresso volta para o começo.", { ok: "Voltar", icone: "⏸️" }],
  jogando: ["Começou a jogar?", "O bot avisa no Discord que você começou.", { ok: "Comecei", icone: "🎮" }],
  zerado: ["Zerou mesmo?", "Só marque quando terminar o jogo. O bot avisa no Discord.", { ok: "Zerei!", icone: "🏆" }],
  desistiu: ["Desistir do jogo?", "No relatório ele aparece em vermelho. Dá para mudar depois.", { ok: "Desisti", perigo: true, icone: "🏳️" }],
};
function confirmarStatus(status, jogo) {
  const c = CONFIRMA_STATUS[status];
  if (!c) return Promise.resolve(true);
  return pergunta(c[0], (jogo ? jogo + ": " : "") + c[1], c[2]);
}

async function mudarStatus(status) {
  const meu = pares.find((p) => p.tirou === meuId());
  if (!meu || meu.status === status) return;
  if (!(await confirmarStatus(status, meu.jogo))) return;
  const antes = meu.status;
  meu.status = status;
  meu.status_em = new Date().toISOString();
  render(true);
  const ok = await chamar("ao_mudar_status", { p_ano: edicao.ano, p_status: status }, null);
  if (!ok) {
    meu.status = antes;
    return render(true);
  }
  const primeiro = status === "zerado" && !pares.some((p) => p !== meu && p.status === "zerado");
  if (primeiro) {
    som("primeiro");
    confete(200);
    toast("Primeiro a zerar da edição! 🥇");
  } else if (status === "zerado") {
    som("zerou");
    confete(120);
    toast("Zerou! 🏆");
  } else if (status === "jogando") {
    som("jogando");
    toast("Bora! 🎮");
  } else if (status === "desistiu") {
    som("desistiu");
    toast("Fica para a próxima… 🏳️");
  } else {
    toast("Status atualizado.");
  }
}

// ----- Abrir o presente (primeira vez que vê quem tirou) -----
// Modo discreto: esconde quem você tirou e o jogo (para chamada com tela compartilhada)
function discreto() {
  return lerLocal("ao_discreto") === "1";
}
function botaoDiscreto() {
  const b = botao("🙈 Ocultar", "ghost pequeno botao-discreto", () => {
    gravarLocal("ao_discreto", "1");
    render(true);
  });
  b.replaceChildren("🙈", el("span", "rotulo", " Ocultar"));
  b.setAttribute("aria-label", "Ocultar quem você tirou");
  b.title = "Esconde quem você tirou e o seu jogo até você pedir para mostrar";
  return b;
}

function chavePresente() {
  const meu = pares.find((p) => p.quem === meuId());
  const troca = meu && meu.trocado_em ? "_" + meu.trocado_em : "";
  return `ao_abriu_${edicao.ano}_${meuId()}${troca}`;
}
function abrirPresente() {
  gravarLocal(chavePresente(), "1");
  som("sorteio");
  confete(90);
  render(true);
  const c = document.querySelector(".sorteio");
  if (c) c.classList.add("abrindo");
}

// ----- Escolha do jogo (janela) -----
let capaPronta = null; // Blob já processado

let escolhaSug = null; // { prints: [caminhos] } da sugestão puxada
let capaPrint = null; // print usado como capa principal

// modo: null (escolha normal), "troca" (escolher outro depois de uma troca) ou "sozinho" (plano B)
let modoEscolha = null;
function abrirEscolha(tirou, modo = null, par = null) {
  const d = $("#janela-jogo");
  $("#form-jogo").reset();
  capaPronta = null;
  capaPrint = null;
  escolhaSug = null;
  modoEscolha = modo;
  $("#janela-titulo").textContent = modo === "troca" ? "Escolher outro jogo" : modo === "sozinho" ? "Escolher o seu jogo" : "Escolher o jogo";
  $("#janela-para").textContent = modo === "sozinho" ? "Para você mesmo" : "Para " + perfil(tirou).nick;
  // lembrete: o que a pessoa já zerou e no que roda (e o motivo da troca)
  const alvo = participantes.find((p) => p.user_id === tirou) || {};
  const lem = $("#jogo-lembrete");
  lem.replaceChildren();
  if (par && par.jogo_antigo)
    lem.append(el("p", null, `🔁 Troca de ${par.jogo_antigo}: ${MOTIVOS_TROCA[par.troca_motivo] || ""}${par.troca_texto ? ` (“${par.troca_texto}”)` : ""}`));
  if (modo !== "sozinho") {
    if (alvo.zerados) {
      const p = textoComLinks(alvo.zerados, null);
      p.prepend(el("b", null, "Já zerou: "));
      lem.append(p);
    }
    if (alvo.plataformas) {
      const p = el("p");
      p.append(el("b", null, "Joga em: "), document.createTextNode(alvo.plataformas));
      lem.append(p);
    }
  }
  lem.hidden = !lem.childElementCount;
  // sugestões que eu fiz para essa pessoa
  const minhas = sugestoes.filter((x) => x.autor === meuId() && x.para === tirou);
  const box = $("#sug-opcoes");
  box.replaceChildren();
  $("#jogo-sugestoes").hidden = !minhas.length;
  minhas.forEach((sug) => {
    const n = (sug.prints || []).length;
    const b = botao(sug.titulo + (n ? ` · ${n} print${n > 1 ? "s" : ""}` : ""), "sug-opcao", () => puxarSugestao(sug, b));
    box.append(b);
  });
  if (minhas.length) {
    const outro = botao("Outro jogo", "sug-opcao", () => puxarSugestao(null, outro));
    box.append(outro);
  }
  desenharPrintsCapa();
  mostrarPreview(null);
  validarEscolha();
  d.showModal();
  $("#jogo-nome").focus();
}

function puxarSugestao(sug, btn) {
  document.querySelectorAll(".sug-opcao").forEach((b) => b.classList.toggle("on", b === btn));
  escolhaSug = sug ? { prints: [...(sug.prints || [])] } : null;
  $("#jogo-nome").value = sug ? sug.titulo : "";
  $("#jogo-nota").value = sug ? sug.nota || "" : "";
  capaPronta = null;
  $("#jogo-capa").value = "";
  // primeiro print vira a capa principal (dá para trocar)
  capaPrint = escolhaSug && escolhaSug.prints.length ? escolhaSug.prints[0] : null;
  desenharPrintsCapa();
  mostrarPreview(null);
  validarEscolha();
  if (!sug) $("#jogo-nome").focus();
}

function desenharPrintsCapa() {
  const lista = escolhaSug ? escolhaSug.prints : [];
  const box = $("#prints-capa");
  box.replaceChildren();
  $("#capa-dos-prints").hidden = !lista.length;
  lista.forEach((c) => {
    const x = capas.get(c);
    if (!x) return;
    const b = el("button", "print-capa" + (c === capaPrint ? " on" : ""));
    b.type = "button";
    b.setAttribute("aria-pressed", String(c === capaPrint));
    b.setAttribute("aria-label", "Usar este print como capa");
    const i = el("img");
    i.src = x.url;
    i.alt = "";
    b.append(i);
    b.onclick = () => {
      capaPrint = c;
      capaPronta = null;
      $("#jogo-capa").value = "";
      desenharPrintsCapa();
      mostrarPreview(null);
      validarEscolha();
    };
    box.append(b);
  });
  $("#capa-rotulo").replaceChildren(
    document.createTextNode(lista.length ? "Ou envie outra capa " : "Capa do jogo "),
    el("b", lista.length ? "hint" : "obrig", lista.length ? "(opcional)" : "(obrigatória)"),
  );
}

function mostrarPreview(blob) {
  const box = $("#capa-preview");
  const antiga = box.querySelector("img");
  if (antiga) URL.revokeObjectURL(antiga.src);
  box.replaceChildren();
  if (blob) {
    const i = el("img");
    i.src = URL.createObjectURL(blob);
    i.alt = "Prévia da capa";
    box.append(i);
  } else {
    box.append(el("span", null, "Toque para escolher a imagem"));
  }
}

function validarEscolha() {
  $("#jogo-confirmar").disabled = !(
    $("#jogo-nome").value.trim() &&
    (capaPronta || capaPrint) &&
    $("#jogo-ciente").checked &&
    !ocupado
  );
}

async function quandoEscolherArquivo() {
  const f = $("#jogo-capa").files[0];
  capaPronta = null;
  validarEscolha();
  if (!f) return mostrarPreview(null);
  try {
    capaPronta = await prepararCapa(f);
    capaPrint = null; // a capa enviada vira a principal
    desenharPrintsCapa();
    mostrarPreview(capaPronta);
  } catch (e) {
    $("#jogo-capa").value = "";
    mostrarPreview(null);
    toast(e.message, true);
  }
  validarEscolha();
}

async function confirmarJogo() {
  const nome = $("#jogo-nome").value.trim();
  if (!nome || !(capaPronta || capaPrint) || ocupado) return;
  const botaoOk = $("#jogo-confirmar");
  botaoOk.textContent = "Enviando…";
  botaoOk.disabled = true;

  // capa: enviada agora (pasta de capas) ou um dos prints da sugestão
  let caminho = capaPrint;
  let enviou = false;
  if (capaPronta) {
    const ext = capaPronta.type === "image/webp" ? "webp" : "jpg";
    caminho = `${edicao.ano}/${meuId()}/${crypto.randomUUID()}.${ext}`;
    const envio = await sb.storage.from(BUCKET).upload(caminho, capaPronta, {
      contentType: capaPronta.type,
      cacheControl: "31536000",
      upsert: false,
    });
    if (envio.error) {
      console.error(envio.error);
      toast("Não deu para enviar a capa. Tente de novo.", true);
      botaoOk.textContent = "Confirmar jogo";
      return validarEscolha();
    }
    enviou = true;
  }

  const args = { p_ano: edicao.ano, p_jogo: nome, p_capa: caminho };
  if (paresNovos) {
    args.p_nota = $("#jogo-nota").value;
    args.p_prints = escolhaSug ? escolhaSug.prints : [];
  }
  const ok = await chamar(
    "ao_escolher_jogo",
    args,
    modoEscolha ? "Jogo novo confirmado! 🎁" : "Jogo confirmado! Agora é segredo até a revelação 🤫",
  );
  // se o banco recusou, não deixa a imagem perdida na pasta
  if (!ok && enviou) await sb.storage.from(BUCKET).remove([caminho]);

  botaoOk.textContent = "Confirmar jogo";
  validarEscolha();
  if (ok) {
    som("confirmar");
    $("#janela-jogo").dataset.confirmado = "1";
    $("#janela-jogo").close();
    carregar();
  }
}

// ----- Admin -----
async function criarEdicao(form) {
  const ano = parseInt(form.ano.value, 10);
  if (!ano || !form.prazo.value) return;
  if (
    await chamar(
      "ao_criar_edicao",
      { p_ano: ano, p_prazo: form.prazo.value },
      "Edição criada. Inscrições abertas!",
    )
  )
    carregar();
}

async function removerParticipante(id) {
  if (!(await pergunta(`Remover ${perfil(id).nick}?`, "As sugestões feitas por essa pessoa e para ela também saem.", { ok: "Remover", perigo: true, icone: "🗑️" })))
    return;
  if (
    await chamar(
      "ao_remover_participante",
      { p_ano: edicao.ano, p_user: id },
      "Participante removido.",
    )
  )
    carregar();
}

async function sortear() {
  if (!(await pergunta(`Sortear com ${participantes.length} pessoas?`, "As inscrições fecham e cada um passa a ver quem tirou.", { ok: "Sortear", icone: "🎲" })))
    return;
  const r = await chamar("ao_sortear", { p_ano: edicao.ano }, null);
  if (!r) return;
  toast(
    r.repetiu_par_do_ano_passado
      ? "Sorteado! (não deu para evitar todos os pares do ano passado)"
      : "Sorteado! Cada um já pode ver quem tirou.",
  );
  carregar();
}

async function desfazerSorteio() {
  if (!(await pergunta("Desfazer o sorteio?", "As inscrições reabrem e o sorteio é apagado.", { ok: "Desfazer", perigo: true, icone: "↩️" })))
    return;
  if (
    await chamar("ao_desfazer_sorteio", { p_ano: edicao.ano }, "Sorteio desfeito. Inscrições reabertas.")
  )
    carregar();
}

async function encerrar() {
  const faltam = contagem ? contagem.participantes - contagem.escolheram : 0;
  const ok = faltam
    ? await pergunta(
        `Ainda faltam ${faltam} pessoa(s)`,
        "Encerrar mesmo assim? Quem não escolheu fica sem jogo.",
        { ok: "Encerrar assim mesmo", perigo: true, icone: "⚠️" },
      )
    : await pergunta("Encerrar e revelar?", "O resultado aparece para todo mundo.", { ok: "Revelar", icone: "🎉" });
  if (!ok) return;
  if (
    await chamar(
      "ao_encerrar",
      { p_ano: edicao.ano, p_forcar: faltam > 0 },
      "Encerrado! O resultado saiu. 🎉",
    )
  ) {
    location.hash = "#/revelacao";
    const ano = edicao.ano;
    await carregar();
    publicarCapas(ano, pares);
  }
}

// ---------------------------------------------------------------------
//  Relatório (imagem PNG no estilo das edições passadas)
//  verde = zerou · roxo = zerou depois do prazo · amarelo = jogando
//  azul = ainda não começou (dentro do prazo) · vermelho = não zerou ou desistiu
// ---------------------------------------------------------------------
const CORES = {
  zerado: "#3ddc84",
  atrasado: "#b48cff",
  jogando: "#ffd23f",
  pendente: "#6ea8ff",
  nao: "#ff5a5a",
};
// Cor de cada status: "não começou" fica azul enquanto o prazo corre e vermelho depois
function corDoStatus(status, ed) {
  if (status === "nao_comecou") return edicaoAcabou(ed) ? "nao" : "pendente";
  if (status === "desistiu") return "nao";
  return status;
}
function legendaDe(ed) {
  const l = [["zerado", "Zerou"], ["atrasado", "Zerou depois do prazo"], ["jogando", "Jogando"]];
  if (!edicaoAcabou(ed)) l.push(["pendente", "Não começou"], ["nao", "Desistiu"]);
  else l.push(["nao", "Não zerou / desistiu"]);
  return l;
}

function carregarImagem(url) {
  return new Promise((ok) => {
    if (!url) return ok(null);
    const i = new Image();
    i.crossOrigin = "anonymous";
    i.referrerPolicy = "no-referrer";
    i.onload = () => ok(i);
    i.onerror = () => ok(null);
    i.src = url;
  });
}

function retanguloArredondado(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function cortarTexto(ctx, texto, largura) {
  if (ctx.measureText(texto).width <= largura) return texto;
  let t = texto;
  while (t.length > 1 && ctx.measureText(t + "…").width > largura) t = t.slice(0, -1);
  return t + "…";
}

async function gerarRelatorio(comAvatares = true, ed = edicao, todos = pares) {
  await Promise.all([
    document.fonts.load('800 48px "Bricolage Grotesque"'),
    document.fonts.load('600 20px "Inter"'),
    document.fonts.load('700 26px "Inter"'),
  ]).catch(() => {});
  // edições antigas (histórico) já trazem nome, foto e capa prontos
  const hist = todos.length && todos[0].nome !== undefined;
  const nomeRecebeu = (p) => (hist ? p.nome : perfil(p.tirou).nick) || "?";
  const nomeEscolheu = (p) => (hist ? p.escolheu || "?" : perfil(p.quem).nick);
  if (!hist) await carregarImagensPares(todos);

  const lista = [...todos].sort((a, b) => a.ordem - b.ordem);
  const COLS = lista.length > 1 ? 2 : 1;
  const CW = 330, // cartão da pessoa
    VW = 165, // capa
    CH = 220,
    GAP = 22,
    PAD = 36,
    RODAPE = 170;
  const linhas = Math.ceil(lista.length / COLS);
  const W = PAD * 2 + COLS * (CW + VW) + (COLS - 1) * GAP;
  const H = PAD + linhas * CH + (linhas - 1) * GAP + RODAPE;

  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const ctx = c.getContext("2d");

  // fundo: ameixa com listras de papel de presente + a embaixadora em marca-d'água
  const g = ctx.createRadialGradient(W * 0.6, H * 0.35, 50, W * 0.5, H * 0.5, Math.max(W, H));
  g.addColorStop(0, "#3a1636");
  g.addColorStop(1, "#120a14");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.save();
  ctx.globalAlpha = 0.05;
  ctx.fillStyle = "#ffffff";
  for (let x = -H; x < W; x += 46) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + 14, 0);
    ctx.lineTo(x + 14 + H, H);
    ctx.lineTo(x + H, H);
    ctx.fill();
  }
  ctx.restore();
  const marca = await carregarImagem("img/marca.png");
  if (marca) {
    const mh = H * 0.9,
      mw = (marca.width * mh) / marca.height;
    ctx.globalAlpha = 0.55;
    ctx.drawImage(marca, (W - mw) / 2, H - mh - RODAPE * 0.3, mw, mh);
    ctx.globalAlpha = 1;
  }

  const imagens = await Promise.all(
    lista.map(async (p) => {
      if (hist)
        return {
          av: p.avatar ? await carregarImagem(p.avatar) : null,
          capa: p.capa ? await carregarImagem(p.capa) : null,
        };
      const av = perfil(p.tirou).avatar;
      const capa = p.capa && capas.get(p.capa);
      return {
        av: comAvatares && av ? await carregarImagem(av + (av.includes("?") ? "&" : "?") + "size=128") : null,
        capa: capa ? await carregarImagem(capa.url) : null,
      };
    }),
  );

  lista.forEach((p, i) => {
    const col = i % COLS,
      lin = Math.floor(i / COLS);
    const x = PAD + col * (CW + VW + GAP);
    const y = PAD + lin * (CH + GAP);
    const cor = p.jogo ? CORES[corDoStatus(p.status, ed)] : CORES.nao;
    const escuro = "#1a0d12";

    // sombra do bloco
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,.45)";
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 6;
    retanguloArredondado(ctx, x, y, CW + VW, CH, 14);
    ctx.fillStyle = "#000";
    ctx.fill();
    ctx.restore();

    // cartão da pessoa (fundo = status)
    ctx.save();
    retanguloArredondado(ctx, x, y, CW + VW, CH, 14);
    ctx.clip();
    ctx.fillStyle = cor;
    ctx.fillRect(x, y, CW, CH);
    // faixa escura no topo do cartão, como um banner de perfil
    ctx.fillStyle = "rgba(0,0,0,.14)";
    ctx.fillRect(x, y, CW, 64);

    // avatar
    const ax = x + 26,
      ay = y + 30,
      ar = 46;
    ctx.save();
    ctx.beginPath();
    ctx.arc(ax + ar, ay + ar, ar + 5, 0, Math.PI * 2);
    ctx.fillStyle = cor;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(ax + ar, ay + ar, ar, 0, Math.PI * 2);
    ctx.clip();
    if (imagens[i].av) ctx.drawImage(imagens[i].av, ax, ay, ar * 2, ar * 2);
    else {
      ctx.fillStyle = "#2a1a2e";
      ctx.fillRect(ax, ay, ar * 2, ar * 2);
      ctx.fillStyle = "#fbf1f4";
      ctx.font = '800 42px "Bricolage Grotesque", sans-serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(nomeRecebeu(p)[0].toUpperCase(), ax + ar, ay + ar + 2);
    }
    ctx.restore();

    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = escuro;
    ctx.font = '800 30px "Bricolage Grotesque", sans-serif';
    ctx.fillText(cortarTexto(ctx, nomeRecebeu(p), CW - 44), x + 24, y + 160);

    // etiqueta de status
    const rot = p.jogo ? rotuloStatusDe(p.status, ed) : "Sem jogo";
    ctx.font = '700 17px "Inter", sans-serif';
    const tw = ctx.measureText(rot).width;
    retanguloArredondado(ctx, x + 24, y + 176, tw + 24, 28, 14);
    ctx.fillStyle = escuro;
    ctx.fill();
    ctx.fillStyle = cor;
    ctx.fillText(rot, x + 36, y + 196);

    // capa do jogo
    const cx = x + CW;
    if (imagens[i].capa) desenharCobrindo(ctx, imagens[i].capa, cx, y, VW, CH);
    else {
      ctx.fillStyle = "#2a1a2e";
      ctx.fillRect(cx, y, VW, CH);
      ctx.fillStyle = "#fbf1f4";
      ctx.font = '700 16px "Inter", sans-serif';
      ctx.textAlign = "center";
      ctx.fillText(cortarTexto(ctx, p.jogo || "Sem jogo", VW - 16), cx + VW / 2, y + CH / 2);
      ctx.textAlign = "left";
    }
    // quem escolheu, embaixo da capa
    ctx.font = '700 14px "Inter", sans-serif';
    const por = cortarTexto(ctx, nomeEscolheu(p), VW - 30);
    const pw = ctx.measureText(por).width + 18;
    retanguloArredondado(ctx, cx + (VW - pw) / 2, y + CH - 34, pw, 24, 6);
    ctx.fillStyle = "rgba(20,11,22,.85)";
    ctx.fill();
    ctx.fillStyle = "#ffc94d";
    ctx.textAlign = "center";
    ctx.fillText(por, cx + VW / 2, y + CH - 17);
    ctx.textAlign = "left";
    ctx.restore();
  });

  // legenda
  const legY = H - RODAPE + 40;
  const legenda = legendaDe(ed).map(([k, t]) => [CORES[k], t]);
  ctx.font = '600 18px "Inter", sans-serif';
  const larguras = legenda.map(([, t]) => ctx.measureText(t).width + 44);
  let lx = (W - larguras.reduce((a, b) => a + b, 0)) / 2;
  legenda.forEach(([cor, t], k) => {
    ctx.beginPath();
    ctx.arc(lx + 9, legY - 6, 9, 0, Math.PI * 2);
    ctx.fillStyle = cor;
    ctx.fill();
    ctx.fillStyle = "#fbf1f4";
    ctx.fillText(t, lx + 24, legY);
    lx += larguras[k];
  });

  // título
  const titulo = `Resultados Amigo Oculto DiEx ${ed.ano}`;
  let tam = 56;
  ctx.font = `800 ${tam}px "Bricolage Grotesque", sans-serif`;
  while (ctx.measureText(titulo).width > W - PAD * 2 && tam > 28) {
    tam -= 2;
    ctx.font = `800 ${tam}px "Bricolage Grotesque", sans-serif`;
  }
  ctx.textAlign = "center";
  ctx.lineJoin = "round";
  ctx.lineWidth = 8;
  ctx.strokeStyle = "#120a14";
  ctx.strokeText(titulo, W / 2, H - 46);
  ctx.fillStyle = "#ffffff";
  ctx.fillText(titulo, W / 2, H - 46);
  ctx.font = '600 15px "Inter", sans-serif';
  ctx.fillStyle = "#b8a3bc";
  const hoje = new Date().toLocaleDateString("pt-BR");
  ctx.fillText(`Prazo: ${dataBR(ed.prazo)} · gerado em ${hoje}`, W / 2, H - 16);

  return new Promise((ok, erro) => {
    try {
      c.toBlob((b) => (b ? ok(b) : erro(new Error("vazio"))), "image/png");
    } catch (e) {
      erro(e);
    }
  });
}

async function baixarRelatorio(b, ed = edicao, todos = pares) {
  b.disabled = true;
  b.textContent = "Gerando…";
  let blob;
  try {
    blob = await gerarRelatorio(true, ed, todos);
  } catch {
    // se alguma foto do Discord bloquear o desenho, gera sem as fotos
    try {
      blob = await gerarRelatorio(false, ed, todos);
      toast("Gerei sem as fotos do Discord (o Discord bloqueou o acesso).", true);
    } catch (e) {
      console.error(e);
      toast("Não deu para gerar o relatório.", true);
    }
  }
  b.disabled = false;
  b.textContent = "Baixar relatório (imagem)";
  if (!blob) return;
  const url = URL.createObjectURL(blob);
  const a = el("a");
  a.href = url;
  a.download = `amigo-oculto-diex-${ed.ano}.png`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ---------------------------------------------------------------------
//  Discord (admin): capas públicas e "Postar relatório"
//  Depois da revelação, o admin copia as capas para a pasta pública
//  "ao-publico" (para o aviso de "zerou" mostrar a capa) e pode postar a
//  imagem do relatório no canal. Antes da revelação o banco recusa.
// ---------------------------------------------------------------------
const PUBLICO = "ao-publico";
const capasPublicadas = new Set(); // anos já conferidos nesta aba

async function publicarCapas(ano, lista) {
  if (!souAdmin || capasPublicadas.has(ano)) return;
  capasPublicadas.add(ano);
  try {
    const { data: ja } = await sb.storage.from(PUBLICO).list(`${ano}/capas`, { limit: 200 });
    const existe = new Set((ja || []).map((f) => f.name.replace(/\.[a-z]+$/, "")));
    for (const p of lista) {
      // depois de uma troca, a capa do jogo novo vai como "<id>-2"
      const nome = p.jogo_antigo ? p.tirou + "-2" : p.tirou;
      if (!p.capa || existe.has(nome)) continue;
      const ext = p.capa.endsWith(".jpg") ? "jpg" : "webp";
      const { data: arq, error } = await sb.storage.from(p.capa_pasta || BUCKET).download(p.capa);
      if (error || !arq) continue;
      await sb.storage.from(PUBLICO).upload(`${ano}/capas/${nome}.${ext}`, arq, {
        contentType: ext === "jpg" ? "image/jpeg" : "image/webp",
        cacheControl: "31536000",
        upsert: false,
      });
    }
  } catch (e) {
    console.error(e);
    capasPublicadas.delete(ano); // tenta de novo na próxima vez
  }
}

async function postarRelatorio(b, ed = edicao, todos = pares) {
  if (
    !(await pergunta(
      `Postar o relatório de ${ed.ano} no Discord?`,
      "A imagem dos resultados vai para o canal de avisos.",
      { ok: "Postar", icone: "📸" },
    ))
  )
    return;
  b.disabled = true;
  b.textContent = "Postando…";
  try {
    let blob;
    try {
      blob = await gerarRelatorio(true, ed, todos);
    } catch {
      blob = await gerarRelatorio(false, ed, todos);
    }
    const caminho = `${ed.ano}/relatorio-${crypto.randomUUID()}.png`;
    const up = await sb.storage.from(PUBLICO).upload(caminho, blob, {
      contentType: "image/png",
      cacheControl: "31536000",
      upsert: false,
    });
    if (up.error) throw up.error;
    const ok = await chamar("ao_postar_relatorio", { p_ano: ed.ano, p_caminho: caminho }, "Relatório postado no Discord! 📸");
    if (ok) som("confirmar");
  } catch (e) {
    console.error(e);
    toast(
      /bucket|not found|policy/i.test((e && e.message) || "")
        ? "Rode o discord.sql de novo no Supabase para liberar o envio."
        : "Não deu para postar o relatório.",
      true,
    );
  }
  b.disabled = false;
  b.textContent = "Postar no Discord";
}

function botaoPostar(ed, todos) {
  const b = semSom(botao("Postar no Discord", "discord", () => postarRelatorio(b, ed, todos)));
  return b;
}

// ---------------------------------------------------------------------
//  Topo e abas
// ---------------------------------------------------------------------
// Rodapé: ano, fase e prazo da edição atual
function renderRodape() {
  const ano = $("#rodape-ano"),
    fase = $("#rodape-fase"),
    prazo = $("#rodape-prazo");
  if (!ano) return;
  ano.textContent = edicao ? String(edicao.ano) : "";
  if (!edicao) {
    fase.hidden = prazo.hidden = true;
    return;
  }
  const t = {
    inscricao: inscricaoAberta() ? "Inscrições abertas" : "Inscrições encerradas",
    sorteado: escolhaAberta() ? "Escolhendo os jogos" : "Aguardando a revelação",
    encerrado: prazoPassou() ? "Edição encerrada" : "Revelado · zerando os jogos",
  }[edicao.fase];
  fase.textContent = t;
  fase.className = "pill" + (edicao.fase === "encerrado" && prazoPassou() ? "" : " ok");
  fase.hidden = false;
  prazo.textContent = `Edição ${edicao.ano}: zerar até ${dataBR(edicao.prazo)}`;
  prazo.hidden = false;
}

function renderConta() {
  const box = $("#conta");
  box.replaceChildren();
  // atalho para o site do DiEx Awards (abre numa aba nova)
  const aw = el("a", "botao-awards");
  aw.href = "https://lucascardosoex.github.io/DiExAwardsVote2026/";
  aw.target = "_blank";
  aw.rel = "noopener";
  aw.title = "DiEx Awards";
  aw.setAttribute("aria-label", "Abrir o DiEx Awards");
  const awIcone = el("img", "aw-icone");
  awIcone.src = "img/awards-icone.png";
  awIcone.alt = "";
  awIcone.width = awIcone.height = 22;
  aw.append(awIcone, el("span", "aw-txt", "DiEx Awards"));
  box.append(aw);
  if (!sb) return;
  if (session) {
    // botão exclusivo do admin, separado das abas da galera
    if (souAdmin) {
      const adm = el("a", "botao-admin" + (rotaAtual() === "admin" ? " ativo" : ""));
      adm.href = "#/admin";
      adm.title = "Painel do admin";
      adm.append(el("span", "adm-icone", "⚙"), el("span", "adm-txt", "Admin"));
      if (rotaAtual() === "admin") adm.setAttribute("aria-current", "page");
      box.append(adm);
    }
    box.append(
      avatar(meuId()),
      el("span", "conta-nick", perfil(meuId()).nick),
      botao("Sair", "ghost", deslogar),
    );
  } else {
    box.append(botao("Entrar com Discord", "discord", entrar));
  }
}

function rotaAtual() {
  const r = (location.hash.replace(/^#\/?/, "") || "").split("?")[0];
  return r === "quadro" ? "progresso" : r; // link antigo continua funcionando
}

function renderAbas(rota) {
  const nav = $("#abas");
  nav.replaceChildren();
  const abas = [["", "Início"]];
  if (edicao && session && participo()) abas.push(["sugestoes", "Sugestões"]);
  if (edicao && edicao.fase === "encerrado") {
    abas.push(["revelacao", "Revelação"], ["progresso", "Progresso"]);
    if (session && !participo()) abas.push(["sugestoes", "Sugestões"]);
  }
  if (edicao || edicoesReveladas.length || historico.length) abas.push(["resultados", "Resultados"]);
  if (abas.length < 2) return (nav.hidden = true);
  nav.hidden = false;
  abas.forEach(([r, t]) => {
    const a = linkAba(r, t, r === rota ? "ativa" : "");
    if (r === rota) a.setAttribute("aria-current", "page");
    nav.append(a);
  });
}

// ---------------------------------------------------------------------
//  Páginas
// ---------------------------------------------------------------------
function cabecalho(titulo, sub) {
  const h = el("section", "hero");
  if (edicao) h.append(el("p", "eyebrow", `Edição ${edicao.ano}`));
  h.append(el("h1", null, titulo));
  if (sub) h.append(el("p", "sub", sub));
  return h;
}

// Botão do evento no Discord (só aceita link https do Discord)
function botaoEvento(classe = "botao-link evento") {
  const url = CFG && CFG.linkEvento;
  if (!url || !/^https:\/\/(discord\.gg|discord\.com)\//.test(url)) return null;
  const a = el("a", classe, "📅 Evento no Discord");
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

function linhaFases() {
  const ol = el("ol", "fases");
  const atual = FASES.findIndex(([f]) => f === edicao.fase);
  FASES.forEach(([, nome], i) => {
    const li = el("li", i < atual ? "feita" : i === atual ? "atual" : "", nome);
    if (i === atual) li.setAttribute("aria-current", "step");
    ol.append(li);
  });
  return ol;
}

function listaGostos(p, colunasFixas = false) {
  const dl = el("dl", "gostos");
  const algum = p.plataformas || p.gosta || p.evita;
  [
    ["Joga em", p.plataformas],
    ["Curte", p.gosta],
    ["Evita", p.evita],
  ].forEach(([k, v]) => {
    // na lista de participantes, as 3 colunas aparecem sempre (alinhadas entre os cartões)
    if (v || (colunasFixas && algum)) dl.append(el("dt", null, k), el("dd", v ? null : "vazio", v || "—"));
  });
  // ajuda para quem escolhe (só aparece se a pessoa preencheu)
  if (p.zerados) dl.append(el("dt", null, "Já zerou"), textoComLinks(p.zerados, "zerados", "dd"));
  return dl.childElementCount ? dl : el("p", "hint", "Ainda não preencheu o perfil.");
}

function cartaoPerfil(p) {
  const c = el("article", "cartao participante");
  const topo = el("div", "participante-topo");
  topo.append(avatar(p.user_id, "grande"), el("h3", null, perfil(p.user_id).nick));
  if (p.user_id === meuId()) topo.append(el("span", "pill", "você"));
  c.append(topo, listaGostos(p, true));
  return c;
}

function viewInicio() {
  const app = $("#app");

  if (!edicao) {
    app.append(
      cabecalho(
        "Amigo Oculto de Jogos",
        "Ainda não tem nenhuma edição aberta. Quando o ArthasEx abrir as inscrições, elas aparecem aqui.",
      ),
    );
    if (souAdmin) app.append(linkAba("admin", "Abrir uma edição no painel →", "botao-link"));
    return;
  }

  app.append(cabecalho("Amigo Oculto de Jogos", subtituloInicio()), linhaFases(), cronograma());
  const ev = botaoEvento();
  if (ev) {
    const box = el("div", "acoes centro evento-box");
    box.append(ev);
    app.append(box);
  }

  if (!session) {
    const c = el("section", "cartao centro");
    c.append(
      el("p", null, "Entre com o Discord para participar."),
      botao("Entrar com Discord", "discord", entrar),
    );
    app.append(c);
  }

  if (edicao.fase === "inscricao") {
    if (session && (participo() || inscricaoAberta())) app.append(formInscricao());
    else if (session) app.append(avisoFechado("🔒", "Inscrições encerradas", "Essa edição já fechou. Fica para a próxima! Você ainda pode acompanhar tudo por aqui."));
  } else if (edicao.fase === "sorteado") {
    if (session && participo()) app.append(cartaoSorteio(), formInscricao(true));
    else if (session) app.append(cartaoEntrarAtrasado());
    app.append(barraContagem());
  } else {
    if (ultimoDia()) app.append(faixaUltimoDia());
    const troca = cartaoTrocaPendente();
    if (troca) app.append(troca);
    app.append(cartaoResultado());
  }

  const sec = el("section", "secao");
  sec.append(el("h2", null, `Participantes (${participantes.length})`));
  if (!participantes.length) {
    sec.append(el("p", "hint", "Ninguém entrou ainda. Seja o primeiro!"));
  } else {
    const grade = el("div", "grade-participantes");
    participantes.forEach((p) => grade.append(cartaoPerfil(p)));
    sec.append(grade);
  }
  app.append(sec);
}

// Chegou depois do sorteio: pede para entrar e o admin encaixa na corrente
function cartaoEntrarAtrasado() {
  const meu = pedidosEntrada.find((p) => p.user_id === meuId());
  if (meu) {
    const c = avisoFechado(
      "⏳",
      "Pedido enviado",
      "O admin vai ver o seu pedido. Quando ele aprovar, você entra na corrente e o seu amigo oculto aparece aqui.",
    );
    const acoes = el("div", "acoes centro");
    acoes.append(
      botaoCancelar(async () => {
        if (await chamar("ao_cancelar_pedido", { p_ano: edicao.ano }, "Pedido cancelado.")) carregar();
      }, "Cancelar pedido"),
    );
    c.append(acoes);
    return c;
  }
  const c = el("section", "cartao destaque presente");
  c.append(
    el("h2", null, "Chegou atrasado?"),
    el(
      "p",
      "hint",
      "O sorteio já saiu, mas ainda dá para entrar: peça aqui e o admin te encaixa na corrente, sem refazer o sorteio. Tudo opcional e livre.",
    ),
  );
  const f = el("form", "form-perfil");
  f.noValidate = true;
  [
    ["plataformas", "Onde você joga", "Ex.: PC, PS5, Switch", 200, false],
    ["gosta", "Do que você curte", "Ex.: RPG, metroidvania, jogos curtos", 400, true],
    ["evita", "O que você não quer", "Ex.: terror, jogo online, já zerei Elden Ring", 400, true],
  ].forEach(([nome, rotulo, dica, max, grande]) => {
    const l = el("label", "campo");
    const i = el(grande ? "textarea" : "input");
    i.name = nome;
    i.maxLength = max;
    i.placeholder = dica;
    if (grande) i.rows = 2;
    l.append(el("span", null, rotulo), i);
    f.append(l);
  });
  const acoes = el("div", "acoes");
  const ok = botao("Pedir para entrar", "primario");
  ok.type = "submit";
  acoes.append(ok);
  f.append(acoes);
  f.onsubmit = async (e) => {
    e.preventDefault();
    const r = await chamar(
      "ao_pedir_entrada",
      { p_ano: edicao.ano, p_plataformas: f.plataformas.value, p_gosta: f.gosta.value, p_evita: f.evita.value },
      "Pedido enviado! Agora é com o admin.",
    );
    if (r) carregar();
  };
  c.append(f);
  return c;
}

function avisoFechado(icone, titulo, texto) {
  const c = el("section", "cartao aviso-fechado centro");
  c.append(el("div", "fechado-icone", icone), el("h2", null, titulo), el("p", "hint", texto));
  return c;
}

const CAMPOS_PERFIL = [
  ["plataformas", "Onde você joga", "Ex.: PC, PS5, Switch", 200, false],
  ["gosta", "Do que você curte", "Ex.: RPG, metroidvania, jogos curtos", 400, true],
  ["evita", "O que você não quer", "Ex.: terror, jogo online, jogos muito longos", 400, true],
];
const CAMPOS_EXTRAS = [
  ["zerados", "Jogos que você já zerou", "Link da sua planilha, Backloggd ou Notion, ou os principais jogos", 500, true],
];

function camposPerfil(f, meu, lista) {
  lista.forEach(([nome, rotulo, dica, max, grande]) => {
    const l = el("label", "campo");
    const i = el(grande ? "textarea" : "input");
    i.name = nome;
    i.maxLength = max;
    i.placeholder = dica;
    i.value = meu ? meu[nome] || "" : "";
    if (grande) i.rows = 2;
    l.append(el("span", null, rotulo), i);
    f.append(l);
  });
}

// depoisDoSorteio: versão recolhida no Início, sem cancelar inscrição
function formInscricao(depoisDoSorteio = false) {
  const meu = participantes.find((p) => p.user_id === meuId());
  const c = el(depoisDoSorteio ? "details" : "section", "cartao destaque presente" + (depoisDoSorteio ? " perfil-recolhido" : ""));
  if (depoisDoSorteio) {
    c.append(el("summary", null, "✏️ Editar seu perfil (ajuda quem te tirou a acertar no jogo)"));
  } else {
    if (meu && !inscricaoAberta())
      c.append(el("p", "selo-fechado", "🔒 Inscrições encerradas: você está dentro! Ainda dá para editar o seu perfil."));
    c.append(
      el("h2", null, meu ? "Seu perfil" : "Quero participar"),
      el("p", "hint", "Tudo opcional e livre. Ajuda quem te tirar a acertar no jogo."),
    );
  }
  const f = el("form", "form-perfil");
  f.noValidate = true;
  camposPerfil(f, meu, CAMPOS_PERFIL);
  if (partExtras) camposPerfil(f, meu, CAMPOS_EXTRAS);
  const acoes = el("div", "acoes");
  const ok = botao(meu ? "Salvar perfil" : "Participar", "primario");
  semSom(ok); // o som toca quando der certo (confirmar ao entrar, salvar ao editar)
  ok.type = "submit";
  acoes.append(ok);
  if (meu && !depoisDoSorteio) acoes.append(botao("Cancelar inscrição", "ghost perigo cancelar-insc", sair));
  f.append(acoes);
  f.onsubmit = (e) => {
    e.preventDefault();
    salvarInscricao(f);
  };
  c.append(f);
  return c;
}

function cartaoSorteio() {
  const meu = pares.find((p) => p.quem === meuId());
  const c = el("section", "cartao destaque presente sorteio");
  if (!meu) {
    c.append(el("p", "hint", "Carregando o seu sorteio…"));
    return c;
  }

  // Primeira vez: um presente fechado para abrir (com som e confete)
  if (!meu.jogo && lerLocal(chavePresente()) !== "1") {
    c.classList.add("fechado");
    const trocou = !!meu.trocado_em;
    c.append(
      el("div", "caixa-presente", "🎁"),
      el("h2", null, trocou ? "Seu amigo oculto mudou!" : "Seu amigo oculto chegou"),
      el(
        "p",
        "hint",
        trocou
          ? "Alguém entrou atrasado e foi encaixado na corrente logo depois de você. Agora você tirou outra pessoa. Abra quando ninguém estiver olhando 👀"
          : "Abra quando ninguém estiver olhando a sua tela 👀",
      ),
      semSom(botao("Abrir o presente", "primario grande", abrirPresente)),
    );
    return c;
  }

  // Oculto: só um aviso e o botão para mostrar
  if (discreto()) {
    c.classList.add("fechado", "oculto");
    const acoes = el("div", "acoes centro");
    acoes.append(
      botao("👀 Mostrar", "primario", () => {
        gravarLocal("ao_discreto", "0");
        render(true);
      }),
    );
    c.append(
      el("div", "caixa-presente", "🙈"),
      el("h2", null, "Sorteio oculto"),
      el(
        "p",
        "hint",
        meu.jogo
          ? "Quem você tirou e o jogo escolhido estão escondidos, para não vazar na tela."
          : "Quem você tirou está escondido, para não vazar na tela.",
      ),
      acoes,
    );
    return c;
  }

  const alvo = participantes.find((p) => p.user_id === meu.tirou) || { user_id: meu.tirou };
  const topo = el("div", "tirou");
  topo.append(avatar(meu.tirou, "enorme"));
  const txt = el("div");
  txt.append(el("p", "eyebrow", "Você tirou"), el("h2", "tirou-nome", perfil(meu.tirou).nick));
  topo.append(txt);
  c.append(botaoDiscreto());
  c.append(topo);

  const corpo = el("div", "sorteio-corpo");
  const esq = el("div");
  esq.append(el("h3", "mini", "O que essa pessoa disse"), listaGostos(alvo));
  const minhas = sugestoes.filter((s) => s.autor === meuId() && s.para === meu.tirou);
  esq.append(el("h3", "mini", "Suas sugestões para essa pessoa"));
  if (minhas.length) {
    const ul = el("ul", "lista-curta");
    minhas.forEach((s) => ul.append(el("li", null, s.titulo)));
    esq.append(ul);
  } else {
    esq.append(el("p", "hint", "Nenhuma ainda."));
  }
  esq.append(linkAba("sugestoes", "Abrir suas listas →", "rodape-link"));
  corpo.append(esq);

  const dir = el("div", "escolha");
  const previa = trocasPrevias.find((t) => t.quem === meuId());
  const reescolha = previa && previa.status === "aprovada" && !meu.jogo && (!previa.ate || Date.now() < new Date(previa.ate));
  if (meu.jogo) {
    dir.append(
      imgCapa(meu.capa, meu.jogo, "media"),
      el("p", "eyebrow", "Seu jogo escolhido"),
      el("h3", "jogo-nome", meu.jogo),
      el("p", "hint", "Confirmado e travado. Ninguém vê até a revelação."),
      blocoTrocaPrevia(previa, meu),
    );
  } else if (reescolha) {
    dir.append(
      el("div", "capa media vazia-escolha", "🔁"),
      el("p", null, `Troca aprovada! Escolha outro jogo no lugar de ${meu.jogo_previo || "o anterior"}.`),
      botao("Escolher outro jogo", "primario", () => abrirEscolha(meu.tirou)),
    );
    if (previa.ate) dir.append(el("p", "hint", "Até " + textoData(previa.ate)));
  } else if (!escolhaAberta()) {
    dir.append(
      el("div", "capa media vazia-escolha fechada", "🔒"),
      el("p", null, `A escolha encerrou em ${textoData(edicao.escolha_ate)}.`),
      el("p", "hint", "Ficou sem jogo? Fale com o admin."),
    );
  } else {
    dir.append(
      el("div", "capa media vazia-escolha", "?"),
      el("p", null, "Quando decidir, escolha o jogo e suba a capa."),
      botao("Escolher o jogo", "primario", () => abrirEscolha(meu.tirou)),
    );
    if (edicao.escolha_ate) dir.append(el("p", "hint", "Até " + textoData(edicao.escolha_ate)));
  }
  corpo.append(dir);
  c.append(corpo);
  return c;
}

function barraContagem() {
  const c = el("section", "contagem");
  const total = contagem ? contagem.participantes : participantes.length;
  const feitos = contagem ? contagem.escolheram : 0;
  c.append(el("p", null, `${feitos} de ${total} já escolheram o jogo`));
  const barra = el("div", "barra");
  const cheio = el("span");
  cheio.style.width = total ? `${(feitos / total) * 100}%` : "0";
  barra.append(cheio);
  barra.setAttribute("role", "progressbar");
  barra.setAttribute("aria-valuemin", "0");
  barra.setAttribute("aria-valuemax", String(total));
  barra.setAttribute("aria-valuenow", String(feitos));
  if (pendentes && pendentes.mostrar) {
    const lista = pendentes.pessoas || [];
    if (!lista.length) {
      c.append(barra, el("p", "hint", "Todo mundo já escolheu! 🎉"));
    } else {
      const box = el("div", "pendentes");
      box.append(el("p", "pendentes-titulo", `⏳ Ainda falta${lista.length > 1 ? "m" : ""} escolher (${lista.length}):`));
      const ul = el("ul", "pendentes-lista");
      lista.forEach((id) => {
        const li = el("li", id === meuId() ? "eu" : null);
        li.append(pessoa(id));
        ul.append(li);
      });
      box.append(ul);
      if (edicao.escolha_ate) box.append(el("p", "hint", "A escolha vai até " + textoData(edicao.escolha_ate) + "."));
      c.append(barra, box);
    }
    return c;
  }
  c.append(barra, el("p", "hint", "Sem nomes: ninguém sabe quem falta."));
  return c;
}

const MOTIVOS_TROCA = { zerado: "já tinha zerado", nao_roda: "não roda", outro: "outro motivo" };
const DIAS_TROCA = 7;

function prazoTroca() {
  return edicao && edicao.encerrado_em ? new Date(edicao.encerrado_em).getTime() + DIAS_TROCA * 86_400_000 : 0;
}

// Motivo da troca: uma escolha só (rádio). O botão de pedir fica travado até escolher.
let idMotivo = 0;
function escolhaMotivo(opcoes, aoEscolher) {
  const box = el("fieldset", "motivos");
  box.append(el("legend", null, "Motivo da troca (escolha um)"));
  const nome = "motivo-troca-" + ++idMotivo;
  opcoes.forEach(([k, texto]) => {
    const l = el("label", "motivo");
    const r = el("input");
    r.type = "radio";
    r.name = nome;
    r.value = k;
    r.onchange = () => r.checked && aoEscolher(k);
    l.append(r, el("span", null, texto));
    box.append(l);
  });
  box.append(el("p", "hint motivo-falta", "Selecione o motivo para continuar."));
  box.addEventListener("change", () => box.classList.add("escolhido"));
  return box;
}

// Antes da revelação: quem deu o presente pede para trocar o jogo escolhido.
// O admin vê só quem pediu e o motivo (nem o jogo, nem quem a pessoa tirou).
function blocoTrocaPrevia(previa, meu) {
  const box = el("div", "troca");
  if (previa && previa.status === "pedida") {
    box.append(
      el("p", "troca-aviso", `⏳ Você pediu troca (${MOTIVOS_TROCA[previa.motivo]}). Esperando o admin.`),
      botaoCancelar(async () => {
        if (await chamar("ao_cancelar_troca_previa", { p_ano: edicao.ano }, "Pedido de troca cancelado.")) carregar();
      }, "Cancelar pedido de troca"),
    );
    return box;
  }
  if (previa && previa.status === "recusada") {
    box.append(el("p", "hint", "O admin recusou a troca: esse continua sendo o jogo."));
    return box;
  }
  if (previa || !nivelTroca() || nivelPares !== 0) return box; // já usou a troca (ou setup antigo)
  const abrir = botao("Solicitar troca", "ghost pequeno", () => {
    abrir.remove();
    const f = el("form", "form-troca");
    f.noValidate = true;
    let motivo = null;
    const ok = botao("Solicitar troca", "primario");
    ok.type = "submit";
    ok.disabled = true;
    const motivos = escolhaMotivo(
      [
        ["zerado", "A pessoa já zerou esse jogo"],
        ["nao_roda", "O jogo não roda para ela"],
      ],
      (k) => {
        motivo = k;
        ok.disabled = false;
      },
    );
    f.append(
      el(
        "p",
        "hint",
        "Só se você descobriu que a pessoa já zerou ou que o jogo não roda para ela. O admin vê só que você pediu e o motivo: nem o jogo, nem quem você tirou. Dá para pedir uma vez só.",
      ),
      motivos,
    );
    const acoes = el("div", "acoes");
    acoes.append(botaoCancelar(() => render(true)), ok);
    f.append(acoes);
    f.onsubmit = async (e) => {
      e.preventDefault();
      const certeza = await pergunta(
        "Solicitar troca mesmo?",
        "A troca é só para quando a pessoa já zerou o jogo ou ele não roda para ela. Não vale trocar porque mudou de ideia. Se o admin aprovar, você escolhe outro jogo; o atual sai da escolha.",
        { ok: "Solicitar troca", icone: "🔁" },
      );
      if (!certeza) return;
      if (await chamar("ao_pedir_troca_previa", { p_ano: edicao.ano, p_motivo: motivo }, "Pedido de troca enviado!")) carregar();
    };
    box.append(f);
  });
  box.append(abrir);
  return box;
}

// Admin: mostrar para todo mundo quem ainda falta escolher (só os nomes)
function botaoPendentes() {
  const box = el("div", "pedidos-entrada");
  if (!pendentes) return box; // setup antigo
  const ligado = pendentes.mostrar;
  box.append(
    el("h3", "mini", "Quem falta escolher"),
    el(
      "p",
      "hint",
      ligado
        ? "Ligado: todo mundo vê, na página inicial, os nomes de quem ainda não escolheu."
        : "Desligado: ninguém sabe quem falta (nem você). Ligue quando o prazo apertar para dar um empurrão.",
    ),
  );
  const a = el("div", "acoes");
  a.append(
    botao(ligado ? "Esconder quem falta" : "Mostrar quem falta", ligado ? "ghost" : "primario", async () => {
      if (!ligado) {
        const ok = await pergunta(
          "Mostrar quem falta escolher?",
          "Todo mundo (inclusive você) vai ver os nomes de quem ainda não escolheu o jogo. Não mostra quem tirou quem nem os jogos.",
          { ok: "Mostrar", icone: "⏳" },
        );
        if (!ok) return;
      }
      if (await chamar("ao_mostrar_pendentes", { p_ano: edicao.ano, p_mostrar: !ligado }, ligado ? "Lista escondida." : "Lista liberada!"))
        carregar();
    }),
  );
  box.append(a);
  return box;
}

// Admin: pedidos de troca antes da revelação (sem jogo e sem par)
function painelTrocasPrevias() {
  const box = el("div", "pedidos-entrada");
  const pedidas = trocasPrevias.filter((t) => t.status === "pedida");
  box.append(el("h3", "mini", `Pedidos de troca de jogo (${pedidas.length})`));
  if (!pedidas.length) {
    box.append(el("p", "hint", "Ninguém pediu. Quem já escolheu pode solicitar troca uma vez, se a pessoa já zerou ou o jogo não roda."));
    return box;
  }
  const ul = el("ul", "lista-admin");
  pedidas.forEach((t) => {
    const li = el("li");
    li.append(pessoa(t.quem), el("span", "hint", MOTIVOS_TROCA[t.motivo]));
    const bts = el("span", "pedido-botoes");
    bts.append(
      botao("Aprovar", "primario", async () => {
        const ok = await pergunta(
          `Aprovar a troca de ${perfil(t.quem).nick}?`,
          "O jogo atual sai da escolha e a pessoa escolhe outro até o fim da escolha (ou em 48h, se o prazo já estiver acabando). Você não vê o jogo nem quem ela tirou.",
          { ok: "Aprovar", icone: "🔁" },
        );
        if (ok && (await chamar("ao_decidir_troca_previa", { p_ano: edicao.ano, p_quem: t.quem, p_aprovar: true }, "Troca aprovada.")))
          carregar();
      }),
      botaoCancelar(async () => {
        if (await chamar("ao_decidir_troca_previa", { p_ano: edicao.ano, p_quem: t.quem, p_aprovar: false }, "Troca recusada."))
          carregar();
      }, "Recusar", "ghost perigo"),
    );
    li.append(bts);
    ul.append(li);
  });
  box.append(ul);
  return box;
}

// Quem recebeu: pedir troca ("já zerei" / "não roda") ou ver como está o pedido
function blocoTroca(p) {
  const box = el("div", "troca");
  if (p.troca_status === "pedida") {
    box.append(
      el("p", "troca-aviso", `⏳ Você pediu troca (${MOTIVOS_TROCA[p.troca_motivo]}). Esperando o admin.`),
      botaoCancelar(async () => {
        if (await chamar("ao_cancelar_troca", { p_ano: edicao.ano }, "Pedido de troca cancelado.")) carregar();
      }, "Cancelar pedido de troca"),
    );
    return box;
  }
  if (p.troca_status === "recusada") {
    box.append(el("p", "hint", "O admin recusou a troca: esse continua sendo o seu jogo."));
    return box;
  }
  if (p.troca_status || !nivelTroca() || Date.now() > prazoTroca() || edicaoAcabou(edicao)) return box;
  const abrir = botao("Já zerei / não roda? Pedir troca", "ghost pequeno", () => {
    abrir.remove();
    const f = el("form", "form-troca");
    f.noValidate = true;
    let motivo = null;
    const motivos = escolhaMotivo(
      [
        ["zerado", "Já zerei esse jogo"],
        ["nao_roda", "O jogo não roda para mim"],
      ],
      (k) => {
        motivo = k;
        validar();
      },
    );
    const txt = el("textarea");
    txt.maxLength = 300;
    txt.rows = 2;
    txt.placeholder = "Conte rapidinho (ex.: zerei em 2023 / meu PC não tem placa de vídeo)";
    const ok = botao("Pedir troca", "primario");
    ok.type = "submit";
    const validar = () => (ok.disabled = !motivo);
    txt.oninput = validar;
    validar();
    f.append(
      el("p", "hint", `Só se você já zerou ou não roda mesmo. Dá para pedir só uma vez, até ${textoData(new Date(prazoTroca()).toISOString())}. Se o admin aprovar, ${perfil(p.quem).nick} escolhe outro jogo em até ${DIAS_TROCA} dias.`),
      motivos,
      txt,
    );
    const acoes = el("div", "acoes");
    acoes.append(botaoCancelar(() => render(true)), ok);
    f.append(acoes);
    f.onsubmit = async (e) => {
      e.preventDefault();
      const certeza = await pergunta(
        "Pedir troca mesmo?",
        "A troca é só para quando você já zerou o jogo ou ele realmente não roda. Não vale pedir porque não curtiu a escolha: faz parte da brincadeira jogar o que te deram 😉 Dá para pedir uma vez só.",
        { ok: motivo === "zerado" ? "Já zerei, pedir troca" : "Não roda, pedir troca", icone: "🔁" },
      );
      if (!certeza) return;
      if (await chamar("ao_pedir_troca", { p_ano: edicao.ano, p_motivo: motivo, p_texto: txt.value }, "Pedido de troca enviado!"))
        carregar();
    };
    box.append(f);
    txt.focus();
  });
  box.append(abrir);
  return box;
}
function nivelTroca() {
  return nivelPares <= 1;
}

// Troca aprovada e ainda sem jogo novo: quem deu escolhe; passou o prazo, quem recebeu escolhe sozinho
function cartaoTrocaPendente() {
  if (!session || !edicao || edicao.fase !== "encerrado") return null;
  const agora = Date.now();
  const pend = (p) => p.troca_status === "aprovada" && !p.jogo;
  const dar = pares.find((p) => pend(p) && p.quem === meuId() && agora < new Date(p.troca_ate));
  const meu = pares.find((p) => pend(p) && p.tirou === meuId());
  if (!dar && !meu) return null;
  const c = el("section", "cartao destaque presente centro troca-pendente");
  if (dar) {
    c.append(
      el("div", "caixa-presente pequena", "🔁"),
      el("h2", null, `${perfil(dar.tirou).nick} vai ganhar outro jogo`),
      el(
        "p",
        "hint",
        `${dar.jogo_antigo}: ${MOTIVOS_TROCA[dar.troca_motivo]}${dar.troca_texto ? ` (“${dar.troca_texto}”)` : ""}. Escolha outro até ${textoData(dar.troca_ate)}.`,
      ),
    );
    const a = el("div", "acoes centro");
    a.append(botao("Escolher outro jogo", "primario", () => abrirEscolha(dar.tirou, "troca", dar)));
    c.append(a);
  }
  if (meu && !dar) {
    const passou = agora >= new Date(meu.troca_ate);
    c.append(
      el("div", "caixa-presente pequena", "🔁"),
      el("h2", null, passou ? "Escolha você mesmo o seu jogo" : "Troca aprovada!"),
      el(
        "p",
        "hint",
        passou
          ? `${perfil(meu.quem).nick} não escolheu outro a tempo. Agora quem escolhe é você (o prazo para zerar continua o mesmo).`
          : `${perfil(meu.quem).nick} vai escolher outro jogo para você até ${textoData(meu.troca_ate)}.`,
      ),
    );
    if (passou) {
      const a = el("div", "acoes centro");
      a.append(botao("Escolher meu jogo", "primario", () => abrirEscolha(meuId(), "sozinho", meu)));
      c.append(a);
    }
  }
  return c;
}

function cartaoResultado() {
  const c = el("section", "cartao destaque presente centro");
  const recebido = session && pares.find((p) => p.tirou === meuId());
  c.append(el("h2", null, "O resultado saiu! 🎉"));
  if (recebido && recebido.jogo) {
    const box = el("div", "recebido");
    box.append(imgCapa(recebido.capa, recebido.jogo, "media"));
    const t = el("div");
    t.append(
      el("p", "eyebrow", "Seu desafio"),
      el("h3", "jogo-nome", recebido.jogo),
      el(
        "p",
        "hint",
        recebido.escolheu_sozinho
          ? "Escolhido por você (troca)"
          : `Escolhido por ${perfil(recebido.quem).nick}` + (recebido.jogo_antigo ? ` (no lugar de ${recebido.jogo_antigo})` : ""),
      ),
      extrasDoJogo(recebido),
      edicaoAcabou(edicao)
        ? el("span", "pill " + recebido.status, rotuloStatus(recebido.status))
        : seletorStatus(recebido.status),
      blocoTroca(recebido),
    );
    box.append(t);
    c.append(box);
  } else if (recebido && recebido.troca_status === "aprovada") {
    c.append(el("p", "hint", "Troca aprovada: o jogo novo aparece aqui quando for escolhido."));
  } else if (recebido) {
    c.append(el("p", "hint", `${perfil(recebido.quem).nick} não escolheu um jogo a tempo.`));
  }
  const acoes = el("div", "acoes centro");
  acoes.append(
    linkAba("revelacao", "Ver a revelação", "botao-link primario"),
    linkAba("progresso", "Ver o progresso", "botao-link"),
  );
  c.append(acoes);
  return c;
}

// Status de uma edição anterior que ainda está no prazo (pela aba Resultados)
async function mudarStatusDe(ed, par, status) {
  if (par.status === status) return;
  if (!(await confirmarStatus(status, par.jogo))) return;
  const antes = par.status;
  par.status = status;
  render(true);
  const ok = await chamar("ao_mudar_status", { p_ano: ed.ano, p_status: status }, null);
  if (!ok) {
    par.status = antes;
    return render(true);
  }
  if (status === "zerado") (som("zerou"), confete(120), toast("Zerou! 🏆"));
  else if (status === "jogando") (som("jogando"), toast("Bora! 🎮"));
  else if (status === "desistiu") (som("desistiu"), toast("Fica para a próxima… 🏳️"));
  else toast("Status atualizado.");
}

function seletorStatus(atual, aoMudar = mudarStatus) {
  const g = el("div", "segmentado");
  g.setAttribute("role", "group");
  g.setAttribute("aria-label", "Seu progresso");
  Object.entries(STATUS).forEach(([k, t]) => {
    const b = semSom(botao(t, k === atual ? "on " + k : k, () => aoMudar(k)));
    b.setAttribute("aria-pressed", String(k === atual));
    g.append(b);
  });
  return g;
}

// ----- Sugestões -----
function viewSugestoes() {
  const app = $("#app");
  if (!edicao || !session) {
    app.append(cabecalho("Sugestões", "Entre com o Discord para ver as listas."));
    return;
  }

  if (edicao.fase === "encerrado") {
    app.append(cabecalho("Sugestões", "As listas que cada um montou, agora liberadas para todo mundo."));
    const grade = el("div", "grade-listas");
    participantes.forEach((p) => {
      const para = sugestoes.filter((s) => s.para === p.user_id);
      const sec = el("section", "cartao lista");
      const h = el("div", "participante-topo");
      h.append(avatar(p.user_id, "grande"), el("h3", null, "Para " + perfil(p.user_id).nick), contador(para.length));
      sec.append(h);
      if (!para.length) {
        sec.append(el("p", "hint vazia", "Ninguém sugeriu nada."));
      } else {
        const porAutor = {};
        para.forEach((s) => (porAutor[s.autor] ||= []).push(s));
        Object.entries(porAutor).forEach(([autor, lista]) => {
          const bloco = el("div", "bloco-autor");
          bloco.append(pessoa(autor, "pequena"), listaSugestoes(lista, false));
          sec.append(bloco);
        });
      }
      grade.append(doisLados(sec));
    });
    app.append(grade);
    return;
  }

  if (!participo()) {
    app.append(cabecalho("Sugestões", "Entre na edição para montar suas listas."));
    return;
  }

  app.append(
    cabecalho(
      "Suas listas de sugestões",
      "Monte uma lista de ideias para cada pessoa. Só você vê, até a revelação: aí todo mundo descobre o que você pensou para ele.",
    ),
  );
  const outros = participantes.filter((p) => p.user_id !== meuId());
  if (!outros.length) {
    app.append(el("p", "hint", "Quando mais gente entrar, as listas aparecem aqui."));
    return;
  }
  const meu = pares.find((p) => p.quem === meuId());
  // no modo discreto, quem você tirou não vai para o topo nem ganha a etiqueta
  const abriu = meu && lerLocal(chavePresente()) === "1" && !discreto();
  // quem você tirou aparece primeiro (só você vê esta página)
  if (abriu) outros.sort((a, b) => (b.user_id === meu.tirou) - (a.user_id === meu.tirou));

  const grade = el("div", "grade-listas");
  outros.forEach((p) => {
    const sec = el("section", "cartao lista");
    sec.dataset.para = p.user_id;
    const h = el("div", "participante-topo");
    h.append(avatar(p.user_id, "grande"), el("h3", null, perfil(p.user_id).nick));
    h.append(contador(sugestoes.filter((x) => x.autor === meuId() && x.para === p.user_id).length));
    sec.append(h);
    if (abriu && meu.tirou === p.user_id) sec.append(el("span", "pill ok tirou-tag", "🎁 quem você tirou"));
    const dica = [p.plataformas, p.gosta].filter(Boolean).join(" · ");
    if (dica) sec.append(el("p", "hint", dica));
    if (p.evita) sec.append(el("p", "hint evita", "Evita: " + p.evita));

    const minhas = sugestoes.filter((s) => s.autor === meuId() && s.para === p.user_id);
    sec.append(listaSugestoes(minhas, true));

    const f = el("form", "form-sugestao");
    f.noValidate = true;
    const rasc = rascunhos.get(p.user_id) || {};
    const t = el("input");
    t.name = "titulo";
    t.value = rasc.titulo || "";
    t.maxLength = 120;
    t.placeholder = "Nome do jogo";
    t.setAttribute("aria-label", "Nome do jogo para " + perfil(p.user_id).nick);
    const n = el("input");
    n.name = "nota";
    n.value = rasc.nota || "";
    n.maxLength = 300;
    f.oninput = () => rascunhos.set(p.user_id, { titulo: t.value, nota: n.value });
    n.placeholder = "Comentário, trailer do jogo, etc. (opcional)";
    n.setAttribute("aria-label", "Comentário");
    const b = semSom(botao("Adicionar", "primario")); // toca o som da sugestão ao dar certo
    b.type = "submit";
    f.append(t, n);
    if (colunasNovas) {
      const pend = printsPendentes.get(p.user_id) || [];
      const linha = el("div", "prints-linha");
      if (pend.length < MAX_PRINTS) {
        const lbl = el("label", "botao-print");
        const arq = el("input");
        arq.type = "file";
        arq.accept = "image/png,image/jpeg,image/webp";
        arq.multiple = true;
        arq.onchange = () => adicionarPrints(p.user_id, [...arq.files]);
        lbl.append(el("span", null, pend.length ? "+ Prints" : "📷 Prints (opcional)"), arq);
        linha.append(lbl);
      }
      pend.forEach((blob, k) => {
        const pr = el("span", "print pendente");
        const i = el("img");
        i.src = URL.createObjectURL(blob);
        i.alt = "";
        const x = botao("×", "tirar-print", () => {
          pend.splice(k, 1);
          render(true);
        });
        x.setAttribute("aria-label", "Tirar este print");
        pr.append(i, x);
        linha.append(pr);
      });
      f.append(linha);
    }
    f.append(b);
    f.onsubmit = (e) => {
      e.preventDefault();
      sugerir(p.user_id, f);
    };
    sec.append(f);
    grade.append(doisLados(sec));
  });
  app.append(grade);
}

// Layout 1x1: perfil e formulário à esquerda, sugestões à direita
function doisLados(sec) {
  const esq = el("div", "lado-esq");
  const dir = el("div", "lado-dir");
  [...sec.children].forEach((c) =>
    (c.matches("ul.sugestoes, .bloco-autor, .vazia") ? dir : esq).append(c),
  );
  sec.append(esq, dir);
  return sec;
}

function contador(n) {
  return el("span", "contador", n ? `${n} sugest${n === 1 ? "ão" : "ões"}` : "");
}

function miniaturas(caminhos) {
  const box = el("div", "prints");
  caminhos.forEach((c, k) => {
    const x = capas.get(c);
    if (!x) return;
    const b = el("button", "print");
    b.type = "button";
    b.setAttribute("aria-label", `Ver print ${k + 1}`);
    const i = el("img");
    i.src = x.url;
    i.alt = "";
    i.loading = "lazy";
    b.append(i);
    b.onclick = () => verFoto(x.url);
    box.append(b);
  });
  return box;
}

function listaSugestoes(lista, editavel) {
  if (!lista.length) return el("p", "hint vazia", "Lista vazia.");
  const ul = el("ul", "sugestoes");
  lista.forEach((s) => {
    const li = el("li");
    if (editavel && editando === s.id) {
      // modo edição: o mini-cartão vira um formulário
      li.classList.add("editando");
      const f = el("form", "form-editar");
      f.noValidate = true;
      const ep = edicaoPrints || (edicaoPrints = { manter: [...(s.prints || [])], novos: [], titulo: s.titulo, nota: s.nota || "" });
      const t = el("input");
      t.name = "titulo";
      t.maxLength = 120;
      t.value = ep.titulo;
      t.setAttribute("aria-label", "Nome do jogo");
      const n = el("textarea");
      n.name = "nota";
      n.maxLength = 300;
      n.rows = 3;
      n.value = ep.nota;
      n.placeholder = "Comentário, trailer do jogo, etc. (opcional)";
      n.setAttribute("aria-label", "Comentário");
      const acoes = el("div", "acoes-editar");
      const ok = semSom(botao("Salvar", "primario"));
      ok.type = "submit";
      acoes.append(
        botaoCancelar(() => {
          editando = null;
          edicaoPrints = null;
          render(true);
        }),
        ok,
      );
      // guarda o que foi digitado (a tela redesenha ao mexer nos prints)
      f.oninput = () => ((ep.titulo = t.value), (ep.nota = n.value));
      // prints: os atuais (com × para tirar), os novos e o botão de adicionar
      const linha = el("div", "prints-linha");
      ep.manter.forEach((c, k) => {
        const x = capas.get(c);
        const pr = el("span", "print pendente");
        if (x) {
          const im = el("img");
          im.src = x.url;
          im.alt = "";
          pr.append(im);
        }
        const tirar = botao("×", "tirar-print", () => {
          ep.manter.splice(k, 1);
          render(true);
        });
        tirar.setAttribute("aria-label", "Tirar este print");
        pr.append(tirar);
        linha.append(pr);
      });
      ep.novos.forEach((blob, k) => {
        const pr = el("span", "print pendente novo");
        const im = el("img");
        im.src = URL.createObjectURL(blob);
        im.alt = "";
        const tirar = botao("×", "tirar-print", () => {
          ep.novos.splice(k, 1);
          render(true);
        });
        tirar.setAttribute("aria-label", "Tirar este print");
        pr.append(im, tirar);
        linha.append(pr);
      });
      if (ep.manter.length + ep.novos.length < MAX_PRINTS) {
        const lbl = el("label", "botao-print");
        const arq = el("input");
        arq.type = "file";
        arq.accept = "image/png,image/jpeg,image/webp";
        arq.multiple = true;
        arq.onchange = () => adicionarPrintsEdicao([...arq.files]);
        lbl.append(el("span", null, ep.manter.length + ep.novos.length ? "+ Prints" : "📷 Prints (opcional)"), arq);
        linha.append(lbl);
      }
      f.append(t, n, linha, acoes);
      f.onsubmit = (e) => {
        e.preventDefault();
        salvarEdicao(s.id, f);
      };
      li.append(f);
      ul.append(li);
      setTimeout(() => t.isConnected && document.activeElement !== n && t.focus(), 0);
      return;
    }
    const t = el("div");
    if (s.prints && s.prints.length) t.append(miniaturas(s.prints));
    t.append(el("b", null, s.titulo));
    if (s.nota) t.append(el("span", "hint", s.nota));
    li.append(t);
    if (editavel) {
      const lapis = botao("✏️", "icone-x icone-lapis", () => abrirEdicaoSugestao(s));
      lapis.setAttribute("aria-label", "Editar " + s.titulo);
      lapis.title = "Editar";
      // remover toca o som de cancelar (e não o de confirmar)
      const x = semSom(botao("×", "icone-x", () => (som("cancelar"), apagarSugestao(s.id))));
      x.setAttribute("aria-label", "Remover " + s.titulo);
      x.title = "Remover";
      li.append(lapis, x);
    }
    ul.append(li);
  });
  return ul;
}

// ----- Revelação -----
// Cada par em duas partes com suspense: primeiro quem a pessoa tirou, depois o jogo.
// etapa: "pessoa" (quem tirou ainda escondido), "jogo" (pessoa aberta, jogo escondido), "tudo"
let etapa = "tudo";

function misterio(texto) {
  const box = el("span", "pessoa misterio");
  box.append(el("span", "av", "?"), el("b", null, texto));
  return box;
}

function cartaoPar(p, grande, fase = "tudo") {
  const c = el("article", "par" + (grande ? " grande" : ""));
  const quem = el("div", "par-pessoas");
  const tirou = fase === "pessoa" ? misterio("???") : pessoa(p.tirou);
  if (grande && fase === "jogo" && etapaNova) tirou.classList.add("aparece");
  quem.append(pessoa(p.quem), el("span", "seta", "tirou"), tirou);
  c.append(quem);
  if (fase !== "tudo") {
    const j = el("div", "par-jogo escondido");
    j.append(el("div", "caixa-presente pequena", "🎁"), el("h3", "jogo-nome", "Jogo escondido"));
    c.append(j);
  } else if (p.jogo) {
    const j = el("div", "par-jogo" + (grande && etapaNova ? " aparece" : ""));
    j.append(imgCapa(p.capa, p.jogo, grande ? "grande" : "pequena"), el("h3", "jogo-nome", p.jogo));
    if (/(^|[^0-9])3([^0-9]|$)|\bIII\b/i.test(p.jogo)) j.append(el("p", "hint tres", "Pelo menos alguém lançou o 3."));
    if (grande && p.jogo_previo) j.append(el("p", "hint troca-era", `🔁 Trocou antes da revelação (era ${p.jogo_previo})`));
    if (grande) j.append(extrasDoJogo(p));
    c.append(j);
  } else {
    c.append(el("p", "hint", "Não escolheu um jogo a tempo."));
  }
  return c;
}

let rufando = false;
let etapaNova = false; // anima só o que acabou de abrir
const ESPERA_REVELAR = 8400; // ms: tempo do suspense (acompanha o tambor.mp3)

function suspense(depois) {
  if (rufando) return;
  rufando = true;
  etapaNova = false;
  som("tambor");
  const palco = document.querySelector(".palco");
  if (palco) palco.classList.add("rufando");
  // espera o som do tambor (baú do Zelda, ~8,4 s)
  setTimeout(() => {
    rufando = false;
    depois();
    etapaNova = true;
    som("revelar");
    render(true);
    etapaNova = false;
  }, ESPERA_REVELAR);
}

// Próximo par: mostra "Fulano tirou ???" e espera o botão para revelar
function proximoPar() {
  if (rufando) return;
  revelados++;
  etapa = "pessoa";
  render(true);
}

function revelarPessoa() {
  suspense(() => {
    etapa = "jogo";
    confete(25);
  });
}

function revelarJogo() {
  suspense(() => {
    etapa = "tudo";
    confete(60);
  });
}

function viewRevelacao() {
  const app = $("#app");
  if (!edicao || edicao.fase !== "encerrado") {
    app.append(cabecalho("Revelação", "A revelação aparece aqui quando o admin encerrar."));
    return;
  }
  if (!session) {
    app.append(cabecalho("Revelação", "Entre com o Discord para ver o resultado."));
    return;
  }
  app.append(
    cabecalho(
      "Revelação",
      "Um par de cada vez, seguindo a corrente: primeiro quem a pessoa tirou, depois o jogo. Ótimo para fazer em call.",
    ),
  );

  const total = pares.length;
  revelados = Math.min(revelados, total);
  if (revelados === 0) etapa = "tudo";
  const prontos = etapa === "tudo" ? revelados : revelados - 1;
  const palco = el("section", "palco" + (rufando ? " rufando" : ""));
  if (revelados === 0) {
    palco.append(
      el("div", "caixa-presente", "🎁"),
      el("p", "palco-vazio", `${total} presentes esperando para serem abertos.`),
    );
  } else {
    const atual = cartaoPar(pares[revelados - 1], true, etapa);
    if (etapa === "pessoa") atual.classList.add("entrando");
    palco.append(atual);
  }
  const acoes = el("div", "acoes centro");
  if (etapa === "pessoa") {
    acoes.append(semSom(botao("Revelar quem tirou", "primario", revelarPessoa)));
  } else if (etapa === "jogo") {
    acoes.append(semSom(botao("Revelar o jogo", "primario", revelarJogo)));
  } else if (revelados < total) {
    acoes.append(
      botao("Mostrar tudo", "ghost", () => {
        revelados = total;
        etapa = "tudo";
        render(true);
      }),
      botao(revelados ? "Próximo par" : "Começar a revelação", "primario", proximoPar),
    );
  } else {
    acoes.append(
      botao("Recomeçar", "ghost", () => {
        revelados = 0;
        etapa = "tudo";
        render(true);
      }),
      linkAba("progresso", "Ver o progresso de todo mundo →", "botao-link"),
    );
  }
  if (rufando) acoes.querySelectorAll("button").forEach((b) => (b.disabled = true));
  palco.append(el("p", "hint", `${prontos} de ${total}`), acoes);
  app.append(palco);

  if (revelados > 1) {
    const sec = el("section", "secao");
    sec.append(el("h2", null, "Já revelados"));
    const g = el("div", "grade-pares");
    pares.slice(0, revelados - 1).forEach((p) => g.append(cartaoPar(p, false)));
    sec.append(g);
    app.append(sec);
  }
}

// ----- Progresso -----
function cartaoProgresso(p, meu) {
  const c = el("article", "cartao quadro-item " + p.status + (meu ? " meu" : ""));
  c.append(imgCapa(p.capa, p.jogo, meu ? "media" : "pequena"));
  const t = el("div", "quadro-txt");
  if (meu) t.append(el("p", "eyebrow", "Seu desafio"));
  else t.append(pessoa(p.tirou));
  t.append(
    el("h3", "jogo-nome", p.jogo),
    el("p", "hint", p.escolheu_sozinho ? "escolhido por quem recebeu (troca)" : "escolhido por " + perfil(p.quem).nick),
  );
  if (p.jogo_previo) t.append(el("p", "hint troca-era", `🔁 Trocou antes da revelação (era ${p.jogo_previo})`));
  if (p.jogo_antigo) t.append(el("p", "hint troca-era", `🔁 Trocado: era ${p.jogo_antigo}`));
  if (meu) t.append(extrasDoJogo(p));
  if (meu && !edicaoAcabou(edicao)) t.append(seletorStatus(p.status));
  else t.append(el("span", "pill " + p.status, rotuloStatus(p.status)));
  const selos = el("div", "selos");
  if (p.status === "zerado" && p === primeiroAZerar()) selos.append(el("span", "selo ouro", "🥇 Primeiro a zerar"));
  if (
    p.status === "zerado" &&
    p.status_em &&
    edicao.encerrado_em &&
    new Date(p.status_em) - new Date(edicao.encerrado_em) < 86_400_000
  )
    selos.append(el("span", "selo", "⚡ Speedrunner"));
  if (selos.childElementCount) t.append(selos);
  c.append(t);
  return c;
}

function primeiroAZerar() {
  return pares
    .filter((p) => p.status === "zerado" && p.status_em)
    .sort((a, b) => new Date(a.status_em) - new Date(b.status_em))[0];
}

function viewProgresso() {
  const app = $("#app");
  if (!edicao || edicao.fase !== "encerrado" || !session) {
    app.append(cabecalho("Progresso", "O progresso aparece depois da revelação."));
    return;
  }
  const dias = Math.ceil((fimDoPrazo() - Date.now()) / 86_400_000);
  app.append(
    cabecalho(
      "Progresso",
      dias > 0
        ? `Faltam ${dias} dia${dias === 1 ? "" : "s"} para ${dataBR(edicao.prazo)}.`
        : `O prazo acabou em ${dataBR(edicao.prazo)}.`,
    ),
  );

  if (ultimoDia()) app.append(faixaUltimoDia());
  const com = pares.filter((p) => p.jogo);
  const meu = com.find((p) => p.tirou === meuId());
  if (meu) {
    const sec = el("section", "secao seu-jogo");
    sec.append(cartaoProgresso(meu, true));
    app.append(sec);
  }

  const n = (...ss) => com.filter((p) => ss.includes(p.status)).length;
  const resumo = el("div", "resumo");
  [
    ["zerado", n("zerado"), "zeraram"],
    ["jogando", n("jogando"), "jogando"],
    ...(prazoPassou()
      ? [["desistiu", n("nao_comecou", "desistiu"), "não zeraram"]]
      : [["nao_comecou", n("nao_comecou"), "não começaram"], ["desistiu", n("desistiu"), "desistiram"]]),
  ].forEach(([k, v, t]) => {
    const b = el("div", "resumo-item " + k);
    b.append(el("b", null, String(v)), el("span", null, t));
    resumo.append(b);
  });
  app.append(resumo);

  const acoes = el("div", "acoes centro");
  const bRel = botao("Baixar relatório (imagem)", "primario", () => baixarRelatorio(bRel));
  acoes.append(bRel);
  app.append(acoes);

  const trocando = pares.filter((p) => !p.jogo && p.troca_status === "aprovada");
  if (trocando.length) {
    const sec = el("section", "secao");
    sec.append(el("h2", null, "🔁 Esperando o jogo novo"));
    const ul = el("ul", "lista-troca");
    trocando.forEach((p) => {
      const li = el("li");
      li.append(pessoa(p.tirou), el("span", "hint", `trocou ${p.jogo_antigo} (${MOTIVOS_TROCA[p.troca_motivo]})`));
      ul.append(li);
    });
    sec.append(ul);
    app.append(sec);
  }

  const ordem = { zerado: 0, atrasado: 1, jogando: 2, nao_comecou: 3, desistiu: 4 };
  const outros = com.filter((p) => p !== meu).sort((a, b) => ordem[a.status] - ordem[b.status]);
  if (outros.length) {
    const sec = el("section", "secao");
    sec.append(el("h2", null, meu ? "Os outros participantes" : "Participantes"));
    const g = el("div", "grade-quadro");
    outros.forEach((p) => g.append(cartaoProgresso(p, false)));
    sec.append(g);
    app.append(sec);
  }
}

// ----- Resultados (todas as edições já reveladas) -----

async function carregarResultado(ano) {
  if (resultados.has(ano)) return;
  resultados.set(ano, null); // carregando
  const { data, error } = await buscarPares(ano);
  const lista = error ? [] : data || [];
  const faltam = [...new Set(lista.flatMap((x) => [x.quem, x.tirou]))].filter((id) => !perfis[id]);
  if (faltam.length) {
    const r = await sb.from("perfis").select("id,nick,avatar").in("id", faltam);
    (r.data || []).forEach((x) => (perfis[x.id] = x));
  }
  await carregarImagensPares(lista);
  resultados.set(ano, lista);
  if (rotaAtual() === "resultados") render(true);
}

const ROTULO_ADMIN = {
  zerado: "Zerou",
  atrasado: "Zerou depois do prazo",
  jogando: "Jogando",
  desistiu: "Desistiu",
  nao_comecou: "Não começou",
};

async function statusAdmin(ed, par, status) {
  if (par.status === status) return;
  const ok1 = await pergunta(
    `Mudar o status de ${perfil(par.tirou).nick}?`,
    `${par.jogo}: de "${ROTULO_ADMIN[par.status] || par.status}" para "${ROTULO_ADMIN[status] || status}". O bot pode avisar no Discord.`,
    { ok: "Mudar", perigo: status === "desistiu", icone: "🛠️" },
  );
  if (!ok1) return;
  const antes = par.status;
  par.status = status;
  render(true);
  const ok = await chamar("ao_admin_status", { p_ano: ed.ano, p_recebeu: par.tirou, p_status: status }, "Status ajustado.");
  if (!ok) {
    par.status = antes;
    render(true);
  }
}

function cartaoResultadoPar(p, ed) {
  const st = p.jogo ? p.status : "nao_comecou";
  const c = el("article", "res-item");
  const pes = el("div", "res-pessoa " + corDoStatus(st, ed));
  pes.append(avatar(p.tirou, "res-av"), el("b", "res-nick", perfil(p.tirou).nick));
  pes.append(
    el("span", "res-status", p.jogo ? rotuloStatusDe(st, ed) : p.troca_status === "aprovada" ? "🔁 Trocando" : "Sem jogo"),
  );
  if (!souAdmin && p.jogo && p.tirou === meuId() && !edicaoAcabou(ed) && !(edicao && edicao.ano === ed.ano)) {
    const g = seletorStatus(st, (k) => mudarStatusDe(ed, p, k));
    g.classList.add("res-admin");
    pes.append(g);
  }
  if (souAdmin && p.jogo) {
    const g = el("div", "segmentado res-admin");
    g.setAttribute("role", "group");
    g.setAttribute("aria-label", "Ajustar status de " + perfil(p.tirou).nick);
    [
      ["zerado", "Zerou"],
      ["atrasado", "Depois"],
      ["jogando", "Jogando"],
      ["desistiu", "Desistiu"],
      ["nao_comecou", "—"],
    ].forEach(([k, t]) => {
      const b = botao(t, k === st ? "on " + k : k, () => statusAdmin(ed, p, k));
      b.title = k === "nao_comecou" ? "Não zerou / não começou" : k === "atrasado" ? "Zerou depois do prazo" : t;
      b.setAttribute("aria-pressed", String(k === st));
      g.append(b);
    });
    pes.append(g);
  }
  const capa = el("div", "res-capa");
  capa.append(imgCapa(p.capa, p.jogo || "Sem jogo"));
  if (p.jogo) capa.append(el("span", "res-por", perfil(p.quem).nick));
  capa.title = p.jogo || "Sem jogo";
  c.append(pes, capa);
  return c;
}

// Edições da aba: a atual (se ainda não revelou) aparece como "em andamento"
function edicoesDaAba() {
  const lista = [...edicoesReveladas];
  // edições antigas (antes do site); prazo: fim do ano seguinte
  [...new Set(historico.map((h) => h.ano))].forEach((ano) => {
    if (!lista.some((e) => e.ano === ano)) lista.push({ ano, prazo: `${ano + 1}-12-31`, historico: true });
  });
  if (edicao && edicao.fase !== "encerrado" && !lista.some((e) => e.ano === edicao.ano))
    lista.unshift({ ...edicao, andamento: true });
  return lista.sort((a, b) => b.ano - a.ano);
}

// ----- Edições antigas (tabela ao_historico): todos veem, só o admin edita -----
async function salvarHist(h, campos) {
  const antes = { ...h };
  Object.assign(h, campos);
  render(true);
  const { data, error } = await sb
    .from("ao_historico")
    .update(campos)
    .eq("ano", h.ano)
    .eq("ordem", h.ordem)
    .select("ano");
  if (error || !data || !data.length) {
    Object.assign(h, antes);
    render(true);
    toast("Não deu para salvar.", true);
    return false;
  }
  toast("Salvo.");
  if (!("status" in campos)) som("salvar");
  return true;
}

function cartaoHistorico(h, ed) {
  const c = el("article", "res-item hist");
  const pes = el("div", "res-pessoa " + corDoStatus(h.status, ed));
  const av = el("img", "av res-av");
  av.src = h.avatar;
  av.alt = "";
  av.loading = "lazy";
  av.onerror = () => av.replaceWith(el("span", "av res-av", h.nome[0].toUpperCase()));
  pes.append(av, el("b", "res-nick", h.nome));
  if (h.usuario) pes.append(el("small", "res-user", h.usuario));
  pes.append(el("span", "res-status", rotuloStatusDe(h.status, ed)));

  const chave = `${h.ano}-${h.ordem}`;
  if (souAdmin && editandoHist === chave) {
    const f = el("form", "form-editar res-form");
    f.noValidate = true;
    const j = el("input");
    j.name = "jogo";
    j.maxLength = 120;
    j.value = h.jogo;
    j.setAttribute("aria-label", "Jogo");
    const e2 = el("input");
    e2.name = "escolheu";
    e2.maxLength = 40;
    e2.value = h.escolheu;
    e2.placeholder = "Quem escolheu";
    e2.setAttribute("aria-label", "Quem escolheu");
    const acoes = el("div", "acoes-editar");
    const ok = semSom(botao("Salvar", "primario"));
    ok.type = "submit";
    acoes.append(botaoCancelar(() => ((editandoHist = null), render(true))), ok);
    f.append(j, e2, acoes);
    f.onsubmit = async (ev) => {
      ev.preventDefault();
      const jogo = j.value.trim().replace(/\s+/g, " ");
      if (!jogo) return j.focus();
      editandoHist = null;
      await salvarHist(h, { jogo, escolheu: e2.value.trim().replace(/\s+/g, " ") });
    };
    pes.append(f);
  } else if (souAdmin) {
    const g = el("div", "segmentado res-admin");
    g.setAttribute("role", "group");
    g.setAttribute("aria-label", "Ajustar status de " + h.nome);
    [
      ["zerado", "Zerou"],
      ["atrasado", "Depois"],
      ["jogando", "Jogando"],
      ["desistiu", "Desistiu"],
      ["nao_comecou", "—"],
    ].forEach(([k, t]) => {
      const b = botao(t, k === h.status ? "on " + k : k, async () => {
        if (k === h.status) return;
        const ok = await pergunta(
          `Mudar o status de ${h.nome}?`,
          `${h.jogo || "Sem jogo"}: de "${ROTULO_ADMIN[h.status] || h.status}" para "${ROTULO_ADMIN[k] || k}".`,
          { ok: "Mudar", perigo: k === "desistiu", icone: "🛠️" },
        );
        if (ok) salvarHist(h, { status: k });
      });
      b.title = k === "nao_comecou" ? "Não zerou / não começou" : k === "atrasado" ? "Zerou depois do prazo" : t;
      b.setAttribute("aria-pressed", String(k === h.status));
      g.append(b);
    });
    const lapis = botao("✏️", "res-lapis", () => ((editandoHist = chave), render(true)));
    lapis.title = "Editar jogo e quem escolheu";
    lapis.setAttribute("aria-label", "Editar " + h.nome);
    g.append(lapis);
    pes.append(g);
  }

  const capa = el("div", "res-capa");
  const box = el("div", "capa");
  if (h.capa) {
    const i = el("img");
    i.src = h.capa;
    i.alt = "Capa de " + h.jogo;
    i.loading = "lazy";
    i.onerror = () => i.remove();
    box.append(i);
  } else box.append(el("span", "capa-vazia", h.jogo.slice(0, 2)));
  capa.append(box);
  capa.append(el("span", "res-por", h.escolheu || "?"));
  capa.title = h.jogo + (h.escolheu ? " · escolhido por " + h.escolheu : "");
  c.append(pes, capa);
  return c;
}

function painelHistorico(ed) {
  const painel = el("section", "res-painel");
  const g = el("div", "res-grade");
  historico.filter((h) => h.ano === ed.ano).forEach((h) => g.append(cartaoHistorico(h, ed)));
  painel.append(g, el("h2", "res-titulo", `Resultados Amigo Oculto DiEx ${ed.ano}`));
  const leg = el("div", "res-legenda");
  legendaDe(ed).forEach(([k, t]) => {
    const i = el("span", "res-leg " + k);
    i.append(el("i"), document.createTextNode(t));
    leg.append(i);
  });
  painel.append(leg, el("p", "res-fase sub", "Edição de antes do site, montada a partir dos prints."));
  const lista = historico.filter((h) => h.ano === ed.ano);
  const acoes = el("div", "acoes centro res-acoes");
  const b = botao("Baixar como imagem", "primario", () => baixarRelatorio(b, ed, lista));
  acoes.append(b);
  if (souAdmin) acoes.append(botaoPostar(ed, lista));
  const box = el("div");
  box.append(painel, acoes);
  return box;
}

// Edição em andamento: só o que já é público (inscritos, fase e contagem), nada do sorteio
function painelAndamento(ed) {
  const painel = el("section", "res-painel");
  const fase = {
    inscricao: inscricaoAberta() ? "Inscrições abertas" : "Inscrições encerradas · aguardando o sorteio",
    sorteado: "Sorteio feito · escolhendo os jogos",
  }[ed.fase];
  painel.append(el("p", "res-fase", "⏳ " + fase));
  if (ed.fase === "sorteado") painel.append(barraContagem());
  const g = el("div", "res-grade");
  participantes.forEach((p) => {
    const c = el("article", "res-item espera");
    const pes = el("div", "res-pessoa espera");
    pes.append(
      avatar(p.user_id, "res-av"),
      el("b", "res-nick", perfil(p.user_id).nick),
      el("span", "res-status", ed.fase === "inscricao" ? "Inscrito" : "Aguardando revelação"),
    );
    const capa = el("div", "res-capa");
    capa.append(el("div", "capa res-segredo", "🎁"));
    c.append(pes, capa);
    g.append(c);
  });
  if (!participantes.length) g.append(el("p", "hint", "Ninguém se inscreveu ainda."));
  painel.append(g, el("h2", "res-titulo", `Amigo Oculto DiEx ${ed.ano}`), el("p", "res-fase sub", "Em andamento · o resultado aparece aqui na revelação"));
  return painel;
}

function viewResultados() {
  const app = $("#app");
  const eds = edicoesDaAba();
  if (!eds.length) {
    app.append(cabecalho("Resultados", "Os resultados aparecem aqui depois que cada edição é revelada."));
    return;
  }
  if (!eds.some((e) => e.ano === anoResultado)) anoResultado = eds[0].ano;
  const ed = eds.find((e) => e.ano === anoResultado);

  const h = el("section", "hero");
  h.append(el("h1", null, "Resultados"), el("p", "sub", souAdmin
    ? "Edições já reveladas. Como admin, você ajusta o status de cada um."
    : "Todas as edições: a atual em andamento e as já reveladas, com como cada um terminou."));
  app.append(h);

  if (eds.length > 1 || ed.andamento) {
    const anos = el("div", "res-anos");
    // botões do mais antigo para o mais novo (a edição aberta por padrão continua sendo a mais nova)
    [...eds].reverse().forEach((e) => {
      const b = botao(e.andamento ? `${e.ano} · em andamento` : String(e.ano), e.ano === anoResultado ? "ativa" : "", () => {
        anoResultado = e.ano;
        render(true);
      });
      b.setAttribute("aria-pressed", String(e.ano === anoResultado));
      anos.append(b);
    });
    app.append(anos);
  }

  if (ed.andamento) {
    app.append(painelAndamento(ed));
    return;
  }
  if (ed.historico) {
    app.append(painelHistorico(ed));
    return;
  }
  if (!session) {
    app.append(el("p", "cartao hint centro", "Entre com o Discord para ver os resultados."));
    return;
  }
  const lista = resultados.get(ed.ano);
  if (lista === undefined) carregarResultado(ed.ano);
  if (!lista) {
    app.append(el("p", "hint carregando", "Carregando…"));
    return;
  }

  const painel = el("section", "res-painel");
  const g = el("div", "res-grade");
  [...lista].sort((a, b) => a.ordem - b.ordem).forEach((p) => g.append(cartaoResultadoPar(p, ed)));
  painel.append(g, el("h2", "res-titulo", `Resultados Amigo Oculto DiEx ${ed.ano}`));
  const leg = el("div", "res-legenda");
  legendaDe(ed).forEach(([k, t]) => {
    const i = el("span", "res-leg " + k);
    i.append(el("i"), document.createTextNode(t));
    leg.append(i);
  });
  painel.append(leg);
  app.append(painel);

  const acoes = el("div", "acoes centro");
  const b = botao("Baixar como imagem", "primario", () => baixarRelatorio(b, ed, lista));
  acoes.append(b);
  if (souAdmin) {
    acoes.append(botaoPostar(ed, lista));
    publicarCapas(ed.ano, lista);
  }
  app.append(acoes);
}

// ----- Admin -----
async function salvarDatas(f) {
  const r = await chamar(
    "ao_definir_datas",
    {
      p_ano: edicao.ano,
      // depois da revelação só o prazo aparece; as outras datas ficam como estavam
      p_inscricao_ate: f.inscricao_ate ? doCampoData(f.inscricao_ate.value) : edicao.inscricao_ate,
      p_sorteio_em: f.sorteio_em ? doCampoData(f.sorteio_em.value) : edicao.sorteio_em,
      p_escolha_ate: f.escolha_ate ? doCampoData(f.escolha_ate.value) : edicao.escolha_ate,
      p_prazo: f.prazo.value || null,
    },
    "Datas salvas.",
  );
  if (r) {
    som("salvar");
    carregar();
  }
}

function campo(rotulo, nome, tipo, valor, dica) {
  const l = el("label", "campo");
  const i = el("input");
  i.name = nome;
  i.type = tipo;
  i.value = valor || "";
  l.append(el("span", null, rotulo), i);
  if (dica) l.append(el("small", "hint", dica));
  return l;
}

function cartaoDatas() {
  const c = el("section", "cartao");
  // edição revelada: só o prazo para zerar ainda importa
  if (edicao.fase === "encerrado") {
    c.append(el("h2", null, "Prazo para zerar"), el("p", "hint", "As outras datas já passaram. A próxima edição começa com datas novas."));
    const f = el("form", "grade-datas");
    f.noValidate = true;
    f.append(campo("Zerar até", "prazo", "date", edicao.prazo, "Obrigatório"));
    const acoes = el("div", "acoes");
    const ok = semSom(botao("Salvar prazo", "primario"));
    ok.type = "submit";
    acoes.append(ok);
    f.append(acoes);
    f.onsubmit = (e) => {
      e.preventDefault();
      salvarDatas(f);
    };
    c.append(f);
    return c;
  }
  c.append(
    el("h2", null, "Datas"),
    el("p", "hint", "Horário de Brasília. Campo vazio = sem prazo, e a data não aparece para a galera. Inscrição e escolha fecham sozinhas no horário."),
  );
  const f = el("form", "grade-datas");
  f.noValidate = true;
  f.append(
    campo("Inscrições até", "inscricao_ate", "datetime-local", paraCampoData(edicao.inscricao_ate),
      edicao.inscricao_ate ? (passou(edicao.inscricao_ate) ? "Encerradas" : "Abertas até " + textoData(edicao.inscricao_ate)) : "Sem prazo"),
    campo("Sorteio", "sorteio_em", "datetime-local", paraCampoData(edicao.sorteio_em),
      edicao.sorteio_em ? "Só aviso: quem sorteia é você" : "Sem data"),
    campo("Escolha do jogo até", "escolha_ate", "datetime-local", paraCampoData(edicao.escolha_ate),
      edicao.escolha_ate ? (passou(edicao.escolha_ate) ? "Encerrada" : "Aberta até " + textoData(edicao.escolha_ate)) : "Sem prazo"),
    campo("Zerar até", "prazo", "date", edicao.prazo, "Obrigatório"),
  );
  const acoes = el("div", "acoes");
  const ok = semSom(botao("Salvar datas", "primario"));
  ok.type = "submit";
  acoes.append(ok);
  f.append(acoes);
  f.onsubmit = (e) => {
    e.preventDefault();
    salvarDatas(f);
  };
  c.append(f);
  return c;
}

// Pedidos de troca de jogo (depois da revelação tudo já é público)
function painelTrocas() {
  const box = el("div", "pedidos-entrada");
  const pedidas = pares.filter((p) => p.troca_status === "pedida");
  box.append(el("h3", "mini", `Pedidos de troca de jogo (${pedidas.length})`));
  if (!pedidas.length) {
    box.append(el("p", "hint", `Ninguém pediu. Quem recebeu pode pedir até ${textoData(new Date(prazoTroca()).toISOString())}.`));
    return box;
  }
  const ul = el("ul", "lista-admin");
  pedidas.forEach((p) => {
    const li = el("li", "pedido-troca");
    const txt = el("div");
    txt.append(
      pessoa(p.tirou),
      el("p", null, `${p.jogo} (de ${perfil(p.quem).nick}): ${MOTIVOS_TROCA[p.troca_motivo]}`),
    );
    if (p.troca_texto) txt.append(el("p", "hint", `“${p.troca_texto}”`));
    const bts = el("span", "pedido-botoes");
    bts.append(
      botao("Aprovar", "primario", async () => {
        const ok = await pergunta(
          "Aprovar a troca?",
          `${perfil(p.quem).nick} vai ter ${DIAS_TROCA} dias para escolher outro jogo para ${perfil(p.tirou).nick}. Se não escolher, ${perfil(p.tirou).nick} escolhe sozinho.`,
          { ok: "Aprovar", icone: "🔁" },
        );
        if (ok && (await chamar("ao_decidir_troca", { p_ano: edicao.ano, p_tirou: p.tirou, p_aprovar: true }, "Troca aprovada.")))
          carregar();
      }),
      botaoCancelar(async () => {
        if (await chamar("ao_decidir_troca", { p_ano: edicao.ano, p_tirou: p.tirou, p_aprovar: false }, "Troca recusada."))
          carregar();
      }, "Recusar", "ghost perigo"),
    );
    li.append(txt, bts);
    ul.append(li);
  });
  box.append(ul);
  return box;
}

// Pedidos de quem chegou depois do sorteio
function painelPedidos() {
  const box = el("div", "pedidos-entrada");
  box.append(el("h3", "mini", `Pedidos para entrar atrasado (${pedidosEntrada.length})`));
  if (!pedidosEntrada.length) {
    box.append(el("p", "hint", "Ninguém pediu. Quem chegar atrasado pede pela página inicial."));
    return box;
  }
  const ul = el("ul", "lista-admin");
  pedidosEntrada.forEach((p) => {
    const li = el("li");
    li.append(pessoa(p.user_id));
    const bts = el("span", "pedido-botoes");
    li.append(bts);
    bts.append(
      botao("Encaixar", "primario", () => encaixar(p.user_id)),
      botaoCancelar(async () => {
        if (await chamar("ao_recusar_pedido", { p_ano: edicao.ano, p_user: p.user_id }, "Pedido recusado.")) carregar();
      }, "Recusar", "ghost perigo"),
    );
    ul.append(li);
  });
  box.append(
    ul,
    el(
      "p",
      "hint",
      "Encaixar sorteia uma pessoa que ainda não escolheu o jogo: ela passa a ter tirado quem entrou, e quem entrou fica com quem era dela. Ninguém perde um jogo já escolhido, e nem você fica sabendo quem foi.",
    ),
  );
  return box;
}

async function encaixar(id) {
  const nick = perfil(id).nick;
  const ok = await pergunta(
    `Encaixar ${nick}?`,
    "Uma pessoa sorteada entre quem ainda não escolheu o jogo vai ter o amigo oculto trocado (ela vê o aviso no site). Não dá para desfazer.",
    { ok: "Encaixar", icone: "🧩" },
  );
  if (!ok) return;
  if (await chamar("ao_encaixar", { p_ano: edicao.ano, p_user: id }, `${nick} entrou na corrente! 🧩`)) {
    som("confirmar");
    carregar();
  }
}

// Bot do Discord: ligar/desligar e anunciar a edição (edição nova fica em silêncio até anunciar)
let botEstado; // undefined = não carregou; null = setup antigo
let botAno = null;
async function carregarBotEstado() {
  botAno = edicao.ano;
  const { data, error } = await sb.rpc("ao_bot_estado", { p_ano: edicao.ano });
  botEstado = error ? null : data;
  if (rotaAtual() === "admin") render(true);
}
function cartaoBot() {
  const c = el("section", "cartao bot-cartao");
  if (botEstado === undefined || botAno !== edicao.ano) {
    if (botEstado !== "carregando") {
      botEstado = "carregando";
      carregarBotEstado();
    }
    c.append(el("p", "hint", "Carregando o bot…"));
    return c;
  }
  if (botEstado === "carregando") {
    c.append(el("p", "hint", "Carregando o bot…"));
    return c;
  }
  if (!botEstado) return el("span");
  const { ligado, anunciada } = botEstado;
  const topo = el("div", "bot-topo");
  topo.append(
    el("h2", null, "Bot do Discord"),
    el("span", "pill " + (ligado ? "zerado" : "desistiu"), ligado ? "Ligado" : "Desligado"),
  );
  c.append(
    topo,
    el(
      "p",
      "hint",
      (ligado ? "Avisos indo para o canal. " : "Nenhum aviso vai para o Discord enquanto estiver desligado. ") +
        (anunciada
          ? `A edição ${edicao.ano} já foi anunciada: o bot avisa tudo dela.`
          : `A edição ${edicao.ano} ainda não foi anunciada: o bot fica quieto sobre ela (bom para testar).`),
    ),
  );
  const a = el("div", "acoes");
  a.append(
    botao(ligado ? "Desligar bot" : "Ligar bot", ligado ? "ghost perigo" : "primario", async () => {
      const ok = await pergunta(
        ligado ? "Desligar o bot?" : "Ligar o bot?",
        ligado
          ? "Nenhum aviso vai para o Discord até você ligar de novo. O que acontecer enquanto isso não é mandado depois."
          : "Os avisos voltam a ir para o canal a partir de agora.",
        { ok: ligado ? "Desligar" : "Ligar", perigo: ligado, icone: "🤖" },
      );
      if (ok && (await chamar("ao_ligar_bot", { p_ligado: !ligado }, ligado ? "Bot desligado." : "Bot ligado.")))
        carregarBotEstado();
    }),
  );
  if (!anunciada)
    a.append(
      botao(`📣 Anunciar a edição ${edicao.ano}`, "primario", async () => {
        const ok = await pergunta(
          `Anunciar a edição ${edicao.ano}?`,
          "Posta \"Inscrições abertas\" com o cronograma no Discord. Daí em diante o bot avisa inscrições, sorteio e prazos desta edição. Só dá para anunciar uma vez.",
          { ok: "Anunciar", icone: "📣" },
        );
        if (ok && (await chamar("ao_anunciar_edicao", { p_ano: edicao.ano }, "Edição anunciada no Discord! 📣")))
          carregarBotEstado();
      }),
    );
  c.append(a);
  return c;
}

function viewAdmin() {
  const app = $("#app");
  if (!souAdmin) {
    app.append(cabecalho("Admin", "Só o admin vê esta página."));
    return;
  }
  // cabeçalho curto: as ações ficam logo no topo
  const h = el("div", "admin-topo");
  h.append(el("h1", null, "Painel do admin"), el("p", "hint", "Mesmo aqui, o banco não mostra quem tirou quem nem os jogos."));
  const onlineBox = el("div", "online-box");
  app.append(h, onlineBox);
  acompanharOnline(onlineBox);
  if (edicao) app.append(cartaoBot());

  if (!colunasNovas)
    app.append(
      el("p", "notice err", "Rode o setup.sql de novo no Supabase para liberar as novidades (datas, prints, atualização ao vivo)."),
    );

  if (edicao) {
    const c = el("section", "cartao destaque presente");
    const topo = el("div", "admin-edicao");
    const t = el("div");
    t.append(el("p", "eyebrow", `Edição ${edicao.ano}`), el("h2", null, FASES.find(([f]) => f === edicao.fase)[1]));
    topo.append(t);
    c.append(topo);

    if (edicao.fase === "inscricao") {
      const acoes = el("div", "acoes");
      const b = botao("Fazer o sorteio", "primario", sortear);
      b.disabled = participantes.length < 3;
      acoes.append(b);
      c.append(acoes);
      if (participantes.length < 3) c.append(el("p", "hint", "Precisa de pelo menos 3 pessoas."));
      const ul = el("ul", "lista-admin");
      participantes.forEach((p) => {
        const li = el("li");
        li.append(pessoa(p.user_id));
        if (p.user_id !== meuId())
          li.append(botao("Remover", "ghost perigo", () => removerParticipante(p.user_id)));
        ul.append(li);
      });
      c.append(el("h3", "mini", `Inscritos (${participantes.length})`), ul);
      c.append(
        el("p", "hint", "Regras: ninguém tira a si mesmo, sem par fechado (A tira B e B tira A) e o sorteio evita repetir os pares do ano anterior."),
      );
    }

    if (edicao.fase === "sorteado") {
      const acoes = el("div", "acoes");
      acoes.append(botao("Encerrar e revelar", "primario", encerrar));
      if (contagem && contagem.escolheram === 0)
        acoes.append(botao("Desfazer sorteio", "ghost perigo", desfazerSorteio));
      c.append(acoes, barraContagem());
      c.append(botaoPendentes(), painelPedidos(), painelTrocasPrevias());
    }

    if (edicao.fase === "encerrado") {
      const acoes = el("div", "acoes");
      const bRel = botao("Baixar relatório (imagem)", "primario", () => baixarRelatorio(bRel));
      acoes.append(
        botao("📣 Postar resultado no Discord", "primario", async () => {
          const ok = await pergunta(
            "Postar o resultado no Discord?",
            "Manda a lista de quem recebeu qual jogo. Faça isso depois de terminar a revelação na call. Os avisos de status (começou, zerou) só começam depois disso.",
            { ok: "Postar", icone: "📣" },
          );
          if (ok) await chamar("ao_postar_resultado", { p_ano: edicao.ano }, "Resultado postado no Discord! 🎉");
        }),
        bRel,
        botaoPostar(edicao, pares),
      );
      publicarCapas(edicao.ano, pares);
      c.append(acoes, el("p", "hint", "Edição encerrada. Para começar outra, use \"Abrir nova edição\" abaixo."));
      if (nivelTroca()) c.append(painelTrocas());
    }
    app.append(c);
    if (edicao.fase !== "encerrado" || colunasNovas) app.append(cartaoDatas());
  }

  if (!edicao || edicao.fase === "encerrado") {
    const c = el("section", "cartao");
    c.append(el("h2", null, "Abrir nova edição"));
    const f = el("form", "form-linha");
    const ano = new Date().getFullYear();
    const iAno = edicao ? Math.max(ano, edicao.ano + 1) : ano;
    const lAno = campo("Ano", "ano", "number", String(iAno));
    const lPrazo = campo("Zerar até", "prazo", "date", `${iAno + 1}-12-31`);
    lAno.querySelector("input").oninput = (e) =>
      (lPrazo.querySelector("input").value = `${Number(e.target.value) + 1}-12-31`);
    const b = botao("Abrir inscrições", "primario");
    b.type = "submit";
    f.append(lAno, lPrazo, b);
    f.onsubmit = (e) => {
      e.preventDefault();
      criarEdicao(f);
    };
    c.append(f, el("p", "hint", "As outras datas você define depois, no cartão Datas."));
    app.append(c);
  }
}

// ---------------------------------------------------------------------
//  Quem está online (tabela "online", só o admin lê) — igual ao Awards
// ---------------------------------------------------------------------
const ONLINE_INTERVALO = 30_000; // cada pessoa avisa a cada 30 s
const ONLINE_JANELA = 75_000; // some da lista 75 s depois do último aviso
const NOMES_PAGINA = { "": "Início", sugestoes: "Sugestões", revelacao: "Revelação", progresso: "Progresso", resultados: "Resultados", admin: "Admin" };
let paginaAtual = "Início";
let onlineDesligado = false; // tabela ainda não existe: para de tentar
let timerOnline;

async function avisarOnline() {
  clearTimeout(timerOnline);
  if (!sb || !session || onlineDesligado) return;
  if (!document.hidden) {
    const { error } = await sb
      .from("online")
      .upsert({ user_id: meuId(), pagina: paginaAtual }, { onConflict: "user_id" });
    if (error && /online|relation|schema cache/i.test(error.message || "")) {
      onlineDesligado = true;
      return;
    }
  }
  timerOnline = setTimeout(avisarOnline, ONLINE_INTERVALO);
}

// Na tela de Admin: atualiza a lista a cada 10 s enquanto ela estiver aberta
function acompanharOnline(box) {
  const tick = async () => {
    if (!box.isConnected) return;
    const desde = new Date(Date.now() - ONLINE_JANELA).toISOString();
    const { data, error } = await sb
      .from("online")
      .select("user_id,pagina,visto_em")
      .gte("visto_em", desde)
      .order("visto_em", { ascending: false });
    const lista = error ? null : data || [];
    // busca nick e foto de quem ainda não está guardado
    const faltam = (lista || []).map((r) => r.user_id).filter((id) => !perfis[id]);
    if (faltam.length) {
      const r = await sb.from("perfis").select("id,nick,avatar").in("id", faltam);
      (r.data || []).forEach((x) => (perfis[x.id] = x));
    }
    if (!box.isConnected) return;
    desenharOnline(box, lista);
    setTimeout(tick, 10_000);
  };
  desenharOnline(box, []);
  setTimeout(tick, 0);
}

function desenharOnline(box, lista) {
  box.replaceChildren();
  const cab = el("div", "online-cab");
  cab.append(el("span", "online-ponto"), el("b", null, "Online agora"), el("span", "hint", lista ? String(lista.length) : "—"));
  box.append(cab);
  if (!lista) {
    box.append(el("span", "hint", "Rode o setup.sql de novo no Supabase para ver quem está no site."));
    return;
  }
  if (!lista.length) {
    box.append(el("span", "hint", "Ninguém logado no site agora."));
    return;
  }
  const fila = el("div", "online-lista");
  for (const r of lista) {
    const item = el("div", "online-item");
    const av = avatar(r.user_id);
    av.classList.add("on");
    const tx = el("div");
    tx.append(el("b", null, perfil(r.user_id).nick), el("small", null, r.pagina || ""));
    item.append(av, tx);
    item.title = `${perfil(r.user_id).nick} · ${r.pagina}`;
    fila.append(item);
  }
  box.append(fila);
}

// ---------------------------------------------------------------------
//  Versão nova publicada? (para ninguém precisar dar Ctrl+F5)
//  Lê o versao.json sem cache. Se mudou: com a aba em segundo plano,
//  recarrega sozinho; com a pessoa usando, mostra um aviso com botão.
// ---------------------------------------------------------------------
let versaoNova = null;
async function conferirAtualizacao() {
  if (versaoNova) return;
  try {
    const r = await fetch(`versao.json?t=${Date.now()}`, { cache: "no-store" });
    if (!r.ok) return;
    const { versao } = await r.json();
    if (!versao || versao === VERSAO) return;
    versaoNova = String(versao).replace(/[^0-9a-z]/gi, "");
    if (document.hidden) return atualizarAgora();
    mostrarAvisoVersao();
  } catch {}
}
function atualizarAgora() {
  // o ?v= novo faz o navegador buscar a página nova, sem usar a guardada
  location.replace(`${location.pathname}?v=${versaoNova}${location.hash}`);
}
function mostrarAvisoVersao() {
  if ($("#aviso-versao")) return;
  const a = el("div", "aviso-versao");
  a.id = "aviso-versao";
  a.setAttribute("role", "status");
  a.append(el("span", null, "✨ Saiu uma versão nova do site."), botao("Atualizar", "primario", atualizarAgora));
  document.body.append(a);
}

// ---------------------------------------------------------------------
//  Render
// ---------------------------------------------------------------------
const VIEWS = {
  "": viewInicio,
  sugestoes: viewSugestoes,
  revelacao: viewRevelacao,
  progresso: viewProgresso,
  resultados: viewResultados,
  admin: viewAdmin,
};

// Se a pessoa está digitando, a atualização ao vivo espera ela sair do campo
let renderPendente = false;
function digitando() {
  const a = document.activeElement;
  return a && $("#app").contains(a) && /^(INPUT|TEXTAREA)$/.test(a.tagName) && a.value !== "";
}

function render(forcar = false) {
  renderConta();
  renderRodape();
  if (!forcar && carregou && digitando()) {
    renderPendente = true;
    return;
  }
  renderPendente = false;
  const rota = VIEWS[rotaAtual()] ? rotaAtual() : "";
  renderAbas(rota);
  if (NOMES_PAGINA[rota] !== paginaAtual) {
    paginaAtual = NOMES_PAGINA[rota];
    avisarOnline();
  }
  const app = $("#app");
  const y = window.scrollY; // mantém a posição ao redesenhar
  app.replaceChildren();
  if (!carregou) {
    app.append(el("p", "hint carregando", "Carregando…"));
    return;
  }
  VIEWS[rota]();
  window.scrollTo(0, y);
}

document.addEventListener("focusout", () =>
  setTimeout(() => renderPendente && !digitando() && render(), 50),
);

window.addEventListener("hashchange", () => {
  render(true);
  window.scrollTo(0, 0);
});

// ---------------------------------------------------------------------
//  Início
// ---------------------------------------------------------------------
(async function iniciar() {
  // "confirmar" na maioria dos cliques. Ficam de fora: botões com som próprio
  // (marcados com data-sem-som), o seletor de status e o ícone (easter egg).
  document.addEventListener("click", (e) => {
    const alvo = e.target.closest && e.target.closest("button, a[href], label.botao-print");
    if (!alvo || alvo.disabled) return;
    if (alvo.closest("[data-sem-som], .segmentado, .marca")) return;
    som("confirmar");
  });

  // hover: só com mouse de verdade, uma vez por elemento, sem metralhar
  if (matchMedia("(hover: hover) and (pointer: fine)").matches) {
    let ultimo = null,
      quando = 0;
    document.addEventListener("mouseover", (e) => {
      const alvo = e.target.closest && e.target.closest("button, a[href], label.botao-print, .print");
      if (!alvo || alvo === ultimo || alvo.disabled) return;
      ultimo = alvo;
      const agora = Date.now();
      if (agora - quando < 70) return;
      quando = agora;
      som("hover");
    });
    document.addEventListener("mouseout", (e) => {
      if (ultimo && !ultimo.contains(e.relatedTarget)) ultimo = null;
    });
  }

  // trilha surpresa: com a aba aberta e visível, ~1 chance em 45 por minuto
  // (em média uma vez a cada 45 min), nunca durante a revelação
  let interagiu = false;
  document.addEventListener("pointerdown", () => (interagiu = true), { once: true });
  setInterval(() => {
    if (!interagiu || document.hidden || rufando) return;
    const ost = audios.ost;
    if (ost && !ost.paused) return; // já está tocando
    if (Math.random() < 1 / 45) som("ost");
  }, 60_000);

  $("#jogo-nome").addEventListener("input", validarEscolha);
  $("#jogo-ciente").addEventListener("change", validarEscolha);
  $("#jogo-capa").addEventListener("change", quandoEscolherArquivo);
  $("#jogo-cancelar").onclick = () => $("#janela-jogo").close();
  // Toda janela que fecha sem confirmar (Cancelar, ×, Esc, clique fora) toca o som de cancelar
  ["#janela-pergunta", "#janela-jogo", "#janela-foto"].forEach((id) =>
    $(id).addEventListener("close", (e) => {
      const d = e.currentTarget;
      if (d.dataset.confirmado) delete d.dataset.confirmado;
      else som("cancelar");
    }),
  );
  $("#jogo-confirmar").onclick = confirmarJogo;
  $("#form-jogo").addEventListener("submit", (e) => e.preventDefault());
  // rodapé: link do evento e "copiar" o Discord
  const evUrl = CFG && CFG.linkEvento;
  if (evUrl && /^https:\/\/(discord\.gg|discord\.com)\//.test(evUrl)) {
    $("#link-evento-rodape").href = evUrl;
    $("#link-evento-rodape").hidden = false;
  }
  $("#copiar-discord").onclick = async () => {
    try {
      await navigator.clipboard.writeText($("#nome-discord").textContent.trim());
      toast("Nick copiado! Agora é só procurar no Discord.");
    } catch {
      toast("Não deu para copiar. O nick é ArthasEx.", true);
    }
  };
  $("#foto-fechar").onclick = () => $("#janela-foto").close();
  $("#janela-foto").addEventListener("click", (e) => e.target.id === "janela-foto" && $("#janela-foto").close());

  render();

  const parar = () => window.fimCarregamento && window.fimCarregamento();
  if (!window.supabase) {
    parar();
    aviso("Não deu para carregar a biblioteca do Supabase. Verifique sua conexão.", true);
    return;
  }
  if (
    !CFG ||
    !CFG.supabaseUrl ||
    !CFG.supabaseAnonKey ||
    CFG.supabaseUrl.includes("SEU-PROJETO") ||
    CFG.supabaseAnonKey.includes("COLE")
  ) {
    parar();
    aviso("Preencha supabaseUrl e supabaseAnonKey no arquivo js/config.js.", true);
    return;
  }

  sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey);
  const { data } = await sb.auth.getSession();
  session = data.session;
  // perfil, admin e dados ao mesmo tempo (mais rápido que um depois do outro)
  await Promise.all([session ? salvarPerfil() : null, verificarAdmin(), carregar()]);
  render(true); // redesenha com a resposta do "é admin?", que pode chegar depois dos dados
  avisarOnline();
  document.addEventListener("visibilitychange", () => !document.hidden && avisarOnline());

  sb.auth.onAuthStateChange(async (evento, s) => {
    // saiu (por aqui, em outra aba ou porque a sessão expirou): recarrega do zero
    if (!s && session && !saindo) {
      saindo = true;
      session = null;
      recarregarDoZero();
      return;
    }
    const mudou = (s && s.user.id) !== meuId();
    session = s;
    if (!mudou) return;
    capas.clear();
    await Promise.all([s ? salvarPerfil() : null, verificarAdmin()]);
    await carregar();
    render(true);
    avisarOnline();
  });

  // 1) tempo real: mudou a edição (fase, alguém escolheu, status) ou alguém entrou/saiu
  sb.channel("amigo-oculto")
    .on("postgres_changes", { event: "*", schema: "public", table: "ao_edicoes" }, agendarRecarga)
    .on("postgres_changes", { event: "*", schema: "public", table: "ao_participantes" }, agendarRecarga)
    .subscribe();

  // versão nova do site: confere agora, a cada 5 min e ao voltar para a aba
  conferirAtualizacao();
  setInterval(conferirAtualizacao, 5 * 60_000);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) pararOst();
    if (document.hidden && versaoNova) atualizarAgora();
    else if (!document.hidden) conferirAtualizacao();
  });

  // 2) conferência leve a cada 20 s (só com a aba visível)
  setInterval(conferirVersao, 20_000);
  // 3) ao voltar para a aba
  document.addEventListener("visibilitychange", () => !document.hidden && conferirVersao());
  window.addEventListener("focus", conferirVersao);
})();
