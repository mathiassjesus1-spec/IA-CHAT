#!/usr/bin/env bash
# O servidor se atualiza sozinho: a cada 5 minutos confere o ramo no GitHub e, se tiver versão nova, roda o instalar.sh.
# Nunca no meio de uma ligação ou com o Chat on ligado (confere no próprio servidor). Uma atualização por vez.
# Log: /var/log/mausbot-atualiza.log
#   bash atualizar-sozinho.sh --ligar     liga o relógio (o instalar.sh já faz isso)
#   bash atualizar-sozinho.sh --desligar  desliga
set -euo pipefail

FONTE_ROOT=/root/ia-chat
ESTADO=/etc/openmausbot
LOG=/var/log/mausbot-atualiza.log
[ "$(id -u)" = 0 ] || { echo "Rode como root."; exit 1; }
export HOME="${HOME:-/root}"

if [ "${1:-}" = "--ligar" ]; then
  RAMO="${MAUSBOT_RAMO:-main}"
  mkdir -p "$ESTADO"
  echo "$RAMO" > "$ESTADO/ramo"
  # A versão que acabou de ser instalada conta como feita: não instala de novo a mesma.
  git -c safe.directory='*' -C /home/maus/ia-chat rev-parse HEAD > "$ESTADO/versao-instalada" 2>/dev/null || true
  install -m 755 "$(readlink -f "$0")" /usr/local/sbin/mausbot-atualizar
  cat > /etc/systemd/system/mausbot-atualizar.service <<UNIT
[Unit]
Description=MausBot: atualizar sozinho pelo GitHub
After=network-online.target

[Service]
Type=oneshot
Environment=HOME=/root
ExecStart=/usr/local/sbin/mausbot-atualizar
UNIT
  cat > /etc/systemd/system/mausbot-atualizar.timer <<UNIT
[Unit]
Description=MausBot: conferir o GitHub a cada 5 minutos

[Timer]
OnBootSec=3min
OnUnitInactiveSec=5min

[Install]
WantedBy=timers.target
UNIT
  systemctl daemon-reload
  systemctl enable --now mausbot-atualizar.timer >/dev/null
  echo "Atualização automática ligada (ramo $RAMO)."
  exit 0
fi

if [ "${1:-}" = "--desligar" ]; then
  systemctl disable --now mausbot-atualizar.timer >/dev/null 2>&1 || true
  echo "Atualização automática desligada."
  exit 0
fi

exec 9>/run/mausbot-atualizar.lock
flock -n 9 || exit 0
RAMO=$(cat "$ESTADO/ramo" 2>/dev/null || echo main)
FEITO=$(cat "$ESTADO/versao-instalada" 2>/dev/null || true)

NOVO=$(git -C "$FONTE_ROOT" ls-remote origin "refs/heads/$RAMO" 2>/dev/null | cut -f1)
[ -n "$NOVO" ] || exit 0
[ "$NOVO" != "$FEITO" ] || exit 0

# Uma ligação ou o Chat on em andamento: espera a próxima conferência.
PORTA=$(systemctl show openmausbot -p Environment --value 2>/dev/null | tr ' ' '\n' | sed -n 's/^OMB_PORT=//p')
OCUPADO=$(curl -s --max-time 5 "http://127.0.0.1:${PORTA:-8799}/api/live/call" "http://127.0.0.1:${PORTA:-8799}/api/live/chat-on" 2>/dev/null \
  | node -e 'let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{let busy=false;for(const line of t.split(/(?<=\})(?=\{)/)){try{const j=JSON.parse(line);if(j.call&&j.call.status!=="ended")busy=true;if(j.state&&(j.state.status==="live"||j.state.status==="connecting"))busy=true}catch{}}process.stdout.write(busy?"sim":"nao")})' 2>/dev/null || echo nao)
[ "$OCUPADO" = "sim" ] && exit 0

{
  echo "== $(date '+%d/%m %H:%M') versão nova ${NOVO:0:7} no ramo $RAMO"
  git -C "$FONTE_ROOT" fetch --depth 1 origin "$RAMO"
  git -C "$FONTE_ROOT" reset --hard FETCH_HEAD
  if MAUSBOT_RAMO="$RAMO" bash "$FONTE_ROOT/deploy/hostinger/instalar.sh"; then
    sleep 20
    if systemctl is-active --quiet openmausbot; then
      echo "$NOVO" > "$ESTADO/versao-instalada"
      echo "== atualizado"
    else
      echo "== o servidor não ligou depois da atualização"
    fi
  else
    # Marca mesmo assim, para não tentar a mesma versão quebrada a cada 5 minutos. A próxima versão tenta de novo.
    echo "$NOVO" > "$ESTADO/versao-instalada"
    echo "== a atualização falhou; o servidor segue na versão de antes"
  fi
} >> "$LOG" 2>&1
