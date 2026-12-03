#!/usr/bin/env bash
# Instala este MausBot num VPS Ubuntu 24.04 (Hostinger), com acesso só pelo Tailscale e chaves criptografadas.
# Rode como root, depois de `gh auth login` (o repositório é privado). Pode rodar de novo: ele atualiza.
set -euo pipefail

REPO="${MAUSBOT_REPO:-mathiassjesus1-spec/ia-chat}"
RAMO="${MAUSBOT_RAMO:-main}"
USUARIO=maus
CASA=/home/$USUARIO
FONTE=$CASA/ia-chat
CRED=/etc/openmausbot/config-key.cred

[ "$(id -u)" = 0 ] || { echo "Rode como root."; exit 1; }
# Rodando sozinho (pelo relógio do systemd) não há HOME, e sem ele o gh não acha o login do GitHub.
export HOME="${HOME:-/root}"
passo() { printf '\n== %s\n' "$1"; }

passo "Pacotes"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl git ufw openssl ca-certificates
if ! node --version 2>/dev/null | grep -q '^v2[4-9]'; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y -qq nodejs
fi
npm install -g --no-audit --no-fund pnpm@10.33.0 >/dev/null
command -v gh >/dev/null || apt-get install -y -qq gh
gh auth status >/dev/null 2>&1 || { echo "Antes rode: gh auth login   (escolha GitHub.com, HTTPS, Login with a web browser)"; exit 1; }

passo "Memória extra (a montagem do app passa de 2 GB)"
if ! swapon --show | grep -q /swapfile; then
  [ -f /swapfile ] || { fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null; }
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

passo "Tailscale"
command -v tailscale >/dev/null || curl -fsSL https://tailscale.com/install.sh | sh
tailscale status >/dev/null 2>&1 || tailscale up
id $USUARIO >/dev/null 2>&1 || useradd --create-home --shell /bin/bash $USUARIO
tailscale set --operator=$USUARIO

passo "Docker (o Computador do Bot: desktop Linux com navegador, só em portas locais)"
command -v docker >/dev/null || apt-get install -y -qq docker.io
systemctl enable --now docker >/dev/null 2>&1 || true
usermod -aG docker $USUARIO

passo "Firewall: só o Tailscale entra (o Console web da Hostinger continua funcionando)"
ufw --force reset >/dev/null
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw allow in on tailscale0 >/dev/null
ufw allow 41641/udp >/dev/null
ufw --force enable >/dev/null

passo "Código"
if [ -d "$FONTE/.git" ]; then
  # A pasta é do usuário maus e o git, rodando como root, recusa mexer nela sem o safe.directory. Antes isso falhava
  # calado (o && escondia o erro do set -e) e o servidor ficava montando sempre a mesma versão velha.
  git -c safe.directory="$FONTE" -C "$FONTE" fetch --depth 1 origin "$RAMO"
  git -c safe.directory="$FONTE" -C "$FONTE" reset --hard FETCH_HEAD
else
  rm -rf "$FONTE"
  gh repo clone "$REPO" "$FONTE" -- --depth 1 --branch "$RAMO"
fi
chown -R $USUARIO:$USUARIO "$FONTE"
echo "Versão: $(git -c safe.directory="$FONTE" -C "$FONTE" log --oneline -1)"

passo "Montando (leva alguns minutos)"
sudo -iu $USUARIO bash -c "cd '$FONTE' && export NODE_OPTIONS=--max-old-space-size=6144 && ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install --frozen-lockfile && pnpm build:server && pnpm exec vite build && node scripts/build-npm-package.mjs && npm install --global --install-links --prefix \"\$HOME/.local\" --no-audit --no-fund ./release/npm"

passo "Claude Code para os bots"
sudo -iu $USUARIO bash -c 'npm install --global --prefix "$HOME/.local" --no-audit --no-fund @anthropic-ai/claude-code >/dev/null'

passo "Whisper no servidor (microfone da caixa de texto, grátis; só roda enquanto ouve um recado e fecha em seguida)"
WHISPER=$CASA/.local/share/whisper
if [ ! -x "$WHISPER/whisper-cli" ] || [ ! -s "$WHISPER/ggml-model.bin" ]; then
  apt-get install -y -qq build-essential cmake >/dev/null
  sudo -u $USUARIO -H bash -c "set -e
    T=\$(mktemp -d) && mkdir -p '$WHISPER' && cd \"\$T\"
    git clone --quiet --depth 1 --branch v1.7.6 https://github.com/ggml-org/whisper.cpp.git fonte
    cmake -S fonte -B fonte/build -DBUILD_SHARED_LIBS=OFF -DWHISPER_BUILD_TESTS=OFF -DCMAKE_BUILD_TYPE=Release >/dev/null
    cmake --build fonte/build -j 2 --target whisper-cli >/dev/null
    install -m 755 fonte/build/bin/whisper-cli '$WHISPER/whisper-cli'
    curl -fsSL -o '$WHISPER/ggml-model.bin.part' https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin
    mv '$WHISPER/ggml-model.bin.part' '$WHISPER/ggml-model.bin'
    cd / && rm -rf \"\$T\""
fi

passo "Modelo do Vosk (chamar o Chat on pela voz no PC; o PC só baixa quando você liga a escuta)"
VOSK=$CASA/.local/share/vosk
if [ ! -s "$VOSK/vosk-model-small-pt-0.3.tar.gz" ]; then
  apt-get install -y -qq unzip >/dev/null
  sudo -u $USUARIO -H bash -c "set -e
    T=\$(mktemp -d) && mkdir -p '$VOSK' && cd \"\$T\"
    curl -fsSL -o modelo.zip https://alphacephei.com/vosk/models/vosk-model-small-pt-0.3.zip
    unzip -q modelo.zip
    tar czf '$VOSK/vosk-model-small-pt-0.3.tar.gz.part' vosk-model-small-pt-0.3
    mv '$VOSK/vosk-model-small-pt-0.3.tar.gz.part' '$VOSK/vosk-model-small-pt-0.3.tar.gz'
    cd / && rm -rf \"\$T\""
fi

passo "Chave mestra das chaves (criptografada pelo systemd, nunca aparece na tela)"
mkdir -p /etc/openmausbot && chmod 700 /etc/openmausbot
if [ ! -f "$CRED" ]; then
  openssl rand -base64 32 | systemd-creds encrypt --name=omb-config-key - "$CRED"
  chmod 600 "$CRED"
fi

passo "Serviço"
cat > /etc/systemd/system/openmausbot.service <<UNIT
[Unit]
Description=MausBot
After=network-online.target tailscaled.service
Wants=network-online.target

[Service]
User=$USUARIO
WorkingDirectory=$CASA
Environment=HOME=$CASA
Environment=PATH=$CASA/.local/bin:/usr/local/bin:/usr/bin:/bin
Environment=OMB_REQUIRE_SEALED_CONFIG=1
LoadCredentialEncrypted=omb-config-key:$CRED
ExecStart=$(command -v node) $CASA/.local/bin/openmausbot serve --tailscale
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full

[Install]
WantedBy=multi-user.target
UNIT
[ -f /etc/openmausbot/central.env ] && sed -i '/^LoadCredentialEncrypted=omb-config-key/a EnvironmentFile=/etc/openmausbot/central.env' /etc/systemd/system/openmausbot.service
systemctl daemon-reload
systemctl enable --now openmausbot
systemctl restart openmausbot

passo "Atualização automática (confere o GitHub a cada 5 minutos, nunca no meio de uma ligação)"
MAUSBOT_RAMO="$RAMO" bash "$(dirname "$(readlink -f "$0")")/atualizar-sozinho.sh" --ligar

passo "Pronto"
echo "Falta entrar com o Claude (uma vez):   sudo -iu $USUARIO .local/bin/claude"
echo "Para ligar um aparelho:                 sudo -iu $USUARIO .local/bin/openmausbot pair"
echo "Log das atualizações sozinhas:         tail -n 20 /var/log/mausbot-atualiza.log"
echo "Terminal: o Console web da Hostinger, ou com o Tailscale ligado no PC: ssh root@$(tailscale ip -4 2>/dev/null | head -1)"
