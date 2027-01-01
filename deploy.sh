#!/usr/bin/env bash
# =============================================================================
# GigaPDF — déploiement prod (hôte Ploi, /home/ploi/giga-pdf.com)
#
# Lancé par .github/workflows/deploy.yml à chaque push sur main, ou
# manuellement :  ssh ploi@giga-pdf.com 'cd /home/ploi/giga-pdf.com && bash deploy.sh'
#
# Étapes : git pull → pnpm install → build packages/web/admin → sync
# standalone → pip (.venv) → alembic → restart systemd → health checks.
# Idempotent : un second lancement sans nouveau commit ne casse rien.
# =============================================================================
set -euo pipefail

cd "$(dirname "$0")"

# 1. Pull d'abord : si deploy.sh a changé, relancer avec la nouvelle version.
BEFORE="$(git rev-parse HEAD)"
git pull --ff-only origin main
if [ "${DEPLOY_REEXEC:-}" != "1" ] && ! git diff --quiet "$BEFORE" HEAD -- deploy.sh; then
  echo "deploy.sh modifié par le pull — relance avec la nouvelle version…"
  DEPLOY_REEXEC=1 exec bash deploy.sh
fi

echo "==> Build $(git rev-parse --short HEAD) ($(git log -1 --format=%s))"
pnpm install --frozen-lockfile
pnpm --filter "!web" --filter "!admin" --filter "!mobile" build
pnpm --filter web build
pnpm --filter admin build

# 2. Artefacts standalone (Next.js) : statiques + public dans le dossier standalone.
for app in web admin; do
  STANDALONE="apps/$app/.next/standalone/apps/$app"
  mkdir -p "$STANDALONE/.next"
  rsync -a --delete "apps/$app/.next/static/" "$STANDALONE/.next/static/"
  [ -d "apps/$app/public" ] && rsync -a --delete "apps/$app/public/" "$STANDALONE/public/"
done

# 3. Python : deps + migrations (no-op si requirements inchangés).
.venv/bin/pip install -q -r requirements.txt
.venv/bin/alembic upgrade head

# 4. Restart des services (sudo passwordless pour ploi).
sudo -n systemctl restart gigapdf-web gigapdf-admin gigapdf-api \
  gigapdf-celery gigapdf-celery-billing gigapdf-celery-beat

# 5. Health checks locaux (retry 60 s). Codes attendus : web 200, admin 307
#    (basePath /admin → redirect /admin/dashboard), api 200.
check() { # url codes_attendus
  for _ in $(seq 1 30); do
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$1" || true)"
    case " $2 " in *" $code "*) echo "OK  $1 ($code)"; return 0 ;; esac
    sleep 2
  done
  echo "FAIL $1 (dernier code : ${code:-aucun})" >&2; return 1
}
check http://localhost:3000/ 200
check http://localhost:3001/admin 307
check http://localhost:8000/health 200

echo "==> Déployé : $(git log -1 --format='%h %s')"
