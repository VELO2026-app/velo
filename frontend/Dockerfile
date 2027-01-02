# =============================================================================
# VELO Frontend -- Dockerfile (primer era: FE-129 runtime config, FE-149 §3)
# =============================================================================
#
# MULTI-STAGE BUILD:
#   Stage 1 ("source"):  pnpm install --frozen-lockfile + source copied -- deps
#                        ready, NOTHING executed; the builder starts from it.
#   Stage 2 ("builder"): the skin's check + vite build -> produces dist/ +
#                        build-info.json; no type check
#   Stage 3 ("runtime"): nginx serves dist/; /config.json rendered at start
#
# NO INSTANCE VALUES IN THE BUILD (contract 3 rule 19): the machine passes
# exactly PRIMER_RELEASE, PRIMER_COMMIT -- and PRIMER_EDITION only to builds
# with an apply:build package (FE-130). apiBaseUrl, bot url, locales, brand
# ride the runtime /config.json, rendered by the entrypoint's envsubst from
# the container environment (nginx/config.json.template), which
# docker-compose.yml fills from primer.yaml `env`.
#
# NO TESTS IN THE BUILD ANCESTRY (FE-149 §3): the machine builds runtime on
# every rollout of every instance -- a suite inside builder would run on each
# of those builds, prod included. The gate lives in CI (job frontend).
# NO TYPE CHECK either (BE-467), for the same reason and one more: vue-tsc
# needs more heap than Node gives it on a server of 4 GB, and the rollout
# fell there (code 134). Its gate is CI's job typecheck.
#
# "source" IS A STAGE OF ITS OWN, though no build targets it today: the
# builder starts from it, and folding the two together is a change of the
# build rather than of its description.
#
# BUILD CONTEXT = REPOSITORY ROOT (FE-116): the pnpm workspace -- the
# lockfile, pnpm-workspace.yaml and every member manifest -- lives at the
# root, so `pnpm install` must run from there. The context used to be
# ./frontend alone; the root .dockerignore keeps it from dragging the
# backend tree and the working docs through every frontend build.
#
# Internal Nginx handles SPA fallback and, under the machine, the same-origin
# /api proxy and the /health //ready closure (see nginx.conf). The external
# nginx (the machine's) handles SSL + the public route.
# =============================================================================

# ---------------------------------------------------------------------------
# Stage 1: Source -- deps installed, nothing run
# ---------------------------------------------------------------------------
# Base images (BE-157): pinned by the INDEX digest of the multi-arch manifest
# list -- the pull picks the platform. The tag only names what is inside
# (Node 24.21.0 / nginx 1.31.6 on Alpine 3.24); the digest decides.
FROM node:24.21.0-alpine3.24@sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1 AS source

WORKDIR /app

# Install dependencies first (cached unless a manifest / pnpm-lock.yaml /
# pnpm-workspace.yaml changes). pnpm-workspace.yaml is required: without it
# pnpm errors out on the allowed-build-scripts check (esbuild, vue-demi).
# ALL member manifests are copied for the frozen-lockfile check, but only
# the APPLICATION's node_modules deploy: --filter velo-frontend installs
# the app and its dependency closure -- @velo/ui is not a dependency until
# P8, so the image stays free of the package's dev toolchain (storybook).
# The pnpm version here mirrors the packageManager pin in the ROOT
# package.json (the workspace root since FE-116).
#
# --trust-lockfile skips pnpm's supply-chain verification of the lockfile,
# and that is deliberate: the check is time-based (it rejects entries newer
# than minimumReleaseAge counted from NOW), so running it here makes the
# image build non-reproducible -- the same commit builds or fails depending
# on the hour. It also guards the wrong end: a freshly published package can
# only enter at `pnpm install` on a developer machine, where the lockfile is
# written. By the time we get here the lockfile is committed and reviewed.
# The policy therefore stays ON by default where lockfiles are produced and
# OFF where they are consumed. --frozen-lockfile still pins every version.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY frontend/package.json frontend/
COPY packages/velo-ui/package.json packages/velo-ui/
RUN npm install -g pnpm@12.4.2 && pnpm install --frozen-lockfile --trust-lockfile --filter velo-frontend...

# Copy source. This stage deliberately ENDS here: nothing of the source
# runs in it.
COPY frontend frontend
COPY packages packages
# FE-130: vite.config.ts reads the "edition -> modules" table from the repo
# root (../editions.json from frontend/), the one table shared with the
# backend. After the install layer, so editing the table does not throw
# away the dependency cache. Every other path the build reads outside
# frontend/ and packages/ is one of the three root files copied above, or one
# of the two the builder copies for its last step (BE-470).
COPY editions.json ./

# ---------------------------------------------------------------------------
# Stage 2: Build
# ---------------------------------------------------------------------------
FROM source AS builder

# Build identity (primer guide §3.1, contract 3 rule 19): the machine passes
# PRIMER_RELEASE (tag or branch) and PRIMER_COMMIT (sha) to EVERY build, and
# a build without them is red on the machine -- checked here, fail fast.
# They surface as build-info.json next to index.html: BE-149's naming-files
# rule (never keep a stale build name) applies to it too -- nginx.conf serves
# it with no-cache.
ARG PRIMER_RELEASE
ARG PRIMER_COMMIT
# FE-130: the edition channel -- the machine passes PRIMER_EDITION exactly to
# builds of services with an apply:build package (ours: the skin); vite
# resolves it through editions.json. Absent -> the golden all-on set (rule
# 19: this is the machine's third and last argument).
ARG PRIMER_EDITION
RUN test -n "$PRIMER_RELEASE" && test -n "$PRIMER_COMMIT"

# The skin's check + the bundle, then the identity stamped next to
# index.html: `pnpm run build` without its vue-tsc (the head of the file).
# The check fails the build on a skin package that does not fit; it looks for
# public/skin in the CURRENT directory and passes when there is none, so it
# runs in frontend/ as vite does (-C) -- from /app it would check nothing.
RUN pnpm -C frontend exec node scripts/validate-skin.mjs --build \
    && pnpm -C frontend exec vite build \
    && printf '{"release":"%s","commit":"%s"}\n' "$PRIMER_RELEASE" "$PRIMER_COMMIT" \
       > /app/frontend/dist/build-info.json

# FE-133: the product's base texts for validate-texts, one <lang>.json per
# locale (merged catalogs). They are the product's languages and the messages
# a `texts` package overrides; the runtime image carries them.
RUN node frontend/scripts/export-base-texts.mjs /app/base-texts

# BE-470: what this velo asks of the comms/ of an instance's texts package,
# for validate-texts -- out of the contract of the texts and the profile of
# comms, the files the backend's own check reads. Copied here, not in
# "source": a new notification does not build the bundle again.
COPY contracts/comms-texts.yaml contracts/
COPY comms-profile/types.yaml comms-profile/
RUN node frontend/scripts/export-comms-needs.mjs /app/comms-needs.json \
      "$PRIMER_RELEASE" "$PRIMER_COMMIT"

# ---------------------------------------------------------------------------
# Stage 3: Serve with Nginx
# ---------------------------------------------------------------------------
FROM nginx:1.31.6-alpine3.24@sha256:df221db836e1754089190208cee7eeda94f233197056426eda74a43ab1abeac2 AS runtime

# Remove default nginx site.
RUN rm -f /etc/nginx/conf.d/default.conf

# Runtime instance config (FE-129): the stock nginx image entrypoint runs
# 30-envsubst-on-templates.sh at start. The template renders /config.json
# from the container environment; the FILTER keeps envsubst to the declared
# keys -- primer.yaml's env names: the five instance values (CURRENCY since
# BE-295), the option flags OPTION_<O> (FE-151; an unset flag stays a ${...} placeholder,
# which the app reads as off) and PostHog's key and address (FE-491, under the
# option posthog). Every option of primer.yaml has its flag here
# (frontend/src/platform/instance.test.ts, BE-284). The brand is a skin
# property, not a start value -- owner 09.11 (primer-blank's pattern -- no instance value can leak into
# anything else, and nothing else can leak into the config). The context is
# the repo root since FE-116, so COPY paths carry the frontend/ prefix.
ENV NGINX_ENVSUBST_TEMPLATE_DIR=/etc/nginx/templates \
    NGINX_ENVSUBST_OUTPUT_DIR=/usr/share/nginx/html \
    NGINX_ENVSUBST_FILTER='^(API_BASE_URL|TELEGRAM_BOT_URL|DEFAULT_LANGUAGE|LANGUAGES|CURRENCY|OPTION_PAYMENTS|OPTION_SCHOOLS|OPTION_STREAM|OPTION_TELEGRAM|OPTION_LLM|OPTION_LOGIN_EMAIL|OPTION_EMAIL|OPTION_EMAIL_OPEN|OPTION_LOGIN|OPTION_OAUTH|OPTION_POSTHOG|POSTHOG_KEY|POSTHOG_HOST)$'
COPY frontend/nginx/config.json.template /etc/nginx/templates/config.json.template
# FE-155: instance part of the manifest (lang, description) at start.
COPY --chmod=755 frontend/nginx/40-manifest-locale.sh /docker-entrypoint.d/40-manifest-locale.sh

# FE-379: the payment page's frame-src source of the CSP. The map ships empty
# and the entrypoint script writes the instance's `pay` origin into it.
COPY frontend/nginx/00-pay-frame.conf /etc/nginx/conf.d/00-velo-pay-frame.conf
COPY --chmod=755 frontend/nginx/45-pay-frame.sh /docker-entrypoint.d/45-pay-frame.sh

# FE-491, BE-422: the instance's own sources of the CSP, the same way: the maps
# ship empty and the entrypoint script writes into them PostHog's address with
# the option posthog on and the domains of the calls with the option stream
# on.
COPY frontend/nginx/00-connect-src.conf /etc/nginx/conf.d/00-velo-connect-src.conf
COPY --chmod=755 frontend/nginx/46-connect-src.sh /docker-entrypoint.d/46-connect-src.sh

# Copy our nginx config.
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf

# Copy built static files from builder.
COPY --from=builder /app/frontend/dist /usr/share/nginx/html

# FE-133: validate-texts <dir>, the `validate:` of the `texts` slot. The
# check is the same file the unit suite runs under Node (njs subset); the
# machine runs it in this image before it switches a package. No node in this
# image: the njs CLI of the nginx image executes it.
COPY frontend/scripts/lib/texts-package.mjs /usr/local/lib/primer/package.js
COPY --chmod=755 frontend/nginx/validate.js /usr/local/lib/primer/validate.js
COPY --from=builder /app/base-texts /usr/local/lib/primer/texts
COPY --from=builder /app/comms-needs.json /usr/local/lib/primer/comms-needs.json
RUN ln -s /usr/local/lib/primer/validate.js /usr/local/bin/validate-texts

EXPOSE 3000

CMD ["nginx", "-g", "daemon off;"]
