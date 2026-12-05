# Amigo Oculto de Jogos DiEx

Sorteio de amigo oculto de jogos: cada um tira alguém, escolhe um jogo (com capa) para essa pessoa zerar até o prazo, e tudo fica em segredo até o admin encerrar.

Usa um **projeto próprio no Supabase**, separado do DiEx Awards, com login pelo Discord.

## Colocar no ar (uns 20 minutos)

Faça na ordem. Você vai alternar entre o Supabase, o Discord e o GitHub.

### 1. Criar o projeto no Supabase
1. Em https://supabase.com/dashboard clique em **New project**. Nome: `amigo-oculto-diex`. Crie uma senha do banco forte (guarde, mas não vai usar no site). Região: **South America (São Paulo)**.
2. Quando terminar de criar, abra **Project Settings → API Keys** (ou **Data API**) e copie o **Project URL** e a chave **publishable** (ou **anon**).
   A chave **secret**/**service_role** nunca vai no site nem no GitHub.

### 2. Rodar o banco
No **SQL Editor → New query**, rode estes arquivos, cada um **inteiro**, nesta ordem:
1. `base.sql`: no final aparece `ok`.
2. `setup.sql`: no final aparece a conferência. Por enquanto, **admins = 0** (você vira admin no passo 7); `tabelas_com_rls = 4` e `pasta_de_capas_privada = 1`.

### 3. Ligar o Discord
Dá para usar o **mesmo app do Discord** do Awards.
1. No Supabase, abra **Authentication → Sign In / Providers → Discord**. Copie o **Callback URL** que aparece ali (algo como `https://SEU-PROJETO.supabase.co/auth/v1/callback`).
2. Em https://discord.com/developers/applications, abra o app do Awards → **OAuth2 → Redirects → Add Another**, cole o Callback URL do projeto novo e salve. Não apague o do Awards.
3. Ainda no OAuth2, copie o **Client ID**. Para o **Client Secret**, use o mesmo do Awards se você guardou. Se não, clique em **Reset Secret**, mas aí **cole o secret novo também no Supabase do Awards** (Authentication → Providers → Discord), senão o login do Awards para de funcionar.
4. De volta no Supabase, ative o **Discord**, cole o Client ID e o Client Secret e salve.
5. Em **Authentication → Sign In / Providers → Email**, **desligue** o login por e-mail, para ninguém criar conta falsa sem Discord.

### 4. Preencher o `config.js`
Em `js/config.js`, troque `supabaseUrl` e `supabaseAnonKey` pelos valores do passo 1.

### 5. Publicar no GitHub
1. No GitHub Desktop: **File → New repository**, nome `amigo-oculto-diex` (vira parte do endereço). Escolha onde a pasta fica no PC.
2. Copie para a **raiz** da pasta do repositório: `index.html`, `README.md`, `.gitattributes`, os três `.sql` e as pastas `css`, `js` e `img`. Não pode ficar `amigo-oculto-diex/amigo-oculto/index.html`.
3. Escreva uma mensagem tipo "primeira versão" e clique em **Commit to main**.
4. Clique em **Publish repository** e **desmarque "Keep this code private"** (o Pages gratuito só funciona em repositório público).
5. No site do GitHub, no repositório: **Settings → Pages → Source: Deploy from a branch → main → / (root) → Save**. Em 1 ou 2 minutos sai o endereço `https://lucascardosoex.github.io/amigo-oculto-diex/`.

### 6. Avisar o Supabase do endereço
No Supabase: **Authentication → URL Configuration**. Em **Site URL**, coloque o endereço do passo 5 e adicione o mesmo em **Redirect URLs**.

### 7. Virar admin
1. Abra o site e entre com o Discord. **Seja o primeiro a entrar**, antes de mandar o link para a galera.
2. No SQL Editor, rode o `admin.sql`. Deve aparecer uma linha com o seu ID. Ele só funciona enquanto existir uma conta só (a sua), então ninguém consegue usar ele para virar admin.
3. Recarregue o site: a aba **Admin** aparece.

Pronto, pode mandar o link.

### Atualizar depois
Mexa nos arquivos da pasta, depois **Commit** e **Push origin** no GitHub Desktop. O site atualiza em cerca de 1 minuto.

### Projeto pausado
No plano gratuito, o Supabase pausa o projeto depois de uma semana sem uso. Se o site parar de carregar, entre no painel do Supabase e clique em **Restore project**. Os dados não se perdem.

## Como usar

1. **Admin → Abrir inscrições** (ano e prazo para zerar, que já vem 31/12 do ano seguinte).
2. A galera entra com o Discord, clica em **Participar** e preenche o perfil (onde joga, o que curte, o que evita).
3. Cada um monta as **listas de sugestões** para os outros (só a própria pessoa vê, até a revelação).
4. **Admin → Fazer o sorteio** (mínimo 3 pessoas). Cada um vê "Você tirou…".
5. Cada um clica em **Escolher o jogo**, escreve o nome e sobe a capa (obrigatória). Depois de confirmar, trava.
6. O início mostra "X de Y já escolheram", sem dizer quem falta.
7. **Admin → Encerrar e revelar.** Abre a página de **Revelação** (um par de cada vez) e o **Quadro**, onde cada um marca "Não comecei / Jogando / Zerado".

**Alguém desistiu depois do sorteio?** Se ninguém escolheu jogo ainda, use **Desfazer sorteio**, remova a pessoa e sorteie de novo.

## Atualizar o banco

Quando uma versão nova do site chegar, rode o `setup.sql` **inteiro de novo** no SQL Editor. Ele só adiciona o que falta (colunas, funções, regras) e não apaga nenhum dado.

## Datas

No painel do admin, o cartão **Datas** tem: inscrições até, sorteio, escolha do jogo até e zerar até (horário de Brasília). Campo vazio = sem prazo, e a data não aparece para a galera (igual ao prazo do Awards). Inscrição e escolha fecham sozinhas no horário, pelo banco. A data do sorteio é só um aviso: quem sorteia é você.

## Sons

Ficam na pasta `songs/`. Para trocar, substitua o arquivo **mantendo o nome** (curtos ficam melhores, até uns 3 segundos):

| Arquivo | Quando toca |
|---|---|
| `sorteio.mp3` | Quando o sorteio sai (para todo mundo com o site aberto) e ao abrir o presente |
| `confirmar.mp3` | Ao entrar na edição e ao confirmar o jogo |
| `fase.mp3` | Quando a inscrição ou a escolha fecham pelo horário |
| `tambor.mp3` | Rufar antes de cada par da revelação (~1,5 s) |
| `resultado.mp3` | Quando o admin encerra e o resultado sai (para todo mundo com o site aberto) |
| `revelar.mp3` | Quando cada par aparece na revelação |
| `jogando.mp3` | Ao marcar "Jogando" |
| `zerou.mp3` | Ao marcar "Zerei" |
| `desistiu.mp3` | Ao marcar "Desisti" |

Os sons tocam num volume fixo e baixo (constante `VOLUME` no começo do `js/app.js`).

## Tela de carregamento

As imagens ficam em `img/carregando/` (1.webp, 2.webp…). Para trocar ou adicionar, coloque os arquivos lá e atualize a lista no começo de `js/carregando.js`. As frases engraçadas também ficam nesse arquivo.

## Relatório

Depois de encerrar, o **Quadro** (e o painel do admin) tem o botão **Baixar relatório (imagem)**: um PNG com cada pessoa, o jogo que recebeu e quem escolheu. Verde = zerou, amarelo = jogando, vermelho = não zerou ou desistiu.

## Segurança

- O site só **lê** as tabelas. Tudo que grava passa por funções do banco que conferem quem pede e em que fase está.
- Antes de encerrar, cada um só enxerga a própria linha do sorteio. O admin **não** tem exceção nos pares, nas capas nem nas sugestões.
- Capas ficam numa pasta **privada**: cada um só envia na própria pasta, só uma vez por jogo, e ninguém vê a dos outros antes da revelação. A imagem é recortada, reduzida e regravada no navegador (sem metadados) e o banco limita a 1 MB.
- Sorteio em corrente única: ninguém tira a si mesmo, sem par fechado, e evita repetir os pares do ano anterior.
- Textos têm limite de tamanho e nunca viram HTML na tela. Biblioteca do Supabase hospedada no próprio site e política de segurança (CSP) que só deixa rodar scripts do site.

## Arquivos

| Arquivo | O que faz |
|---|---|
| `index.html` | Esqueleto da página e janela de escolha do jogo |
| `css/style.css` | Visual (mesma família do Awards) |
| `js/config.js` | Chaves públicas do Supabase |
| `js/app.js` | Telas e ações |
| `js/vendor/` | Biblioteca do Supabase (v2.45.4) |
| `base.sql` | Perfis, admins e nick/foto vindos do Discord (rodar primeiro) |
| `setup.sql` | Tabelas, regras, sorteio e pasta de capas |
| `fonts/` | Fontes do site (Bricolage Grotesque e Inter, licença OFL) |
| `songs/` | Sons (troque à vontade, mantendo os nomes) |
| `img/` | Ícones, prévia do link (`og.jpg`) e marca-d'água do relatório |
| `admin.sql` | Coloca você como admin (rodar depois do seu primeiro login) |

## Testar no computador

```
python -m http.server 8000
```
Abra http://localhost:8000 e adicione `http://localhost:8000` em **Redirect URLs** do Supabase.
