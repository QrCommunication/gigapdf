#!/usr/bin/env bash
# Mise à jour des dépendances, lancée par le hook SessionStart (voir
# .claude/settings.json). Détaché : ne bloque jamais le démarrage de session.
#
# - JS/TS : `pnpm update --recursive` (dans les ranges déclarés, overrides
#   respectés — pas de --latest, qui casserait les pins React/Metro).
# - Python : `pip install --upgrade -r requirements*.txt` (best-effort,
#   non fatal si pip absent ou env externally-managed).
# - Throttle : une exécution par intervalle (défaut 24 h), stamp dans
#   .claude/.deps-update-stamp. GIGAPDF_DEPS_FORCE=1 force une passe.
# - Verrou flock : pas de double exécution concurrente.
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 0

STAMP="$ROOT/.claude/.deps-update-stamp"
LOG="$ROOT/.claude/deps-update.log"
INTERVAL="${GIGAPDF_DEPS_INTERVAL:-86400}"

mkdir -p "$ROOT/.claude"

# Throttle : sauter si la dernière passe est trop récente.
if [ -z "${GIGAPDF_DEPS_FORCE:-}" ] && [ -f "$STAMP" ]; then
  age=$(( $(date +%s) - $(stat -c %Y "$STAMP") ))
  if [ "$age" -lt "$INTERVAL" ]; then
    echo "[$(date '+%F %T')] skip (dernière passe il y a ${age}s < ${INTERVAL}s)" >> "$LOG"
    exit 0
  fi
fi

# Un seul processus à la fois (flock dispo sur Linux).
exec 9>"$ROOT/.claude/.deps-update.lock"
flock -n 9 || exit 0

{
  echo "=== $(date '+%F %T') mise à jour des dépendances ==="
  if command -v pnpm >/dev/null 2>&1; then
    pnpm update --recursive && echo "pnpm: OK" || echo "pnpm: ÉCHEC (voir ci-dessus)"
  else
    echo "pnpm: absent, ignoré"
  fi
  # Python : .venv projet uniquement (pas de sudo, pas de site-packages
  # système/utilisateur — un seul emplacement, pas de shadowing).
  if [ ! -x ".venv/bin/python" ]; then
    python3 -m venv .venv && echo "venv: créé" || echo "venv: création ÉCHOUÉE (python3-venv absent ?)"
  fi
  if [ -x ".venv/bin/python" ]; then
    if command -v uv >/dev/null 2>&1; then
      uv pip install --python .venv/bin/python --upgrade -q -r requirements.txt -r requirements-dev.txt \
        && echo "uv pip (.venv): OK" || echo "uv pip (.venv): ÉCHEC (voir ci-dessus)"
    else
      .venv/bin/python -m pip install --upgrade -q -r requirements.txt -r requirements-dev.txt \
        && echo "pip (.venv): OK" || echo "pip (.venv): ÉCHEC (voir ci-dessus)"
    fi
  else
    echo "Python: .venv indisponible, ignoré"
  fi
  echo "=== fin ==="
} >> "$LOG" 2>&1

touch "$STAMP"
exit 0
