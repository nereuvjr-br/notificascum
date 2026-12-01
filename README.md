# Notifica SCUM

App em Next.js 16 que captura o kill-feed de servidores Discord de SCUM e salva cada kill num banco SQLite,
com o servidor de onde veio:

| Servidor | Canal | Discord | Bot |
| --- | --- | --- | --- |
| Hell Island | `1512059250099359764` (#🩸kill-feed🩸) | `1512041589994684517` | Prisoner Bot: campos Killer, Victim, Distance e Weapon |
| ALPHA | `1455023869260857449` (#💀kill-feeds) | `1444634954591109132` | ALPHA-BOT: killer no título, vítima na descrição, campos Weapon, Distance e Sector |

No ALPHA o nome vem com o esquadrão (`[Friendly Weasels] Bordim`); o app guarda só o nome (`Bordim`). NPC aparece
como `Guard Lvl 4 (NPC)`. O setor do mapa (`C2`) é guardado e sai no aviso do WhatsApp como `📍 Setor: C2`.

## Rodando

```bash
npm install
cp .env.example .env.local   # preencha DISCORD_TOKEN
npm run dev
```

Abra http://localhost:3000.

- **Painel** (`/`): ranking de kills/mortes/K/D, armas, kill mais longa e as últimas kills, de todos os
  servidores ou de um só (abas no topo). Clique num jogador para filtrar. A página se atualiza sozinha a cada 30s.
- **Importar** (`/importar`): cole mensagens copiadas do Discord (Ctrl+C) para salvar sem token.
- **API** (`/api/kills`): JSON das kills. Parâmetros: `jogador`, `servidor` (ID do canal), `limit` (padrão 500),
  `format=csv`.

## Leitura automática do canal

Os servidores ficam em **Configurações → Servidores do Discord e membros do clã**: um bloco por servidor com o ID do
canal de kill-feed, o nome que sai nos avisos e os membros do clã como aparecem naquele kill-feed (os nomes mudam de
um servidor para o outro). Para adicionar, preencha o bloco vazio; para tirar, apague o ID.

Com **Reconhecer nomes parecidos** ligado (padrão), também conta como membro quem tem o nome quase igual ao de
alguém da lista, para quando o jogador muda o nome no jogo: maiúsculas, acentos, espaços, símbolos e emojis não
importam (`[GARRA] Bórdim` = `GARRA Bordim`), o nome sem a tag do clã vale (`GUSTAVO` = `GARRA GUSTAVO`; a tag é
a palavra que aparece em 3 ou mais nomes da lista) e pode ter uma letra diferente a partir de 5 letras, ou duas a
partir de 10 (`GARRA Bordin`, `TKSMAN0`). Nomes de até 4 letras precisam ser iguais. Cada bloco mostra quem está
contando por nome parecido; quem não for do clã vai em **Não são do clã**. `DISCORD_CHANNEL_ID` no
`.env.local` só dá a lista inicial (aceita vários IDs separados por vírgula). Um servidor novo começa lendo o
histórico, sem mandar aviso das kills antigas. Se um canal falhar, os outros continuam.

Com `DISCORD_TOKEN` no `.env.local`, o servidor lê os canais ao iniciar e depois a cada
`DISCORD_POLL_SECONDS` (mínimo 30s), sempre no segundo `DISCORD_POLL_OFFSET_SECONDS` do minuto (padrão 20). O
Prisoner Bot posta as kills de cada minuto entre hh:mm:00 e hh:mm:19, então a leitura no segundo 20 pega o lote
logo que ele sai. Na primeira leitura busca até `DISCORD_BACKFILL_PAGES` × 100 mensagens
antigas; depois só pede as mensagens novas. O botão **Sincronizar agora** força uma leitura.

Reinicie o `npm run dev` depois de mudar o `.env.local` para o leitor automático pegar a configuração nova.

> ⚠️ `DISCORD_TOKEN_TYPE=user` usa o token da sua conta (API de usuário). Isso viola os Termos do Discord
> e a conta pode ser banida. O token dá acesso total à conta: nunca compartilhe nem faça commit dele.
> `DISCORD_TOKEN_TYPE=bot` usa um bot oficial, se o admin do servidor adicionar um.

## Avisos no WhatsApp

Com mais de um servidor, cada aviso começa com o servidor (`🖥️ *ALPHA*`), para aparecer já na notificação do
celular. **Enviar mensagem de teste** manda um exemplo de cada servidor. O placar, o `!rank`, o `!stats` e o `!vs`
mostram cada servidor separado (KD de um servidor não mistura com o do outro).

Em **Configurações** (`/configuracoes`):

1. **WhatsApp** → Conectar e ler o QR code no celular (Aparelhos conectados).
2. **Avisos no WhatsApp** → escolher o grupo (ou um número), marcar o que avisar (kills, mortes do clã, só
   armadilha), revisar os membros do clã de cada servidor e as palavras de armadilha (`Mine, Claymore, Trap, Bomb, ...`),
   e salvar. Quem morre numa armadilha do clã gera um 🚨 ALERTA DE RAID. O **placar do dia** (kills, mortes e
   KD) sai na virada de cada hora, só se tiver mudado, com o que mudou desde o último. Kill entre membros do
   clã, suicídio e mortes por armadilhas não entram no KD, nem no placar, nem no `!stats`, nem no ranking do painel.
3. **Prévia** mostra quais kills do histórico batem com as regras.

A cada leitura do canal, toda kill nova cujo killer está na lista e cuja arma contém uma das palavras vira uma
mensagem no WhatsApp (morte na própria armadilha e fogo amigo saem marcadas). Se o WhatsApp estiver desconectado,
os avisos ficam na fila por até 6 horas. A primeira leitura de um banco vazio não gera avisos.

Além do kill-feed, o bot monitora canais de alertas de raid e lockpick do **GUARDIAN** (via DM ou canal direto), enviando no WhatsApp o alerta em tempo real com a imagem do mapa da base, alvo (`chest`, veículo, etc.), tipo de lock e resultado da tentativa.

### Alertas automáticos de parada

Se a leitura do Discord parar (ex.: token expirado `401 Unauthorized`, canal sem permissão `403`, ou falhas consecutivas de rede), o bot envia automaticamente uma notificação de alerta no WhatsApp indicando qual serviço parou. Quando a conexão for restabelecida, uma mensagem avisando a recuperação é enviada no grupo. Se a falha for no próprio WhatsApp (WAHA), o alerta não é disparado já que não há como enviar mensagens.

O envio usa o [WAHA](https://waha.devlike.pro) (engine GOWS), que roda no mesmo compose sem porta publicada.

### Comandos no grupo

No chat de destino dos avisos, o bot responde (citando a mensagem):

- `!rank`, `!rank semana`, `!rank mes`: placar do clã no dia, na semana (desde segunda) ou no mês.
- `!stats nome`: kills, mortes e KD do jogador hoje, na semana e no mês, mais a arma mais usada e a kill mais
  longa do mês. Aceita parte do nome (`!stats paxz` acha `GARRA paxz`).
- `!vs nome x nome`: só as kills de um jogador no outro, hoje, na semana, no mês e no total, com quem está na
  frente, as armas e o último confronto. Também aceita `vs`, `contra`, vírgula ou só espaço (`!vs paxz fulano`).
- `!recordes` (`!top`): maior kill do mês e da história, recorde de kills em 1 dia e arma mais mortal do clã.
- `!armas` (`!armas nome`): ranking das armas mais usadas pelo clã ou por um jogador, com média e distância máxima.
- `!ultimas` (`!ultimas 10`): últimas 5 a 10 kills/mortes do clã.
- `!bunker`: bunkers ativos e quanto tempo falta para fechar.
- `!status`: verifica o status e saúde de todos os serviços (Discord API, canais, WAHA, poller e banco de dados).
- `!ajuda`: lista os comandos e explica como o bot funciona.

O WAHA manda as mensagens recebidas para `/api/whatsapp/webhook`, assinadas com HMAC (chave `WAHA_API_KEY`).
Só o chat de destino é respondido, no máximo 6 respostas por minuto. Dá para desligar em Configurações.

## Docker (servidor 192.168.3.26)

O app roda em http://192.168.3.26:3300, na pasta `~/notificascum` do usuário `nereujr`.

- `.env.local` (no servidor): configuração do Discord, igual à local.
- `.env` (no servidor): `WAHA_API_KEY`, gerada no próprio servidor.
- Volumes: `notificascum_notificascum-data` (SQLite) e `notificascum_waha-sessions` (sessão do WhatsApp).

Para atualizar depois de mudar o código (Git Bash, nesta pasta):

```bash
tar -czf - --exclude=./node_modules --exclude=./.next --exclude=./data --exclude='./.env*' --exclude=./.claude . | ssh -i ~/.ssh/intracart_deploy nereujr@192.168.3.26 'tar -xzf - -C ~/notificascum && cd ~/notificascum && docker compose up -d --build'
```

Logs: `ssh nereujr@192.168.3.26 'cd ~/notificascum && docker compose logs -f notificascum'`.

## Dados

O banco fica em `data/notificascum.db` (tabela `kills`). Cada kill tem horário (UTC), killer, vítima,
distância em metros, nome da arma limpo (`Faceroll Smasher`), o nome original (`Faceroll_Smasher_C_2143164151`) e o
canal de onde veio (`channel_id`). Kills salvas antes de existir mais de um servidor ficaram com o primeiro canal.
A importação de texto copiado (formato do Prisoner Bot) entra no primeiro servidor da lista.
Kills repetidas (mesmo minuto, killer, vítima e arma) são ignoradas, então dá para importar o mesmo texto
mais de uma vez e misturar importação com a leitura automática.
