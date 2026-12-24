# GigaPDF — Procédure de déploiement (installation native Ploi)

> Infrastructure : VPS giga-pdf.com (Ploi) — Ubuntu 24.04, Node 24, Python 3.14, PostgreSQL 18, Redis
> Stack : FastAPI (uvicorn 4 workers) + Next.js standalone + Celery, derrière Nginx + systemd
> Utilisateur : `ploi` (sudo passwordless)
> Chemin repo : `/home/ploi/giga-pdf.com`

---

## Architecture

```
giga-pdf.com      → Next.js Web  (port 3000) → systemd gigapdf-web
giga-pdf.com/admin → Next.js Admin (port 3001) → systemd gigapdf-admin
api.giga-pdf.com   → FastAPI      (port 8000) → systemd gigapdf-api
Celery workers     → systemd gigapdf-celery, gigapdf-celery-billing
Celery scheduler   → systemd gigapdf-celery-beat
```

Nginx (géré par Ploi) proxy vers les ports locaux. Les certificats SSL sont
gérés par Ploi via Let's Encrypt dans `/etc/nginx/ssl/<domain>`.

### Sous-domaine API

Le fichier `/etc/nginx/sites-available/api.giga-pdf.com` est configuré pour
proxyer vers `127.0.0.1:8000`. Le bloc `listen 443 ssl` et les certificats
sont inclus via `/etc/nginx/ssl/api.giga-pdf.com` (géré par Ploi) — ne pas
ajouter de directive `listen 443` dans le site pour éviter les conflits.

---

## Installation initiale (première mise en place)

### Prérequis système

```bash
sudo apt update && sudo apt install -y \
  python3.14-venv postgresql-18-pgvector redis-server nginx curl git awscli
sudo corepack enable
sudo corepack prepare pnpm@9 --activate
```

### Base de données

```bash
sudo -u postgres psql -c "CREATE USER gigapdf WITH PASSWORD 'gigapdf';"
sudo -u postgres psql -c "CREATE DATABASE gigapdf OWNER gigapdf;"
sudo -u postgres psql -c "CREATE DATABASE gigapdf_celery OWNER gigapdf;"
sudo -u postgres psql -d gigapdf -c "GRANT ALL PRIVILEGES ON DATABASE gigapdf TO gigapdf;"
sudo -u postgres psql -d gigapdf -c "CREATE EXTENSION IF NOT EXISTS vector;"
```

### Variables d'environnement

```bash
cd /home/ploi/giga-pdf.com
cp .env.example .env
# Éditer : APP_SECRET_KEY, INTERNAL_API_SECRET, S3_*, STRIPE_*, RESEND_*, etc.
```

**Stockage objet (iDrive e2)** :

```ini
STORAGE_PROVIDER=idrive
S3_ENDPOINT=https://s3.eu-west-4.idrivee2.com
S3_REGION=eu-west-4
S3_ACCESS_KEY_ID=<from console e2>
S3_SECRET_ACCESS_KEY=<from console e2>
S3_BUCKET_NAME=gigapdf
```

### Environnement Python

```bash
python3 -m venv .venv
.venv/bin/pip install --upgrade pip
.venv/bin/pip install -r requirements.txt
.venv/bin/pip install psycopg[binary]
```

### Environnement Node.js

```bash
pnpm install --frozen-lockfile
ln -sf /home/ploi/giga-pdf.com/.env apps/web/.env
ln -sf /home/ploi/giga-pdf.com/.env apps/admin/.env
pnpm --filter "!web" --filter "!admin" --filter "!mobile" build
pnpm --filter web build
pnpm --filter admin build
```

### Copie des artefacts standalone

```bash
for app in web admin; do
  STANDALONE="apps/$app/.next/standalone/apps/$app"
  mkdir -p "$STANDALONE/.next"
  rsync -a --delete "apps/$app/.next/static/" "$STANDALONE/.next/static/"
  [ -d "apps/$app/public" ] && rsync -a --delete "apps/$app/public/" "$STANDALONE/public/"
done
```

### Migrations base de données

```bash
.venv/bin/alembic upgrade head
```

Alembic crée toutes les tables, y compris celles que seuls les schémas Prisma
décrivent (Better Auth web et admin, `font_cache`, `user_signatures` —
migration `025_prisma_owned_tables`). Ne jamais lancer `prisma db push` sur
cette base partagée.

### Services systemd

```bash
sudo cp deploy/systemd/gigapdf-*.service /etc/systemd/system/
sudo sed -i "s|/opt/gigapdf|/home/ploi/giga-pdf.com|g" /etc/systemd/system/gigapdf-*.service
sudo sed -i "s|User=gigapdf|User=ploi|g" /etc/systemd/system/gigapdf-*.service
sudo sed -i "s|Group=gigapdf|Group=ploi|g" /etc/systemd/system/gigapdf-*.service
sudo systemctl daemon-reload
sudo systemctl enable --now gigapdf-api gigapdf-web gigapdf-admin gigapdf-celery gigapdf-celery-billing gigapdf-celery-beat
```

> ⚠️ Les directives `ProtectSystem=strict`, `PrivateTmp=true`, `ReadWritePaths`
> ont été retirées car elles bloquaient le démarrage sur cet hôte Ploi.
> La sécurité repose sur UFW + l'utilisateur dédié `ploi`.

### Répertoires runtime

```bash
sudo mkdir -p /var/lib/gigapdf/documents/exports /var/lib/gigapdf/fastembed-cache /var/lib/gigapdf/rten-models
sudo chown -R ploi:ploi /var/lib/gigapdf
sudo chmod -R 2775 /var/lib/gigapdf
sudo mkdir -p /var/log/gigapdf
sudo chown ploi:ploi /var/log/gigapdf
```

---

## Mise à jour (déploiements suivants)

```bash
ssh ploi@giga-pdf.com
cd /home/ploi/giga-pdf.com
git pull origin main
.venv/bin/pip install -r requirements.txt -q
pnpm install --frozen-lockfile
pnpm --filter "!web" --filter "!admin" --filter "!mobile" build
pnpm --filter web build
pnpm --filter admin build
for app in web admin; do
  STANDALONE="apps/$app/.next/standalone/apps/$app"
  mkdir -p "$STANDALONE/.next"
  rsync -a --delete "apps/$app/.next/static/" "$STANDALONE/.next/static/"
  [ -d "apps/$app/public" ] && rsync -a --delete "apps/$app/public/" "$STANDALONE/public/"
done
.venv/bin/alembic upgrade head
sudo systemctl restart gigapdf-api gigapdf-web gigapdf-admin gigapdf-celery gigapdf-celery-billing gigapdf-celery-beat gigapdf-ocr
sleep 5
systemctl is-active gigapdf-api gigapdf-web gigapdf-admin gigapdf-celery gigapdf-celery-billing gigapdf-celery-beat gigapdf-ocr
```

### Snapshots de déploiement

Chaque déploiement archive les artefacts Next.js et les paquets compilés dans
`s3://gigapdf/backups/deploy-snapshots/<timestamp>.tar.gz`. L'intégrité de
l'archive est vérifiée avant envoi, puis sa taille est comparée à celle de
l'objet S3 avant la suppression de la copie locale temporaire. La restauration
récupère et extrait l'archive complète. La rétention conserve les cinq snapshots
les plus récents.

```bash
# Lister les snapshots disponibles
ENV_FILE=/home/ploi/giga-pdf.com/.env \
  /home/ploi/giga-pdf.com/scripts/deploy-snapshot.sh list

# Restaurer le dernier snapshot et redémarrer les services
sudo ENV_FILE=/home/ploi/giga-pdf.com/.env \
  GIGAPDF_APP_DIR=/home/ploi/giga-pdf.com \
  /home/ploi/giga-pdf.com/scripts/rollback.sh --non-interactive
```

`SNAPSHOT_TEMP_DIR` permet de déplacer le répertoire de travail temporaire sur
un autre volume. `SNAPSHOT_RETENTION` modifie la rétention S3.

### Mise à jour du moteur OCR natif

Les scripts `deploy/deploy.sh`, `deploy/server-deploy.sh` et
`deploy/ploi/install-ocr-engine.sh` consomment `ocr-rten-v2`. Ils comparent
l’empreinte du manifeste SHA-256 complet (binaire + modèles), donc une release qui
ne change que le binaire est bien installée. Sur la page DIETRICH dense de 151
lignes, le modèle Latin produit exactement le même NDJSON en 6,66 s au lieu de
177,53 s.

---

## Versions affichées dans l’application

Les footers marketing, authentification, éditeur et éditeur embarqué affichent les
versions applicative et bibliothèque via `apps/web/src/lib/version.ts`. Ce module
lit la version applicative dans le `package.json` racine et la version de
`@qrcommunication/gigapdf-lib` dans `packages/pdf-engine/package.json`. Une release
met donc à jour ces manifests comme auparavant, sans modifier de composant UI ni
recopier de numéro dans les traductions.

### Montée de version `@qrcommunication/gigapdf-lib`

1. Publier la vraie librairie depuis `gigapdf-lib/sdk` (Rust→WASM + SDK) avec
   `npm publish --ignore-scripts --access public`, puis vérifier
   `npm view @qrcommunication/gigapdf-lib version dist-tags` et que le
   tarball contient bien `gigapdf.wasm`. Ne pas publier le wrapper applicatif
   `@giga-pdf/pdf-engine` sous ce nom (incident `0.126.0`, déprécié).
2. Épingler la même version dans `packages/pdf-engine/package.json` **et**
   `packages/canvas/package.json`, puis `pnpm install`.
3. Vérifier que `apps/web/public/gigapdf.wasm` a le même SHA-256 que
   `node_modules/@qrcommunication/gigapdf-lib/gigapdf.wasm`.
4. Lancer les tests moteur/éditeur, mettre à jour les changelogs, puis déployer.
   Le footer se met à jour automatiquement via les manifests.

---

## Surveillance

```bash
systemctl is-active gigapdf-api gigapdf-web gigapdf-admin gigapdf-ocr gigapdf-celery gigapdf-celery-billing gigapdf-celery-beat
sudo journalctl -u gigapdf-api -f --no-pager -n 50
sudo journalctl -u gigapdf-web -f --no-pager -n 50
curl -s http://localhost:8000/health
curl -s -o /dev/null -w "%{http_code}" http://localhost:3000
curl -s -o /dev/null -w "%{http_code}" https://api.giga-pdf.com/health
```

---

## Vérification post-installation

| Check        | Commande                                                          | Attendu              |
|--------------|-------------------------------------------------------------------|----------------------|
| API locale   | `curl http://localhost:8000/health`                               | `200`                |
| Web local    | `curl http://localhost:3000`                                      | `200`                |
| Admin local  | `curl http://localhost:3001/admin/login`                          | `200`                |
| API publique | `curl https://api.giga-pdf.com/health`                            | `200`                |
| Admin public | `curl https://giga-pdf.com/admin/login`                           | `200`                |
| Celery       | `journalctl -u gigapdf-celery --no-pager -n 3`                   | `celery@gigapdf ready` |
| DB           | `sudo -u postgres psql -d gigapdf -c "SELECT count(*) FROM alembic_version"` | ≥ 1          |
| S3           | Admin → Paramètres → Tester le stockage                           | connexion OK         |

---

## Fichiers concernés

| Fichier                              | Rôle                          |
|--------------------------------------|-------------------------------|
| `deploy/systemd/gigapdf-*.service`   | Unités systemd applicatives et sauvegarde |
| `deploy/nginx.conf`                  | Config nginx complète         |
| `docs/storage.md`                    | Configuration stockage objet  |
| `.env`                               | Variables d'environnement     |