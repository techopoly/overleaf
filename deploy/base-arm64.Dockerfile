# The official Overleaf image for ARM servers.
#
# Overleaf only publishes x86-64 images. This one takes the application from the
# official image, and builds what depends on the processor for ARM: the operating
# system packages, TeX Live and the native Node.js modules. The steps and settings
# are those of the official 6.4.2 image (docker history sharelatex/sharelatex:6.4.2).
#
#   docker build -f deploy/base-arm64.Dockerfile -t overleaf-base .

# Nothing from this stage is executed, so no emulation is involved.
FROM --platform=linux/amd64 sharelatex/sharelatex:6.4.2 AS official

FROM phusion/baseimage:resolute-1.0.30

ENV TEXMFVAR=/var/lib/overleaf/tmp/texmf-var

RUN apt-get update \
  && apt-get install -y \
    unattended-upgrades \
    build-essential wget net-tools unzip time poppler-utils optipng strace nginx git python3 python-is-python3 zlib1g-dev libpcre2-dev gettext-base libwww-perl ca-certificates curl gnupg bsdextrautils \
    qpdf \
  && unattended-upgrade --verbose --no-minimal-upgrade-steps \
  && mkdir -p /etc/apt/keyrings \
  && curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg \
  && echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_24.x nodistro main" >/etc/apt/sources.list.d/nodesource.list \
  && apt-get update \
  && apt-get install -y nodejs \
  && rm -rf /etc/nginx/nginx.conf /etc/nginx/sites-enabled/default /var/lib/apt/lists/*

# Only the basics, like the official image. deploy/Dockerfile adds the rest.
ARG TEXLIVE_MIRROR=https://mirror.ox.ac.uk/sites/ctan.org/systems/texlive/tlnet
RUN mkdir /install-tl-unx \
  && cd /install-tl-unx \
  && curl -fsSL https://tug.org/texlive/files/texlive.asc | gpg --import \
  && for suffix in '' .sha512 .sha512.asc; do curl -fsSLO "$TEXLIVE_MIRROR/install-tl-unx.tar.gz$suffix" || exit 1; done \
  && gpg --verify install-tl-unx.tar.gz.sha512.asc \
  && sha512sum -c install-tl-unx.tar.gz.sha512 \
  && tar -xz --strip-components=1 -f install-tl-unx.tar.gz \
  && printf '%s\n' \
    'tlpdbopt_autobackup 0' \
    'tlpdbopt_install_docfiles 0' \
    'tlpdbopt_install_srcfiles 0' \
    'selected_scheme scheme-basic' >texlive.profile \
  && ./install-tl -profile texlive.profile -repository "$TEXLIVE_MIRROR" \
  && "$(find /usr/local/texlive -name tlmgr -path '*/bin/*')" path add \
  && tlmgr install --repository "$TEXLIVE_MIRROR" latexmk texcount synctex etoolbox xetex \
  && tlmgr path add \
  && rm -rf /install-tl-unx

RUN adduser --system --group --home /overleaf --no-create-home overleaf \
  && mkdir -p /var/lib/overleaf/data/template_files /var/log/overleaf \
  && chown www-data:www-data /var/lib/overleaf /var/log/overleaf /var/lib/overleaf/data/template_files

WORKDIR /overleaf
ENV COREPACK_HOME=/opt/corepack
ENV COREPACK_ENABLE_NETWORK=0
ENV YARN_NODE_LINKER=node-modules
COPY --from=official /opt/corepack /opt/corepack
COPY --from=official /overleaf /overleaf
# Reinstall the locked dependencies from scratch, so that native modules are
# compiled for this processor.
RUN corepack enable \
  && find /overleaf -name node_modules -type d -prune -exec rm -rf {} + \
  && rm -f .yarn/install-state.gz \
  && CYPRESS_INSTALL_BINARY=0 yarn workspaces focus --all --production \
  && rm -rf .yarn/cache /root/.yarn /root/.cache

COPY --from=official /etc/runit/runsvdir/default/ /etc/runit/runsvdir/default/
COPY --from=official /etc/my_init.d/ /etc/my_init.d/
COPY --from=official /etc/my_init.pre_shutdown.d/ /etc/my_init.pre_shutdown.d/
COPY --from=official /etc/overleaf/ /etc/overleaf/
COPY --from=official /etc/nginx/templates/ /etc/nginx/templates/
COPY --from=official /etc/nginx/sites-enabled/ /etc/nginx/sites-enabled/
COPY --from=official /etc/logrotate.d/overleaf /etc/logrotate.d/overleaf
COPY --from=official /etc/cron.d/crontab-history /etc/cron.d/crontab-deletion /etc/cron.d/
COPY --from=official /usr/local/bin/grunt /usr/local/bin/grunt
COPY --from=official /usr/local/share/latexmk/LatexMk /usr/local/share/latexmk/LatexMk

ENV SITE_MAINTENANCE_FILE=/etc/overleaf/site_status \
  OVERLEAF_CONFIG=/etc/overleaf/settings.js \
  WEB_API_USER=overleaf \
  ADMIN_PRIVILEGE_AVAILABLE=true \
  OVERLEAF_APP_NAME="Overleaf Community Edition" \
  OPTIMISE_PDF=true \
  REQ_VALIDATION_MODE=enforce-log \
  KILL_PROCESS_TIMEOUT=55 \
  KILL_ALL_PROCESSES_TIMEOUT=55 \
  GRACEFUL_SHUTDOWN_DELAY_SECONDS=1 \
  GRACEFUL_RECONNECT_TIMEOUT_MS=10000 \
  NODE_ENV=production \
  LOG_LEVEL=info

EXPOSE 80
ENTRYPOINT ["/sbin/my_init"]
