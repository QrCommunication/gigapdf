# Docker — lancer GigaPDF

Guide de lancement avec Docker Compose. Pour l'architecture générale, voir
[`ARCHITECTURE.md`](ARCHITECTURE.md) ; pour le déploiement, voir
[`deployment.md`](deployment.md).

## Prérequis

- Docker 24+ avec le plugin Compose (`docker compose version`).
- Ports libres sur la machine hôte : `3000` (web), `3001` (admin),
  `8000` (API), `5432` (PostgreSQL), `6379` (Redis). Si l'un est déjà pris
  (ex. un PostgreSQL/Redis natif), redéfinir la variable correspondante
  dans `.env` : `POSTGRES_PORT`, `REDIS_PORT`, `WEB_PORT`, `API_PORT`,
  `ADMIN_PORT`.

## Démarrage rapide

```bash
git clone https://github.com/QrCommunication/gigapdf.git
cd gigapdf
cp .env.example .env          # puis éditer les valeurs (voir ci-dessous)
cp apps/web/.env.example apps/web/.env.local   # variables publiques / auth
docker compose up -d --build
docker compose ps             # les 7 services doivent passer en (healthy)
```

Premier lancement : le build web prend plusieurs minutes (install pnpm +
`next build`). Les builds suivants sont incrémentaux (cache BuildKit).

## Comment se connecter

| Service | URL locale | Accès |
|---|---|---|
| Web (éditeur, GED) | http://localhost:3000 | Inscription / connexion (better-auth) |
| Admin | http://localhost:3001/admin | Session admin (base path `/admin` en production) |
| API FastAPI | http://localhost:8000/health | `{"status":"healthy",...}` |
| PostgreSQL | `localhost:5432` (ou `POSTGRES_PORT`) | `gigapdf` / `gigapdf_secret` (surchargeable via `.env`) |
| Redis | `localhost:6379` (ou `REDIS_PORT`) | sans mot de passe (réseau interne uniquement) |

L'API n'est pas servie directement par le navigateur : le web appelle
l'API via `NEXT_PUBLIC_API_URL` (défaut `http://localhost:8000`) et le
WebSocket via `NEXT_PUBLIC_WS_URL` (défaut `ws://localhost:8000`).

## Services

| Service | Image / build | Rôle |
|---|---|---|
| `postgres` | `pgvector/pgvector:pg18` | Base PostgreSQL 18 + extension `vector` (recherche sémantique) |
| `redis` | `redis:8.8.6-alpine` | Cache, broker Celery, file de messages Socket.IO |
| `api` | `Dockerfile.api` (Python 3.14.11) | FastAPI + uvicorn (4 workers) |
| `celery-worker` | `Dockerfile.api` (target `celery-worker`) | Tâches en arrière-plan |
| `celery-beat` | `Dockerfile.api` (target `celery-beat`) | Planification périodique |
| `web` | `Dockerfile.web` (Node 26.15.1) | Next.js 16 (éditeur, GED, auth) |
| `admin` | `Dockerfile.admin` (Node 26.15.1) | Next.js 16 (back-office) |

Volumes persistants : `postgres_data`, `redis_data`, `storage_data`
(dossiers de documents de l'API, monté sur `/var/lib/gigapdf/documents`).

## Variables d'environnement

Le fichier `.env` à la racine est lu par tous les services (`env_file`).
Les variables `environment:` du compose **priment** sur `.env` pour les
adresses internes (ex. `DATABASE_URL=postgresql://...@postgres:5432/...`,
`REDIS_URL=redis://redis:6379/0`) : ne pas les redéfinir en `localhost`
dans `.env`, elles ne servent que pour les outils hors conteneur.

### À définir obligatoirement

| Variable | Où | Rôle |
|---|---|---|
| `BETTER_AUTH_SECRET` | `.env` | Clé de session better-auth (min. 32 caractères) |
| `BETTER_AUTH_URL` | `apps/web/.env.local` | URL publique du web (défaut `http://localhost:3000`) |
| `NEXT_PUBLIC_API_URL` | `apps/web/.env.local` | URL de l'API vue par le navigateur |
| `NEXT_PUBLIC_WS_URL` | `apps/web/.env.local` | URL WebSocket vue par le navigateur |
| `INTERNAL_API_SECRET` | `.env` | Secret partagé web ↔ API (min. 32 caractères) |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` | `.env` | Paiements (test en local) |
| `RESEND_API_KEY` | `.env` | Envoi d'emails (optionnel en local) |
| `NEXT_PUBLIC_LEGAL_*` | `apps/web/.env.local` | Mentions légales (LCEN) — voir `apps/web/.env.example` |

### Ports (optionnels)

`WEB_PORT` (3000), `ADMIN_PORT` (3001), `API_PORT` (8000),
`POSTGRES_PORT` (5432), `REDIS_PORT` (6379).

### Stockage

`STORAGE_PROVIDER` (`local` par défaut, ou `s3`) et, pour S3 :
`S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`,
`S3_BUCKET_NAME`. Dans le compose, `STORAGE_PATH` est forcé à
`/var/lib/gigapdf/documents` (volume `storage_data`) pour les services
Python — la valeur de `.env` (chemin hôte) est ignorée dans les conteneurs.

## Commandes utiles

```bash
docker compose up -d --build     # build + démarrage
docker compose ps                # état + healthchecks
docker compose logs -f api       # logs d'un service
docker compose exec api sh       # shell dans un conteneur
docker compose down               # arrêt (volumes conservés)
docker compose down -v            # arrêt + suppression des volumes (données effacées)
docker compose build --no-cache   # rebuild complet
```

## Développement

`docker-compose.dev.yml` ne lance que l'infrastructure (PostgreSQL 18 +
Redis 8.8.6, profils `tools` pour pgAdmin / Redis Commander) ; les apps
tournent nativement :

```bash
docker compose -f docker-compose.dev.yml up -d
pnpm dev:all
```

## Production

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

L'override prod désactive les services `postgres`/`redis` locaux (base et
cache managés attendus) et fixe les limites de ressources.

## Dépannage

- **Healthcheck API en échec** : la route est `/health` (pas
  `/api/v1/health`). Vérifier avec `curl http://localhost:8000/health`.
- **Port déjà utilisé** : `docker compose ps` + redéfinir `*_PORT` dans
  `.env` (ex. `POSTGRES_PORT=5433`).
- **DNS dans les builds** : les builds utilisent `network: host` (le DNS
  du daemon peut ne renvoyer que de l'IPv6, inutilisable dans les
  conteneurs). Ne pas retirer cette option sans vérifier `apt-get update`.
- **`type "vector" does not exist`** : l'image doit être
  `pgvector/pgvector:pg18` ; `init_database()` crée l'extension avant
  `create_all`. Si le volume contient des données d'une version majeure
  antérieure, faire un dump/restore avant de changer de version majeure.
- **Celery `ModuleNotFoundError: psycopg`** : `psycopg[binary]` est dans
  `requirements.txt` (backend `db+postgresql://`, dialecte psycopg3).
- **Admin en 404 sur `/`** : en production, l'admin vit sous `/admin`
  (`/admin/login`). C'est normal.
