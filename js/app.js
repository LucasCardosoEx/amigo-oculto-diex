// =====================================================================
//  Amigo Oculto de Jogos DiEx — lógica do site
//  Todas as regras de verdade ficam no banco (setup.sql). Aqui é só a tela:
//  mesmo que alguém mexa neste arquivo pelo navegador, o banco recusa.
// =====================================================================
"use strict";

const CFG = window.AO_CONFIG;
const $ = (s) => document.querySelector(s);
const BUCKET = "ao-capas";

let sb = null;
let session = null;
let perfis = {}; // id -> { id, nick, avatar }
let edicao = null; // { ano, fase, prazo, ... } (a mais recente)
let participantes = []; // linhas de ao_participantes
let pares = []; // antes de encerrar: só a sua linha; depois: todas
let sugestoes = []; // antes de encerrar: só as suas; depois: todas
let contagem = null; // { participantes, escolheram }
let souAdmin = false;
let carregou = false;
let ocupado = false;
const capas = new Map(); // caminho -> { url, expira }
let revelados = 0; // passo da revelação (só nesta aba)

// ---------------------------------------------------------------------
//  Utilidades de tela (tudo com textContent: nada do usuário vira HTML)
// ---------------------------------------------------------------------
function el(tag, classe, texto) {
  const e = document.createElement(tag);
  if (classe) e.className = classe;
  if (texto != null) e.textContent = texto;
  return e;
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

function dataBR(iso) {
  const [a, m, d] = iso.split("-");
  return `${d}/${m}/${a}`;
}

const STATUS = {
  nao_comecou: "Não comecei",
  jogando: "Jogando",
  zerado: "Zerado",
};

const FASES = [
  ["inscricao", "Inscrição"],
  ["sorteado", "Sorteio e escolha"],
  ["encerrado", "Revelação"],
];

// ---------------------------------------------------------------------
//  Capas: pasta privada, lidas com links assinados que expiram em 1 hora
// ---------------------------------------------------------------------
async function carregarCapas(caminhos) {
  const agora = Date.now();
  const faltam = [...new Set(caminhos.filter(Boolean))].filter((c) => {
    const x = capas.get(c);
    return !x || x.expira < agora + 60_000;
  });
  if (!faltam.length) return;
  const { data, error } = await sb.storage
    .from(BUCKET)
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
  const ctx = c.getContext("2d");
  const w = fonte.width,
    h = fonte.height;
  const s = Math.max(W / w, H / h);
  ctx.drawImage(fonte, (W - w * s) / 2, (H - h * s) / 2, w * s, h * s);
  if (fonte.close) fonte.close();

  const gerar = (tipo, q) => new Promise((ok) => c.toBlob(ok, tipo, q));
  let blob = await gerar("image/webp", 0.85);
  if (!blob || blob.type !== "image/webp") blob = await gerar("image/jpeg", 0.85);
  if (blob && blob.size > 900_000) blob = await gerar(blob.type, 0.7);
  if (!blob) throw new Error("Não deu para processar a imagem.");
  return blob;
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
  // o banco do Awards troca nick e foto pelos dados reais do Discord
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

async function carregar() {
  const e = await sb
    .from("ao_edicoes")
    .select("ano,fase,prazo,sorteado_em,encerrado_em")
    .order("ano", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (e.error) {
    aviso(
      "Não deu para carregar o amigo oculto. Confira se o setup.sql foi rodado no Supabase.",
      true,
    );
    console.error(e.error);
    carregou = true;
    return render();
  }
  aviso("");
  edicao = e.data;
  participantes = [];
  pares = [];
  sugestoes = [];
  contagem = null;

  if (edicao) {
    const ano = edicao.ano;
    const pedidos = [
      sb
        .from("ao_participantes")
        .select("user_id,plataformas,gosta,evita,inscrito_em")
        .eq("ano", ano)
        .order("inscrito_em"),
    ];
    if (session) {
      pedidos.push(
        sb
          .from("ao_pares")
          .select("quem,tirou,ordem,jogo,capa,escolhido_em,status,status_em")
          .eq("ano", ano)
          .order("ordem"),
        sb
          .from("ao_sugestoes")
          .select("id,autor,para,titulo,nota,criado_em")
          .eq("ano", ano)
          .order("criado_em"),
        sb.rpc("ao_contagem", { p_ano: ano }),
      );
    }
    const [p, pr, sg, ct] = await Promise.all(pedidos);
    if (p.error) console.error(p.error);
    participantes = p.data || [];
    if (pr) pares = pr.data || [];
    if (sg) sugestoes = sg.data || [];
    if (ct && !ct.error) contagem = ct.data;

    // nicks e fotos só de quem aparece na edição
    const ids = new Set(participantes.map((x) => x.user_id));
    pares.forEach((x) => (ids.add(x.quem), ids.add(x.tirou)));
    if (meuId()) ids.delete(meuId());
    const faltam = [...ids].filter((id) => !perfis[id]);
    if (faltam.length) {
      const r = await sb
        .from("perfis")
        .select("id,nick,avatar")
        .in("id", faltam);
      (r.data || []).forEach((x) => (perfis[x.id] = x));
    }
    if (session) await carregarCapas(pares.map((x) => x.capa));
  }
  carregou = true;
  render();
}

let recarga;
function agendarRecarga() {
  clearTimeout(recarga);
  recarga = setTimeout(carregar, 500);
}

async function atualizarContagem() {
  if (!session || !edicao || edicao.fase !== "sorteado" || document.hidden)
    return;
  const { data, error } = await sb.rpc("ao_contagem", { p_ano: edicao.ano });
  if (error || !data) return;
  const mudou =
    !contagem ||
    data.escolheram !== contagem.escolheram ||
    data.participantes !== contagem.participantes;
  contagem = data;
  if (mudou) render();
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
  const r = await chamar(
    "ao_salvar_inscricao",
    {
      p_ano: edicao.ano,
      p_plataformas: form.plataformas.value,
      p_gosta: form.gosta.value,
      p_evita: form.evita.value,
    },
    participo() ? "Perfil salvo." : "Você está dentro! 🎁",
  );
  if (r) carregar();
}

async function sair() {
  if (!confirm("Sair desta edição? Suas listas de sugestões também são apagadas."))
    return;
  if (await chamar("ao_sair", { p_ano: edicao.ano }, "Você saiu da edição."))
    carregar();
}

async function sugerir(para, form) {
  const titulo = form.titulo.value.trim();
  if (!titulo) return form.titulo.focus();
  const id = await chamar(
    "ao_sugerir",
    {
      p_ano: edicao.ano,
      p_para: para,
      p_titulo: titulo,
      p_nota: form.nota.value,
    },
    null,
  );
  if (!id) return;
  sugestoes.push({
    id,
    autor: meuId(),
    para,
    titulo: titulo.replace(/\s+/g, " "),
    nota: form.nota.value.trim().replace(/\s+/g, " "),
    criado_em: new Date().toISOString(),
  });
  form.reset();
  render();
  const campo = document.querySelector(`[data-para="${para}"] input[name=titulo]`);
  if (campo) campo.focus();
}

async function apagarSugestao(id) {
  if (await chamar("ao_apagar_sugestao", { p_id: id }, null)) {
    sugestoes = sugestoes.filter((s) => s.id !== id);
    render();
  }
}

async function mudarStatus(status) {
  if (
    await chamar(
      "ao_mudar_status",
      { p_ano: edicao.ano, p_status: status },
      status === "zerado" ? "Zerou! 🏆" : "Status atualizado.",
    )
  )
    carregar();
}

// ----- Escolha do jogo (janela) -----
let capaPronta = null; // Blob já processado

function abrirEscolha(tirou) {
  const d = $("#janela-jogo");
  $("#form-jogo").reset();
  capaPronta = null;
  $("#janela-para").textContent = "Para " + perfil(tirou).nick;
  mostrarPreview(null);
  validarEscolha();
  d.showModal();
  $("#jogo-nome").focus();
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
    capaPronta &&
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
  if (!nome || !capaPronta || ocupado) return;
  const botaoOk = $("#jogo-confirmar");
  botaoOk.textContent = "Enviando…";
  botaoOk.disabled = true;

  const ext = capaPronta.type === "image/webp" ? "webp" : "jpg";
  const caminho = `${edicao.ano}/${meuId()}/${crypto.randomUUID()}.${ext}`;
  const envio = await sb.storage.from(BUCKET).upload(caminho, capaPronta, {
    contentType: capaPronta.type,
    cacheControl: "31536000",
    upsert: false,
  });

  let ok = false;
  if (envio.error) {
    console.error(envio.error);
    toast("Não deu para enviar a capa. Tente de novo.", true);
  } else {
    ok = await chamar(
      "ao_escolher_jogo",
      { p_ano: edicao.ano, p_jogo: nome, p_capa: caminho },
      "Jogo confirmado! Agora é segredo até a revelação 🤫",
    );
    // se o banco recusou, não deixa a imagem perdida na pasta
    if (!ok) await sb.storage.from(BUCKET).remove([caminho]);
  }

  botaoOk.textContent = "Confirmar jogo";
  validarEscolha();
  if (ok) {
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
  if (!confirm(`Remover ${perfil(id).nick} desta edição?`)) return;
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
  if (
    !confirm(
      `Fazer o sorteio com ${participantes.length} pessoas? As inscrições fecham.`,
    )
  )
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
  if (!confirm("Desfazer o sorteio e reabrir as inscrições?")) return;
  if (
    await chamar(
      "ao_desfazer_sorteio",
      { p_ano: edicao.ano },
      "Sorteio desfeito. Inscrições reabertas.",
    )
  )
    carregar();
}

async function encerrar() {
  const faltam = contagem
    ? contagem.participantes - contagem.escolheram
    : 0;
  const pergunta = faltam
    ? `Ainda faltam ${faltam} pessoa(s) escolherem. Encerrar mesmo assim? Quem não escolheu fica sem jogo.`
    : "Encerrar e revelar o resultado para todo mundo?";
  if (!confirm(pergunta)) return;
  if (
    await chamar(
      "ao_encerrar",
      { p_ano: edicao.ano, p_forcar: faltam > 0 },
      "Encerrado! O resultado saiu. 🎉",
    )
  ) {
    location.hash = "#/revelacao";
    carregar();
  }
}

// ---------------------------------------------------------------------
//  Topo e abas
// ---------------------------------------------------------------------
function renderConta() {
  const box = $("#conta");
  box.replaceChildren();
  if (!sb) return;
  if (session) {
    box.append(
      avatar(meuId()),
      el("span", "conta-nick", perfil(meuId()).nick),
      botao("Sair", "ghost", () => sb.auth.signOut()),
    );
  } else {
    box.append(botao("Entrar com Discord", "discord", entrar));
  }
}

function rotaAtual() {
  return (location.hash.replace(/^#\/?/, "") || "").split("?")[0];
}

function renderAbas(rota) {
  const nav = $("#abas");
  nav.replaceChildren();
  const abas = [["", "Início"]];
  if (edicao && session && participo()) abas.push(["sugestoes", "Sugestões"]);
  if (edicao && edicao.fase === "encerrado") {
    abas.push(["revelacao", "Revelação"], ["quadro", "Quadro"]);
    if (session && !participo()) abas.push(["sugestoes", "Sugestões"]);
  }
  if (souAdmin) abas.push(["admin", "Admin"]);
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

function cartaoPerfil(p, extra) {
  const c = el("article", "cartao participante");
  const topo = el("div", "participante-topo");
  topo.append(avatar(p.user_id, "grande"), el("h3", null, perfil(p.user_id).nick));
  if (p.user_id === meuId()) topo.append(el("span", "pill", "você"));
  c.append(topo);
  const dl = el("dl", "gostos");
  [
    ["Joga em", p.plataformas],
    ["Curte", p.gosta],
    ["Evita", p.evita],
  ].forEach(([k, v]) => {
    if (!v) return;
    dl.append(el("dt", null, k), el("dd", null, v));
  });
  if (dl.childElementCount) c.append(dl);
  else c.append(el("p", "hint", "Ainda não preencheu o perfil."));
  if (extra) c.append(extra);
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

  const prazo = dataBR(edicao.prazo);
  const subs = {
    inscricao: `Inscrições abertas. Depois do sorteio, cada um escolhe um jogo para quem tirou, e o desafio é zerar até ${prazo}.`,
    sorteado: `O sorteio já saiu. Escolha o jogo de quem você tirou: tudo fica em segredo até a revelação. Prazo para zerar: ${prazo}.`,
    encerrado: `O resultado saiu! Agora é zerar o seu jogo até ${prazo}.`,
  };
  app.append(cabecalho("Amigo Oculto de Jogos", subs[edicao.fase]), linhaFases());

  if (!session) {
    const c = el("section", "cartao centro");
    c.append(
      el("p", null, "Entre com o Discord para participar."),
      botao("Entrar com Discord", "discord", entrar),
    );
    app.append(c);
  }

  if (edicao.fase === "inscricao") {
    if (session) app.append(formInscricao());
  } else if (edicao.fase === "sorteado") {
    if (session && participo()) app.append(cartaoSorteio());
    else if (session)
      app.append(el("p", "cartao hint", "Você não entrou nesta edição. Fica para a próxima!"));
    app.append(barraContagem());
  } else {
    app.append(cartaoResultado());
  }

  // Quem está participando
  const sec = el("section", "secao");
  sec.append(
    el("h2", null, `Participantes (${participantes.length})`),
  );
  if (!participantes.length) {
    sec.append(el("p", "hint", "Ninguém entrou ainda. Seja o primeiro!"));
  } else {
    const grade = el("div", "grade-participantes");
    participantes.forEach((p) => grade.append(cartaoPerfil(p)));
    sec.append(grade);
  }
  app.append(sec);
}

function formInscricao() {
  const meu = participantes.find((p) => p.user_id === meuId());
  const c = el("section", "cartao destaque");
  c.append(
    el("h2", null, meu ? "Seu perfil" : "Quero participar"),
    el(
      "p",
      "hint",
      "Tudo opcional e livre. Ajuda quem te tirar a acertar no jogo.",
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
    i.value = meu ? meu[nome] : "";
    if (grande) i.rows = 2;
    l.append(el("span", null, rotulo), i);
    f.append(l);
  });
  const acoes = el("div", "acoes");
  const ok = botao(meu ? "Salvar perfil" : "Participar", "primario");
  ok.type = "submit";
  acoes.append(ok);
  if (meu) acoes.append(botao("Sair da edição", "ghost perigo", sair));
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
  const c = el("section", "cartao destaque sorteio");
  if (!meu) {
    c.append(el("p", "hint", "Carregando o seu sorteio…"));
    return c;
  }
  const alvo = participantes.find((p) => p.user_id === meu.tirou) || {
    user_id: meu.tirou,
  };

  const topo = el("div", "tirou");
  topo.append(avatar(meu.tirou, "enorme"));
  const txt = el("div");
  txt.append(el("p", "eyebrow", "Você tirou"), el("h2", "tirou-nome", perfil(meu.tirou).nick));
  topo.append(txt);
  c.append(topo);

  const corpo = el("div", "sorteio-corpo");
  const esq = el("div");
  esq.append(el("h3", "mini", "O que essa pessoa disse"));
  const dl = el("dl", "gostos");
  [
    ["Joga em", alvo.plataformas],
    ["Curte", alvo.gosta],
    ["Evita", alvo.evita],
  ].forEach(([k, v]) => v && dl.append(el("dt", null, k), el("dd", null, v)));
  esq.append(dl.childElementCount ? dl : el("p", "hint", "Não preencheu o perfil."));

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
  if (meu.jogo) {
    dir.append(
      imgCapa(meu.capa, meu.jogo, "media"),
      el("p", "eyebrow", "Seu jogo escolhido"),
      el("h3", "jogo-nome", meu.jogo),
      el("p", "hint", "Confirmado e travado. Ninguém vê até a revelação."),
    );
  } else {
    dir.append(
      el("div", "capa media vazia-escolha", "?"),
      el("p", null, "Quando decidir, escolha o jogo e suba a capa."),
      botao("Escolher o jogo", "primario", () => abrirEscolha(meu.tirou)),
    );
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
  c.append(barra, el("p", "hint", "Sem nomes: ninguém sabe quem falta."));
  return c;
}

function cartaoResultado() {
  const c = el("section", "cartao destaque centro");
  const recebido = session && pares.find((p) => p.tirou === meuId());
  c.append(el("h2", null, "O resultado saiu! 🎉"));
  if (recebido && recebido.jogo) {
    const box = el("div", "recebido");
    box.append(imgCapa(recebido.capa, recebido.jogo, "media"));
    const t = el("div");
    t.append(
      el("p", "eyebrow", "Seu desafio"),
      el("h3", "jogo-nome", recebido.jogo),
      el("p", "hint", `Escolhido por ${perfil(recebido.quem).nick}`),
      seletorStatus(recebido.status),
    );
    box.append(t);
    c.append(box);
  } else if (recebido) {
    c.append(el("p", "hint", `${perfil(recebido.quem).nick} não escolheu um jogo a tempo.`));
  }
  const acoes = el("div", "acoes centro");
  acoes.append(
    linkAba("revelacao", "Ver a revelação", "botao-link primario"),
    linkAba("quadro", "Ver o quadro", "botao-link"),
  );
  c.append(acoes);
  return c;
}

function seletorStatus(atual) {
  const g = el("div", "segmentado");
  g.setAttribute("role", "group");
  g.setAttribute("aria-label", "Seu progresso");
  Object.entries(STATUS).forEach(([k, t]) => {
    const b = botao(t, k === atual ? "on " + k : k, () => k !== atual && mudarStatus(k));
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
    app.append(
      cabecalho("Sugestões", "As listas que cada um montou, agora liberadas para todo mundo."),
    );
    participantes.forEach((p) => {
      const para = sugestoes.filter((s) => s.para === p.user_id);
      const sec = el("section", "cartao");
      const h = el("div", "participante-topo");
      h.append(avatar(p.user_id, "grande"), el("h3", null, "Para " + perfil(p.user_id).nick));
      sec.append(h);
      if (!para.length) {
        sec.append(el("p", "hint", "Ninguém sugeriu nada."));
      } else {
        const porAutor = {};
        para.forEach((s) => (porAutor[s.autor] ||= []).push(s));
        Object.entries(porAutor).forEach(([autor, lista]) => {
          const bloco = el("div", "bloco-autor");
          bloco.append(pessoa(autor, "pequena"));
          bloco.append(listaSugestoes(lista, false));
          sec.append(bloco);
        });
      }
      app.append(sec);
    });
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
  // quem você tirou aparece primeiro (só você vê esta página)
  if (meu) outros.sort((a, b) => (b.user_id === meu.tirou) - (a.user_id === meu.tirou));

  const grade = el("div", "grade-listas");
  outros.forEach((p) => {
    const sec = el("section", "cartao lista");
    sec.dataset.para = p.user_id;
    const h = el("div", "participante-topo");
    h.append(avatar(p.user_id, "grande"), el("h3", null, perfil(p.user_id).nick));
    if (meu && meu.tirou === p.user_id) h.append(el("span", "pill ok", "quem você tirou"));
    sec.append(h);
    const dica = [p.plataformas, p.gosta].filter(Boolean).join(" · ");
    if (dica) sec.append(el("p", "hint", dica));
    if (p.evita) sec.append(el("p", "hint evita", "Evita: " + p.evita));

    const minhas = sugestoes.filter((s) => s.autor === meuId() && s.para === p.user_id);
    sec.append(listaSugestoes(minhas, true));

    const f = el("form", "form-sugestao");
    f.noValidate = true;
    const t = el("input");
    t.name = "titulo";
    t.maxLength = 120;
    t.placeholder = "Nome do jogo";
    t.setAttribute("aria-label", "Nome do jogo para " + perfil(p.user_id).nick);
    const n = el("input");
    n.name = "nota";
    n.maxLength = 300;
    n.placeholder = "Comentário (opcional)";
    n.setAttribute("aria-label", "Comentário");
    const b = botao("Adicionar", "primario");
    b.type = "submit";
    f.append(t, n, b);
    f.onsubmit = (e) => {
      e.preventDefault();
      sugerir(p.user_id, f);
    };
    sec.append(f);
    grade.append(sec);
  });
  app.append(grade);
}

function listaSugestoes(lista, editavel) {
  if (!lista.length) return el("p", "hint", "Lista vazia.");
  const ul = el("ul", "sugestoes");
  lista.forEach((s) => {
    const li = el("li");
    const t = el("div");
    t.append(el("b", null, s.titulo));
    if (s.nota) t.append(el("span", "hint", s.nota));
    li.append(t);
    if (editavel) {
      const x = botao("×", "icone-x", () => apagarSugestao(s.id));
      x.setAttribute("aria-label", "Remover " + s.titulo);
      li.append(x);
    }
    ul.append(li);
  });
  return ul;
}

// ----- Revelação -----
function cartaoPar(p, grande) {
  const c = el("article", "par" + (grande ? " grande" : ""));
  const quem = el("div", "par-pessoas");
  quem.append(pessoa(p.quem), el("span", "seta", "tirou"), pessoa(p.tirou));
  c.append(quem);
  if (p.jogo) {
    const j = el("div", "par-jogo");
    j.append(imgCapa(p.capa, p.jogo, grande ? "grande" : "pequena"), el("h3", "jogo-nome", p.jogo));
    c.append(j);
  } else {
    c.append(el("p", "hint", "Não escolheu um jogo a tempo."));
  }
  return c;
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
      "Um par de cada vez, seguindo a corrente: quem é revelado tirou o próximo. Ótimo para fazer em call.",
    ),
  );

  const total = pares.length;
  revelados = Math.min(revelados, total);
  const palco = el("section", "palco");
  if (revelados === 0) {
    palco.append(
      el("p", "palco-vazio", `${total} pares esperando para serem revelados.`),
    );
  } else {
    const atual = cartaoPar(pares[revelados - 1], true);
    atual.classList.add("entrando");
    palco.append(atual);
  }
  const acoes = el("div", "acoes centro");
  if (revelados < total) {
    acoes.append(
      botao(revelados ? "Revelar o próximo" : "Começar a revelação", "primario", () => {
        revelados++;
        render();
      }),
      botao("Mostrar tudo", "ghost", () => {
        revelados = total;
        render();
      }),
    );
  } else {
    acoes.append(
      botao("Recomeçar", "ghost", () => {
        revelados = 0;
        render();
      }),
      linkAba("quadro", "Ver o quadro de progresso →", "botao-link"),
    );
  }
  palco.append(el("p", "hint", `${revelados} de ${total}`), acoes);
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

// ----- Quadro de progresso -----
function viewQuadro() {
  const app = $("#app");
  if (!edicao || edicao.fase !== "encerrado" || !session) {
    app.append(cabecalho("Quadro", "O quadro aparece depois da revelação."));
    return;
  }
  const fim = fimDoPrazo();
  const dias = Math.ceil((fim - Date.now()) / 86_400_000);
  app.append(
    cabecalho(
      "Quadro de progresso",
      dias > 0
        ? `Faltam ${dias} dia${dias === 1 ? "" : "s"} para ${dataBR(edicao.prazo)}.`
        : `O prazo acabou em ${dataBR(edicao.prazo)}.`,
    ),
  );

  const com = pares.filter((p) => p.jogo);
  const n = (s) => com.filter((p) => p.status === s).length;
  const resumo = el("div", "resumo");
  [
    ["zerado", "zeraram"],
    ["jogando", "jogando"],
    ["nao_comecou", "não começaram"],
  ].forEach(([k, t]) => {
    const b = el("div", "resumo-item " + k);
    b.append(el("b", null, String(n(k))), el("span", null, t));
    resumo.append(b);
  });
  app.append(resumo);

  const ordem = { zerado: 0, jogando: 1, nao_comecou: 2 };
  const g = el("div", "grade-quadro");
  [...com]
    .sort((a, b) => ordem[a.status] - ordem[b.status])
    .forEach((p) => {
      const c = el("article", "cartao quadro-item " + p.status);
      c.append(imgCapa(p.capa, p.jogo, "pequena"));
      const t = el("div", "quadro-txt");
      t.append(
        pessoa(p.tirou),
        el("h3", "jogo-nome", p.jogo),
        el("p", "hint", "escolhido por " + perfil(p.quem).nick),
      );
      if (p.tirou === meuId()) t.append(seletorStatus(p.status));
      else t.append(el("span", "pill " + p.status, STATUS[p.status]));
      c.append(t);
      g.append(c);
    });
  app.append(g);
}

// ----- Admin -----
function viewAdmin() {
  const app = $("#app");
  if (!souAdmin) {
    app.append(cabecalho("Admin", "Só o admin vê esta página."));
    return;
  }
  app.append(
    cabecalho(
      "Painel do admin",
      "Você abre, sorteia e encerra. Mesmo aqui, o banco não mostra quem tirou quem nem os jogos.",
    ),
  );

  if (!edicao || edicao.fase === "encerrado") {
    const c = el("section", "cartao");
    c.append(el("h2", null, "Abrir nova edição"));
    const f = el("form", "form-linha");
    const ano = new Date().getFullYear();
    const lAno = el("label", "campo");
    const iAno = el("input");
    iAno.name = "ano";
    iAno.type = "number";
    iAno.min = "2020";
    iAno.max = "2100";
    iAno.value = edicao ? Math.max(ano, edicao.ano + 1) : ano;
    lAno.append(el("span", null, "Ano"), iAno);
    const lPrazo = el("label", "campo");
    const iPrazo = el("input");
    iPrazo.name = "prazo";
    iPrazo.type = "date";
    iPrazo.value = `${Number(iAno.value) + 1}-12-31`;
    iAno.oninput = () => (iPrazo.value = `${Number(iAno.value) + 1}-12-31`);
    lPrazo.append(el("span", null, "Prazo para zerar"), iPrazo);
    const b = botao("Abrir inscrições", "primario");
    b.type = "submit";
    f.append(lAno, lPrazo, b);
    f.onsubmit = (e) => {
      e.preventDefault();
      criarEdicao(f);
    };
    c.append(f);
    app.append(c);
    if (!edicao) return;
  }

  const c = el("section", "cartao");
  c.append(
    el("h2", null, `Edição ${edicao.ano}`),
    el("p", null, "Fase: " + FASES.find(([f]) => f === edicao.fase)[1]),
    el("p", "hint", "Prazo para zerar: " + dataBR(edicao.prazo)),
  );

  if (edicao.fase === "inscricao") {
    const ul = el("ul", "lista-admin");
    participantes.forEach((p) => {
      const li = el("li");
      li.append(pessoa(p.user_id));
      if (p.user_id !== meuId())
        li.append(botao("Remover", "ghost perigo", () => removerParticipante(p.user_id)));
      ul.append(li);
    });
    c.append(el("h3", "mini", `Inscritos (${participantes.length})`), ul);
    const b = botao("Fazer o sorteio", "primario", sortear);
    b.disabled = participantes.length < 3;
    c.append(b);
    if (participantes.length < 3)
      c.append(el("p", "hint", "Precisa de pelo menos 3 pessoas."));
    c.append(
      el(
        "p",
        "hint",
        "Regras: ninguém tira a si mesmo, sem par fechado (A tira B e B tira A) e o sorteio evita repetir os pares do ano anterior.",
      ),
    );
  }

  if (edicao.fase === "sorteado") {
    c.append(barraContagem());
    const acoes = el("div", "acoes");
    acoes.append(botao("Encerrar e revelar", "primario", encerrar));
    if (contagem && contagem.escolheram === 0)
      acoes.append(botao("Desfazer sorteio", "ghost perigo", desfazerSorteio));
    c.append(acoes);
  }

  if (edicao.fase === "encerrado") {
    c.append(el("p", "hint", "Edição encerrada. Para começar outra, use o formulário acima."));
  }
  app.append(c);
}

// ---------------------------------------------------------------------
//  Render
// ---------------------------------------------------------------------
const VIEWS = {
  "": viewInicio,
  sugestoes: viewSugestoes,
  revelacao: viewRevelacao,
  quadro: viewQuadro,
  admin: viewAdmin,
};

function render() {
  renderConta();
  const rota = VIEWS[rotaAtual()] ? rotaAtual() : "";
  renderAbas(rota);
  const app = $("#app");
  // mantém a posição da página ao redesenhar
  const y = window.scrollY;
  app.replaceChildren();
  if (!carregou) {
    app.append(el("p", "hint carregando", "Carregando…"));
    return;
  }
  VIEWS[rota]();
  window.scrollTo(0, y);
}

window.addEventListener("hashchange", () => {
  render();
  window.scrollTo(0, 0);
});

// ---------------------------------------------------------------------
//  Início
// ---------------------------------------------------------------------
(async function iniciar() {
  // janela do jogo
  $("#jogo-nome").addEventListener("input", validarEscolha);
  $("#jogo-ciente").addEventListener("change", validarEscolha);
  $("#jogo-capa").addEventListener("change", quandoEscolherArquivo);
  $("#jogo-cancelar").onclick = () => $("#janela-jogo").close();
  $("#jogo-confirmar").onclick = confirmarJogo;
  $("#form-jogo").addEventListener("submit", (e) => e.preventDefault());

  render();

  if (!window.supabase) {
    aviso("Não deu para carregar a biblioteca do Supabase. Verifique sua conexão.", true);
    return;
  }
  if (!CFG || !CFG.supabaseUrl || !CFG.supabaseAnonKey || CFG.supabaseUrl.includes("SEU-PROJETO") || CFG.supabaseAnonKey.includes("COLE")) {
    aviso("Preencha supabaseUrl e supabaseAnonKey no arquivo js/config.js.", true);
    return;
  }

  sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey);
  const { data } = await sb.auth.getSession();
  session = data.session;
  if (session) await salvarPerfil();
  await verificarAdmin();
  await carregar();

  sb.auth.onAuthStateChange(async (_evento, s) => {
    const mudou = (s && s.user.id) !== meuId();
    session = s;
    if (!mudou) return;
    capas.clear();
    if (s) await salvarPerfil();
    await verificarAdmin();
    carregar();
  });

  // Tempo real: muda a fase ou alguém entra/sai → recarrega
  sb.channel("amigo-oculto")
    .on("postgres_changes", { event: "*", schema: "public", table: "ao_edicoes" }, agendarRecarga)
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "ao_participantes" },
      agendarRecarga,
    )
    .subscribe();

  // "X de Y já escolheram": confere a cada minuto, só com a aba visível
  setInterval(atualizarContagem, 60_000);
  document.addEventListener("visibilitychange", atualizarContagem);
})();
