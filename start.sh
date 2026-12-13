#!/data/data/com.termux/files/usr/bin/bash
cd "$(dirname "$0")" || exit 1

IS_TERMUX=0
[ -n "$PREFIX" ] && [ "${PREFIX#*com.termux}" != "$PREFIX" ] && IS_TERMUX=1

HERE=$(pwd -P)
if [ "$IS_TERMUX" = 1 ] && case "$HERE" in /storage/*|/sdcard/*|/mnt/*) true;; *) false;; esac; then
  DEST="$HOME/$(basename "$HERE")"
  if [ -e "$DEST" ]; then
    echo "Ya existe $DEST. Usa: cd $DEST && bash start.sh"
    exit 1
  fi
  mkdir -p "$DEST" && cp -r . "$DEST"/ && rm -rf "$DEST/node_modules" || { echo "No se pudo mover la carpeta."; exit 1; }
  echo "La carpeta se movió a $DEST"
  exec bash "$DEST/start.sh"
fi

start_time() {
  local stat
  stat=$(cat "/proc/$1/stat" 2>/dev/null) || return 1
  stat=${stat##*) }
  set -- $stat
  echo "${20}"
}

stop_old_copy() {
  [ -d /proc ] || return
  local here dir pid cmd cwd mine theirs found="" alive=""
  here=$(pwd -P)
  mine=$(start_time $$) || mine=""
  for dir in /proc/[0-9]*; do
    pid=${dir#/proc/}
    [ "$pid" = "$$" ] || [ "$pid" = "$PPID" ] && continue
    cwd=$(readlink "$dir/cwd" 2>/dev/null) || continue
    [ "${cwd% (deleted)}" = "$here" ] || continue
    if [ -n "$mine" ]; then
      theirs=$(start_time "$pid") || continue
      [ "$theirs" -gt "$mine" ] && continue
      [ "$theirs" -eq "$mine" ] && [ "$pid" -gt "$$" ] && continue
    fi
    cmd=$(tr '\0' ' ' < "$dir/cmdline" 2>/dev/null)
    case "$cmd" in
      *node*" index.js"*|*"bash "*"start.sh"*) found="$found $pid" ;;
    esac
  done
  [ -n "$found" ] || return
  echo "El bot ya estaba abierto. Cerrando la copia anterior..."
  kill $found 2>/dev/null
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    alive=""
    for pid in $found; do kill -0 "$pid" 2>/dev/null && alive="$alive $pid"; done
    [ -z "$alive" ] && break
    sleep 1
  done
  [ -n "$alive" ] && kill -9 $alive 2>/dev/null
}
stop_old_copy

if [ "$IS_TERMUX" = 1 ]; then
  NEED=""
  command -v node >/dev/null || NEED="$NEED nodejs-lts"
  command -v ffmpeg >/dev/null || NEED="$NEED ffmpeg"
  command -v python >/dev/null || NEED="$NEED python"
  [ -f "$PREFIX/share/fonts/TTF/DejaVuSans-Bold.ttf" ] || NEED="$NEED ttf-dejavu"
  if [ -n "$NEED" ]; then
    echo "Instalando$NEED"
    pkg update -y && pkg upgrade -y && pkg install -y $NEED || { echo "No se pudo instalar:$NEED"; exit 1; }
  fi
else
  command -v node >/dev/null || { echo "Falta Node.js 20 o más nuevo."; exit 1; }
  if ! command -v ffmpeg >/dev/null || ! command -v python3 >/dev/null; then
    SUDO=""; [ "$(id -u)" != 0 ] && command -v sudo >/dev/null && SUDO="sudo"
    if command -v apt-get >/dev/null; then
      echo "Instalando ffmpeg y python..."
      $SUDO apt-get update -y && $SUDO apt-get install -y ffmpeg python3 python3-pip fonts-dejavu-core
    fi
  fi
  command -v ffmpeg >/dev/null || { echo "Falta ffmpeg. Instálalo y vuelve a abrir el bot."; exit 1; }
fi

if ! node -v >/dev/null 2>&1; then
  echo "Node.js está instalado pero no arranca."
  if [ "$IS_TERMUX" = 1 ]; then
    echo "Ejecuta: pkg update && pkg upgrade -y"
    echo "Después vuelve a abrir el bot con: bash start.sh"
  fi
  exit 1
fi

if ! ffmpeg -version >/dev/null 2>&1; then
  echo "ffmpeg está instalado pero no arranca."
  [ "$IS_TERMUX" = 1 ] && echo "Ejecuta: pkg update && pkg upgrade -y"
  exit 1
fi


NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "Se necesita Node.js 20 o más nuevo."
  [ "$IS_TERMUX" = 1 ] && echo "Usa: pkg upgrade -y nodejs-lts"
  exit 1
fi

if ! ffmpeg -hide_banner -encoders 2>/dev/null | grep -q libwebp; then
  echo "ffmpeg no tiene libwebp, los stickers no van a funcionar."
fi

PY=$(command -v python3 || command -v python)
pip_install() {
  [ -n "$PY" ] || return 1
  "$PY" -m pip install -U "$@" >/dev/null 2>&1 \
    || "$PY" -m pip install -U --break-system-packages "$@" >/dev/null 2>&1 \
    || "$PY" -m pip install -U --user --break-system-packages "$@" >/dev/null 2>&1
}
export PATH="$HOME/.local/bin:$PATH"

if ! command -v yt-dlp >/dev/null && [ ! -x bin/yt-dlp ] && [ -z "$YTDLP_PATH" ]; then
  echo "Instalando yt-dlp (para las descargas)..."
  pip_install yt-dlp || echo "No se pudo instalar yt-dlp. Hazlo a mano: pip install -U yt-dlp"
fi
if ! command -v instaloader >/dev/null && [ ! -x bin/instaloader ] && [ -z "$INSTALOADER_PATH" ]; then
  echo "Instalando instaloader (para links de Instagram)..."
  pip_install instaloader || echo "No se pudo instalar instaloader. Hazlo a mano: pip install instaloader"
fi

YTDLP_BIN="${YTDLP_PATH:-$( [ -x bin/yt-dlp ] && echo bin/yt-dlp || command -v yt-dlp)}"
if [ -n "$YTDLP_BIN" ]; then
  YTDLP_VER=$("$YTDLP_BIN" --version 2>/dev/null | head -1)
  YTDLP_DATE=$(echo "$YTDLP_VER" | grep -oE '^[0-9]{4}\.[0-9]{2}\.[0-9]{2}' | tr -d .)
  if [ -n "$YTDLP_DATE" ]; then
    AGE_DAYS=$(node -e 'const d=process.argv[1];console.log(Math.floor((Date.now()-Date.UTC(+d.slice(0,4),+d.slice(4,6)-1,+d.slice(6,8)))/864e5))' "$YTDLP_DATE" 2>/dev/null)
    if [ "${AGE_DAYS:-0}" -gt 60 ]; then
      echo "Tu yt-dlp ($YTDLP_VER) está viejo y YouTube puede bloquearlo."
      if [ "$IS_TERMUX" = 1 ]; then
        echo "Actualízalo con: pip install -U yt-dlp"
      else
        echo "Actualízalo con: pip install -U yt-dlp  (o winget upgrade yt-dlp.yt-dlp)"
      fi
    fi
  fi
fi

if ! command -v instaloader >/dev/null && [ ! -x bin/instaloader ] && [ -z "$INSTALOADER_PATH" ]; then
  if [ "$IS_TERMUX" = 1 ]; then
    echo "Opcional: para stickers desde links de Instagram instala instaloader: pkg install -y python && pip install instaloader"
  else
    echo "Opcional: para stickers desde links de Instagram instala instaloader: pip install instaloader"
  fi
fi

MISSING=$(node -e '
  const deps = Object.keys(require("./package.json").dependencies || {});
  const fs = require("fs");
  console.log(deps.filter((d) => !fs.existsSync(`node_modules/${d}/package.json`)).join(" "));
')
if [ -n "$MISSING" ]; then
  echo "Instalando dependencias..."
  OK=0
  for try in 1 2 3; do
    npm install --omit=dev --no-audit --no-fund && { OK=1; break; }
    echo "Falló la instalación (intento $try de 3). Reintentando en 5 s..."; sleep 5
  done
  [ "$OK" = 1 ] || { echo "No se pudieron instalar las dependencias. Revisa tu internet."; exit 1; }
fi

command -v termux-wake-lock >/dev/null && termux-wake-lock

export FFMPEG_MAX_CONCURRENT="${FFMPEG_MAX_CONCURRENT:-3}"

[ -t 1 ] && { clear 2>/dev/null || printf '\033c'; }

command -v termux-wake-lock >/dev/null && echo "Para que el bot no se cierre al salir de Termux: si Android pregunta por la batería, toca Aceptar y deja la pestaña de Termux abierta."

export BOT_SUPERVISED=1
while true; do
  node index.js
  code=$?
  if [ "$code" -eq 65 ]; then
    exit 0
  fi
  if [ "$code" -eq 64 ]; then
    echo "Bot detenido por el dueño."
    exit 0
  fi
  echo "El bot se cerró. Reiniciando en 5 s (Ctrl+C para salir)."
  sleep 5
done
